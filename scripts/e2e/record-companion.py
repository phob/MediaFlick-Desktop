#!/usr/bin/env python3
"""Record what a released Companion advertises and answers, from the released package itself.

  python3 scripts/e2e/record-companion.py 0.2.3.0 [0.2.2.0 ...]
  python3 scripts/e2e/record-companion.py --check 0.2.3.0
  python3 scripts/e2e/record-companion.py --build

Each version must be listed in website/public/companion/manifest.json. Its
published package is downloaded, its checksum compared with the manifest, and
installed unchanged on a clean Jellyfin at the plugin's minimum version.

companion/released/<version>.json: GET /MediaFlick/info with every combination
of the five services configured, as the administrator and as a user limited to
some folders. scripts/ci/companion_features.py holds the feature list to it.

companion/answers/<version>.json: the answer to each request in
companion/requests.json that the version has the feature for. The Rust tests let
the app read them, and `--build` holds the Companion of this checkout to them.

A recording is written once: `--check` repeats it and compares instead. The five
services are played by companion_upstreams.py. No request leaves the machine
except the downloads of Jellyfin and of the package.
"""

from __future__ import annotations

import argparse
import base64
import itertools
import json
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

from companion_running import ROOT, Running, fetch_package, load_harness, running
from companion_upstreams import MOVIE, SERVICES, configure

import companion_answers

ADVERTISED = ROOT / "companion" / "released"
ANSWERS = ROOT / "companion" / "answers"
REQUESTS = ROOT / "companion" / "requests.json"
USER = "0123456789abcdef0123456789abcdef"


def record_advertised(harness, at: Running, version: str) -> list[dict]:
    rows = []
    for count in range(len(SERVICES) + 1):
        for chosen in itertools.combinations(SERVICES, count):
            configure(harness, at.base, at.admin, at.url, chosen)
            for restricted, token in ((False, at.admin), (True, at.limited)):
                info = harness.expect_ok(harness.request(at.base, "GET", "/MediaFlick/info", token=token), "info").json()
                if not version.startswith(info["pluginVersion"]) or info["apiVersion"] != 1:
                    raise RuntimeError(f"{version} answers as {info['pluginVersion']}, API {info['apiVersion']}")
                rows.append({"services": list(chosen), "restricted": restricted, "capabilities": info["capabilities"]})
    return rows


