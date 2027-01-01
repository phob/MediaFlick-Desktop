"""A clean Jellyfin with one Companion package and the services of companion_upstreams.py."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import sys
import urllib.request
import zipfile
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterator

from companion_living import RESTRICTIONS, _user
from companion_upstreams import Services, played

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "ci"))


def load_harness():
    spec = importlib.util.spec_from_file_location("companion_jellyfin", Path(__file__).with_name("companion-jellyfin.py"))
    if spec is None or spec.loader is None:
        raise SystemExit("cannot load scripts/e2e/companion-jellyfin.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def fetch_package(manifest: Path, version: str) -> bytes:
    listed = {entry["version"]: entry for plugin in json.loads(manifest.read_text(encoding="utf-8")) for entry in plugin["versions"]}
    if version not in listed:
        raise SystemExit(f"{version} is not in {manifest.relative_to(ROOT)}; it lists {', '.join(listed)}.")
    with urllib.request.urlopen(listed[version]["sourceUrl"], timeout=120) as response:
        package = response.read()
    if hashlib.md5(package, usedforsecurity=False).hexdigest() != listed[version]["checksum"].lower():
        raise SystemExit(f"the published package of {version} does not match its checksum in the manifest")
    return package


@dataclass
class Running:
    base: str
    admin: str
    limited: str
    user: str
    jellyfin: str
    url: str
    services: Services
    restart: Callable[[], str]
    console: Path

    def warnings(self) -> list[str]:
        """What Jellyfin wrote about the Companion, for a run that failed."""
        lines = self.console.read_text(encoding="utf-8", errors="replace").splitlines()
        return [line for line in lines if "Jellyfin.Plugin.MediaFlick" in line]


@contextmanager
def running(harness, name: str, package: Path, binary: Path, scratch_base: Path) -> Iterator[Running]:
    """A clean Jellyfin with this package installed and the played services in reach."""
    with harness.scratch_directory(f"companion-{name}-", scratch_base) as scratch:
        with played(scratch) as (services, url, environment):
            server = harness.Server(binary, scratch)
            plugin = server.data / "plugins" / f"MediaFlick Companion_{name}"
            plugin.mkdir(parents=True)
            with zipfile.ZipFile(package) as zipped:
                zipped.extractall(plugin)

            def start() -> str:
                server.stop()
                return server.start(scratch / "console.log", environment)["Version"]

            try:
                jellyfin = start()
                harness.complete_wizard(server.base)
                admin = harness.sign_in(server.base)
                limited = _user(harness.request, server.base, admin, "e2e-limited", RESTRICTIONS["folders"])
                user = harness.expect_ok(harness.request(server.base, "GET", "/Users/Me", token=admin), "account").json()["Id"]
                services.jellyfin_users = [user]
                yield Running(server.base, admin, limited, user, jellyfin, url, services, start, scratch / "console.log")
            finally:
                server.stop()
