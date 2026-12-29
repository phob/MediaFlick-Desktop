#!/usr/bin/env python3
"""Record which features a released Companion advertises, from the released package itself.

  python3 scripts/e2e/record-companion.py 0.2.3.0 [0.2.2.0 ...]
  python3 scripts/e2e/record-companion.py --check 0.2.3.0

Each version must be listed in website/public/companion/manifest.json. Its
published package is downloaded, its checksum compared with the manifest, and
installed unchanged on a clean Jellyfin at the plugin's minimum version. Then
GET /MediaFlick/info is read with every combination of the five services
configured, as the administrator and as a user limited to some folders.

The answers become companion/released/<version>.json, which
scripts/ci/companion_features.py holds the feature list to. A recording is
written once: `--check` repeats it and compares instead.

MDBList and TMDB have fixed addresses, so a loopback proxy with a throwaway
certificate answers for them. No request leaves the machine except the
downloads of Jellyfin and of the package.
"""

from __future__ import annotations

import argparse
import hashlib
import http.server
import importlib.util
import itertools
import json
import os
import socketserver
import ssl
import subprocess
import sys
import tempfile
import threading
import urllib.request
import zipfile
from pathlib import Path
from unittest import mock

from companion_living import API_KEY, RESTRICTIONS, _user, start_arr

ROOT = Path(__file__).resolve().parents[2]
RECORDINGS = ROOT / "companion" / "released"
SERVICES = ("sonarr", "radarr", "seerr", "mdblist", "tmdb")
KEYED_BY_URL = ("sonarr", "radarr", "seerr")
PROVIDER_KEY = "0123456789abcdef0123456789abcdef"
PROVIDER_HOSTS = {
    "api.mdblist.com": {"api_requests": 1000, "api_requests_count": 1, "rate_limit_reset": 2000},
    "api.themoviedb.org": {"success": True, "images": {}},
}


def load_harness():
    spec = importlib.util.spec_from_file_location("companion_jellyfin", Path(__file__).with_name("companion-jellyfin.py"))
    if spec is None or spec.loader is None:
        raise SystemExit("cannot load scripts/e2e/companion-jellyfin.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def write_certificate(directory: Path) -> tuple[Path, Path]:
    key, certificate = directory / "key.pem", directory / "certificate.pem"
    names = ",".join(f"DNS:{host}" for host in PROVIDER_HOSTS)
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=MediaFlick E2E",
         "-addext", f"subjectAltName={names}", "-keyout", str(key), "-out", str(certificate)],
        check=True, capture_output=True,
    )
    return key, certificate


def start_providers(key: Path, certificate: Path) -> tuple[str, socketserver.BaseServer]:
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certificate, key)

    class Provider(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_GET(self) -> None:
            data = json.dumps(PROVIDER_HOSTS[self.headers["Host"]]).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, format: str, *args: object) -> None:
            return

    class Proxy(http.server.BaseHTTPRequestHandler):
        def do_CONNECT(self) -> None:
            if self.path.removesuffix(":443") not in PROVIDER_HOSTS:
                self.send_error(502)
                return
            self.send_response(200)
            self.end_headers()
            with context.wrap_socket(self.connection, server_side=True) as tunnel:
                Provider(tunnel, self.client_address, self.server)
            self.close_connection = True

        def log_message(self, format: str, *args: object) -> None:
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Proxy)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_address[1]}", server


def fetch_package(manifest: Path, version: str) -> bytes:
    listed = {entry["version"]: entry for plugin in json.loads(manifest.read_text(encoding="utf-8")) for entry in plugin["versions"]}
    if version not in listed:
        raise SystemExit(f"{version} is not in {manifest.relative_to(ROOT)}; it lists {', '.join(listed)}.")
    with urllib.request.urlopen(listed[version]["sourceUrl"], timeout=120) as response:
        package = response.read()
    if hashlib.md5(package, usedforsecurity=False).hexdigest() != listed[version]["checksum"].lower():
        raise SystemExit(f"the published package of {version} does not match its checksum in the manifest")
    return package