def ask(harness, at: Running, request: dict) -> dict:
    """The request with the status and body the Companion answers it with."""
    body = request.get("body")
    call = urllib.request.Request(
        at.base + request["path"], method=request["method"], data=None if body is None else json.dumps(body).encode("utf-8"),
        headers={"Authorization": f'{harness.CLIENT}, Token="{at.admin}"', "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(call, timeout=60) as reply:
            status, kind, data = reply.status, reply.headers.get_content_type(), reply.read()
    except urllib.error.HTTPError as error:
        status, kind, data = error.code, "application/json", error.read()
    if kind == "application/json":
        answer = json.loads(data.decode("utf-8").replace(at.user, USER)) if data else None
    else:
        answer = {"contentType": kind, "base64": base64.b64encode(data).decode("ascii")}
    kept = {name: request[name] for name in ("method", "path", "body") if name in request}
    return {**kept, "status": status, "answer": answer}


def record_answers(harness, at: Running, requests: list[dict]) -> list[dict]:
    """The answers with every service set up.

    Jellyfin restarts first: the Companion fills its calendar then and keeps it
    for hours. Reading the calendar once waits for that, and with it for the
    state of Sonarr and Radarr in `/MediaFlick/info`. Seerr starts each request with the same list, so that what one
    leaves there does not show in the answer to another.
    """
    configure(harness, at.base, at.admin, at.url, SERVICES)
    at.restart()
    harness.expect_ok(harness.request(at.base, "GET", "/MediaFlick/calendar", token=at.admin), "calendar")
    offered = harness.expect_ok(harness.request(at.base, "GET", "/MediaFlick/info", token=at.admin), "info").json()["capabilities"]
    answers = []
    for request in requests:
        if request["feature"] in (None, *offered):
            at.services.requests = [at.services.request_record({"mediaType": "movie", "mediaId": MOVIE})]
            answers.append(ask(harness, at, request))
    failed = [f"{answer['method']} {answer['path']}: HTTP {answer['status']} {answer['answer']}" for answer in answers if answer["status"] >= 300]
    if failed or at.services.unknown:
        raise RuntimeError("\n".join(["the Companion refused what it offers, or asked for something companion_upstreams.py does not play:",
                                      *failed, *at.services.unknown, *at.warnings()]))
    return answers


def render(recording: dict[str, object], rows: str) -> str:
    lines = ",\n".join("    " + json.dumps(row) for row in recording[rows])
    head = "".join(f"  {json.dumps(name)}: {json.dumps(recording[name])},\n" for name in ("version", "jellyfin"))
    return f'{{\n{head}  "{rows}": [\n{lines}\n  ]\n}}\n'


def write_or_compare(path: Path, version: str, jellyfin: str, rows: str, found: list[dict], check: bool) -> list[str]:
    if not check:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(render({"version": version, "jellyfin": jellyfin, rows: found}, rows), encoding="utf-8")
        print(f"recorded {path.relative_to(ROOT)}")
        return []
    before = json.loads(path.read_text(encoding="utf-8"))[rows]
    if rows == "answers":
        return companion_answers.broken(before, found, json.loads(REQUESTS.read_text(encoding="utf-8")))
    return [] if before == found else [f"{path.relative_to(ROOT)} differs"]


def check_build(harness, binary: Path, scratch_base: Path, requests: list[dict]) -> int:
    """The Companion of this checkout keeps every recorded answer."""
    with tempfile.TemporaryDirectory(prefix="companion-package-") as work:
        package, _ = harness.build_package(Path(work))
        with running(harness, "build", package, binary, scratch_base) as at:
            now = record_answers(harness, at, requests)
    failed = False
    for path in sorted(ANSWERS.glob("*.json")):
        recording = json.loads(path.read_text(encoding="utf-8"))
        problems = companion_answers.broken(recording["answers"], now, requests)
        failed |= bool(problems)
        print(f"{'FAIL' if problems else 'PASS'} answers of {recording['version']}: {len(recording['answers'])}")
        for problem in problems:
            print(f"  {problem}")
    if failed:
        print("Apps that are already installed read these answers. Add fields or a new feature; never change a released answer.")
    return 1 if failed else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("versions", nargs="*", help="published Companion versions such as 0.2.3.0")
    parser.add_argument("--check", action="store_true", help="repeat a recording and compare it instead of writing one")
    parser.add_argument("--build", action="store_true", help="hold the Companion of this checkout to every recorded answer")
    parser.add_argument("--cache-dir", type=Path, default=ROOT / "build" / "e2e" / "jellyfin-servers")
    args = parser.parse_args()
    if args.build == bool(args.versions):
        parser.error("pass versions to record, or --build")
    harness = load_harness()
    minimum = ".".join(harness.load_package_module().target_abi().split(".")[:2])
    args.cache_dir.mkdir(parents=True, exist_ok=True)
    binary = harness.fetch_server(minimum, args.cache_dir, harness.server_arch())
    requests = json.loads(REQUESTS.read_text(encoding="utf-8"))
    if args.build:
        return check_build(harness, binary, args.cache_dir, requests)
    problems = []
    for version in args.versions:
        paths = {"advertised": ADVERTISED / f"{version}.json", "answers": ANSWERS / f"{version}.json"}
        todo = {rows: path for rows, path in paths.items() if path.exists() == args.check}
        if not todo or (args.check and len(todo) < 2):
            raise SystemExit(f"{version}: {'not recorded' if args.check else 'already recorded; a recording never changes'}.")
        with tempfile.TemporaryDirectory(prefix="companion-package-") as work:
            package = Path(work) / "package.zip"
            package.write_bytes(fetch_package(harness.SITE_MANIFEST, version))
            with running(harness, version, package, binary, args.cache_dir) as at:
                for rows, path in todo.items():
                    found = record_advertised(harness, at, version) if rows == "advertised" else record_answers(harness, at, requests)
                    problems += [f"{version}: {problem}" for problem in write_or_compare(path, version, at.jellyfin, rows, found, args.check)]
    print("\n".join(problems) if problems else "every recording holds" if args.check else "done")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