def configure(harness, base: str, admin: str, url: str, chosen: tuple[str, ...]) -> None:
    body = {name: {"enabled": name in chosen, "baseUrl": f"{url}/{name}", "apiKey": API_KEY} for name in KEYED_BY_URL}
    harness.expect_ok(harness.request(base, "POST", "/MediaFlick/admin/config", token=admin,
                                      body={**body, "autoImportSeerrUsers": False}), "service configuration")
    for provider in ("mdblist", "tmdb"):
        path = f"/MediaFlick/admin/ratings/{provider}"
        if provider in chosen:
            harness.expect_ok(harness.request(base, "PUT", path, token=admin, body={"apiKey": PROVIDER_KEY}), f"{provider} key")
        else:
            harness.expect_ok(harness.request(base, "DELETE", path, token=admin), f"{provider} key removal")


def record(harness, version: str, binary: Path, scratch_base: Path) -> dict[str, object]:
    with tempfile.TemporaryDirectory(prefix=f"companion-{version}-", dir=scratch_base) as directory:
        scratch = Path(directory)
        key, certificate = write_certificate(scratch)
        proxy, providers = start_providers(key, certificate)
        url, arr = start_arr()
        server = harness.Server(binary, scratch)
        plugin = server.data / "plugins" / f"MediaFlick Companion_{version}"
        plugin.mkdir(parents=True)
        package = scratch / "package.zip"
        package.write_bytes(fetch_package(harness.SITE_MANIFEST, version))
        with zipfile.ZipFile(package) as zipped:
            zipped.extractall(plugin)
        environment = {"HTTPS_PROXY": proxy, "HTTP_PROXY": proxy, "NO_PROXY": "127.0.0.1", "SSL_CERT_FILE": str(certificate)}
        try:
            with mock.patch.dict(os.environ, environment):
                jellyfin = server.start(scratch / "console.log")["Version"]
            harness.complete_wizard(server.base)
            admin = harness.sign_in(server.base)
            limited = _user(harness.request, server.base, admin, "e2e-limited", RESTRICTIONS["folders"])
            rows = []
            for count in range(len(SERVICES) + 1):
                for chosen in itertools.combinations(SERVICES, count):
                    configure(harness, server.base, admin, url, chosen)
                    for restricted, token in ((False, admin), (True, limited)):
                        info = harness.expect_ok(harness.request(server.base, "GET", "/MediaFlick/info", token=token), "info").json()
                        if not version.startswith(info["pluginVersion"]) or info["apiVersion"] != 1:
                            raise RuntimeError(f"{version} answers as {info['pluginVersion']}, API {info['apiVersion']}")
                        rows.append({"services": list(chosen), "restricted": restricted, "capabilities": info["capabilities"]})
        finally:
            server.stop()
            providers.shutdown()
            arr.shutdown()
    return {"version": version, "jellyfin": jellyfin, "advertised": rows}


def render(recording: dict[str, object]) -> str:
    rows = ",\n".join("    " + json.dumps(row) for row in recording["advertised"])
    head = "".join(f"  {json.dumps(name)}: {json.dumps(recording[name])},\n" for name in ("version", "jellyfin"))
    return f'{{\n{head}  "advertised": [\n{rows}\n  ]\n}}\n'


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("versions", nargs="+", help="published Companion versions such as 0.2.3.0")
    parser.add_argument("--check", action="store_true", help="repeat a recording and compare it instead of writing one")
    parser.add_argument("--cache-dir", type=Path, default=ROOT / "build" / "e2e" / "jellyfin-servers")
    args = parser.parse_args()
    harness = load_harness()
    minimum = ".".join(harness.load_package_module().target_abi().split(".")[:2])
    args.cache_dir.mkdir(parents=True, exist_ok=True)
    binary = harness.fetch_server(minimum, args.cache_dir, harness.server_arch())
    different = []
    for version in args.versions:
        path = RECORDINGS / f"{version}.json"
        if path.exists() != args.check:
            raise SystemExit(f"{path.relative_to(ROOT)} {'already exists; a recording never changes' if path.exists() else 'does not exist'}.")
        recording = record(harness, version, binary, args.cache_dir)
        if not args.check:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(render(recording), encoding="utf-8")
            print(f"recorded {path.relative_to(ROOT)}")
        elif json.loads(path.read_text(encoding="utf-8"))["advertised"] == recording["advertised"]:
            print(f"{version} still answers as recorded")
        else:
            different.append(version)
    if different:
        print(f"{', '.join(different)} answered differently from the recording")
    return 1 if different else 0


if __name__ == "__main__":
    raise SystemExit(main())
