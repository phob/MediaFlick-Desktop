#!/usr/bin/env python3
"""Run real apps against real Companions, each pair on its own Jellyfin.

  python3 scripts/e2e/companion-compatibility.py --side desktop
  python3 scripts/e2e/companion-compatibility.py --side companion
  python3 scripts/e2e/companion-compatibility.py --desktop 0.2.1 --companion build

`--side desktop` takes the app staged in build/ (`just build`) to the oldest
Companion it supports, the newest published one and the one of this checkout.
`--side companion` takes the Companion of this checkout to every published app
from 0.2.0 on, downloaded from its release. Without a side both run.

Each pair gets a clean Jellyfin at the plugin's minimum version, a film and a
series, and the services of companion_upstreams.py. The drive
companion-compatibility.mjs signs in and uses every Companion feature the pair
has in common. Nothing plays, so the apps run with External mpv, which needs no
graphics card. Linux only; evidence and report in build/e2e/companion-compatibility.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from companion_living import SERIES_TVDB
from companion_running import ROOT, Running, fetch_package, load_harness, running
from companion_upstreams import OWNED_MOVIE, SERIES, SERVICES, configure

from companion_features import listed_versions, read_list, version_key

VERIFY = ROOT / ".claude" / "skills" / "verify-mediaflick"
EXTERNAL_PLAYER = VERIFY / "seeds" / "external-mpv"
OUT = ROOT / "build" / "e2e" / "companion-compatibility"
CACHE = ROOT / "build" / "e2e" / "desktop-releases"
FIRST_DESKTOP = (0, 2, 0)
BUILD = "build"
ATTEMPT_SECONDS = 420


def published_desktop_tags(repo: Path = ROOT) -> set[str]:
    local = subprocess.run(["git", "-C", str(repo), "tag", "--list", "v*"], capture_output=True, text=True)
    tags = {line.strip() for line in local.stdout.splitlines() if line.strip()} if local.returncode == 0 else set()
    if tags:
        return tags
    remote = subprocess.run(
        ["git", "-C", str(repo), "ls-remote", "--tags", "--refs", "origin", "refs/tags/v*"],
        capture_output=True,
        text=True,
    )
    if remote.returncode != 0:
        return set()
    return {line.rsplit("refs/tags/", 1)[1].strip() for line in remote.stdout.splitlines() if "refs/tags/" in line}


def released_desktops(changelog_text: str | None = None, tags: set[str] | None = None) -> list[str]:
    text = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8") if changelog_text is None else changelog_text
    known_tags = published_desktop_tags() if tags is None else tags
    released = set(re.findall(r"^## \[(\d+\.\d+\.\d+)\] - ", text, re.MULTILINE))
    candidates = sorted((version for version in released if version_key(version) >= FIRST_DESKTOP), key=version_key)
    tagged = [version for version in candidates if f"v{version}" in known_tags]
    skipped = [version for version in candidates if f"v{version}" not in known_tags]
    if skipped:
        print(f"skipping untagged desktop versions from CHANGELOG.md: {', '.join(skipped)}", file=sys.stderr)
    if not tagged:
        raise RuntimeError("no tagged desktop releases >= 0.2.0 found; fetch git tags first")
    return tagged


def desktop(version: str) -> Path:
    if version == BUILD:
        staged = ROOT / "build" / "mediaflick-desktop"
        if not staged.is_file():
            raise SystemExit("build/mediaflick-desktop is missing; run `just build`")
        return staged
    name = f"MediaFlickDesktop-v{version}-linux-x86_64.AppImage"
    app = CACHE / name
    if not app.is_file():
        CACHE.mkdir(parents=True, exist_ok=True)
        print(f"downloading {name}", flush=True)
        partial = app.with_suffix(".part")
        with urllib.request.urlopen(f"https://github.com/phob/MediaFlick-Desktop/releases/download/v{version}/{name}", timeout=300) as source, \
                partial.open("wb") as target:
            shutil.copyfileobj(source, target)
        partial.chmod(0o755)
        partial.rename(app)
    return app


def add_library(harness, at: Running, media: Path) -> None:
    def entry(folder: str, file: str, notes: str, kind: str, name: str, ids: dict[str, int | str]) -> None:
        (media / folder / file).parent.mkdir(parents=True, exist_ok=True)
        (media / folder / file).write_bytes(b"")
        lines = "".join(f'<uniqueid type="{provider}">{value}</uniqueid>' for provider, value in ids.items())
        (media / folder / notes).write_text(f"<{kind}><title>{name}</title>{lines}</{kind}>", encoding="utf-8")

    entry("movies/The Matrix (1999)", "The Matrix (1999).mkv", "movie.nfo", "movie", "The Matrix", {"tmdb": OWNED_MOVIE, "imdb": "tt0133093"})
    entry("shows/Breaking Bad (2008)", "Season 01/Breaking Bad S01E01.mkv", "tvshow.nfo", "tvshow", "Breaking Bad", {"tmdb": SERIES, "tvdb": SERIES_TVDB})
    offline = {"EnableInternetProviders": False, "TypeOptions": [
        {"Type": kind, "MetadataFetchers": [], "ImageFetchers": []} for kind in ("Movie", "Series", "Season", "Episode")]}
    for name, kind, folder in (("Movies", "movies", "movies"), ("Shows", "tvshows", "shows")):
        query = urllib.parse.urlencode({"name": name, "collectionType": kind, "paths": str(media / folder), "refreshLibrary": "true"})
        harness.expect_ok(harness.request(at.base, "POST", f"/Library/VirtualFolders?{query}", token=at.admin,
                                          body={"LibraryOptions": offline}), f"library {name}")


def wait_for_library(harness, at: Running) -> None:
    deadline = datetime.datetime.now() + datetime.timedelta(seconds=90)
    while datetime.datetime.now() < deadline:
        found = harness.expect_ok(harness.request(
            at.base, "GET", "/Items?recursive=true&includeItemTypes=Movie,Series&fields=ProviderIds", token=at.admin), "library").json()
        if sum("Tmdb" in item.get("ProviderIds", {}) for item in found["Items"]) == 2:
            return
        subprocess.run(["sleep", "1"], check=True)
    raise RuntimeError("Jellyfin did not pick up the film and the series")


def save_session(harness, at: Running, config: Path) -> None:
    """The session `just verify-login` would have cached, for the drive to approve its own sign-in with."""
    server = harness.request(at.base, "GET", "/System/Info/Public").json()
    folder = config / "mediaflick-verify" / "accounts"
    folder.mkdir(parents=True)
    port = at.base.rsplit(":", 1)[1]
    (folder / f"http_127.0.0.1_{port}.json").write_text(json.dumps({
        "server": at.base, "serverUrl": at.base, "serverId": server["Id"], "userId": at.user, "userName": harness.ADMIN_USER,
        "deviceId": "mediaflick-companion-e2e", "token": at.admin, "savedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }), encoding="utf-8")


def run_pair(harness, binary: Path, app: str, companion: str, package: Path, scratch_base: Path, stamp: str) -> dict[str, object]:
    result: dict[str, object] = {"desktop": app, "companion": companion, "passed": False}
    run_id = f"companion-compatibility-{app}-{companion}-{stamp}"
    evidence = ROOT / "build" / "verify" / run_id
    result["evidence"] = str(evidence.relative_to(ROOT))
    try:
        with running(harness, companion, package, binary, scratch_base) as at, tempfile.TemporaryDirectory(prefix="mf-compat-") as config:
            configure(harness, at.base, at.admin, at.url, SERVICES)
            at.restart()
            add_library(harness, at, at.console.parent / "media")
            wait_for_library(harness, at)
            save_session(harness, at, Path(config))
            environment = {**os.environ, "XDG_CONFIG_HOME": config, "MEDIAFLICK_VERIFY_HARD_TIMEOUT": str(ATTEMPT_SECONDS)}
            environment.pop("MEDIAFLICK_DESKTOP_EXE", None)
            if app != BUILD:
                environment["MEDIAFLICK_DESKTOP_EXE"] = str(desktop(app))
            drive = subprocess.run(
                ["bash", str(VERIFY / "scripts" / "isolate-linux.sh"), "node", str(VERIFY / "scripts" / "session.mjs"), "companion-compatibility",
                 "--run-id", run_id, "--account", at.base, "--signed-out", "--seed", str(EXTERNAL_PLAYER), "--timeout", str(ATTEMPT_SECONDS - 60)],
                cwd=ROOT, env=environment, capture_output=True, text=True,
            )
            evidence.mkdir(parents=True, exist_ok=True)
            (evidence / "wrapper.log").write_text(drive.stdout + drive.stderr, encoding="utf-8")
            outcome = json.loads((evidence / "result.json").read_text(encoding="utf-8")) if (evidence / "result.json").is_file() else {}
            used = evidence / "companion-compatibility.json"
            result["used"] = json.loads(used.read_text(encoding="utf-8")).get("used") if used.is_file() else None
            result["passed"] = drive.returncode == 0 and outcome.get("passed") is True and not at.services.unknown
            if not result["passed"]:
                unplayed = f"companion_upstreams.py does not play {', '.join(at.services.unknown)}" if at.services.unknown else None
                result["error"] = (outcome.get("error") or unplayed or f"exit {drive.returncode}; see {result['evidence']}/wrapper.log").split("\n")[0]
    except (RuntimeError, OSError, ValueError) as error:
        result["error"] = str(error)
    return result


def desktop_pairs() -> list[tuple[str, str]]:
    minimum, published = f"{read_list()[0]}.0", listed_versions()
    newest = max(published, key=version_key)
    return [(BUILD, companion) for companion in dict.fromkeys((minimum, newest, BUILD))]


def companion_pairs() -> list[tuple[str, str]]:
    return [(app, BUILD) for app in released_desktops()]


def pairs(side: str | None) -> list[tuple[str, str]]:
    if side == "desktop":
        return desktop_pairs()
    if side == "companion":
        return companion_pairs()
    return [*desktop_pairs(), *companion_pairs()]


def selected_pairs(side: str | None, desktop_version: str | None, companion_version: str | None) -> list[tuple[str, str]]:
    if desktop_version or companion_version:
        return [(desktop_version or BUILD, companion_version or BUILD)]
    return pairs(side)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--side", choices=("desktop", "companion"), help="only this side of the matrix")
    parser.add_argument("--desktop", help="one app: `build` or a published version such as 0.2.1")
    parser.add_argument("--companion", help="one Companion: `build` or a published version such as 0.2.3.0")
    parser.add_argument("--jobs", type=int, default=3, help="pairs to run at the same time")
    parser.add_argument("--cache-dir", type=Path, default=ROOT / "build" / "e2e" / "jellyfin-servers")
    args = parser.parse_args()
    if sys.platform != "linux":
        raise SystemExit("the compatibility runs need Linux")
    wanted = selected_pairs(args.side, args.desktop, args.companion)
    harness = load_harness()
    minimum = ".".join(harness.load_package_module().target_abi().split(".")[:2])
    args.cache_dir.mkdir(parents=True, exist_ok=True)
    binary = harness.fetch_server(minimum, args.cache_dir, harness.server_arch())
    for app in dict.fromkeys(app for app, _ in wanted):
        desktop(app)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    with tempfile.TemporaryDirectory(prefix="companion-package-") as work:
        packages = {}
        for companion in dict.fromkeys(companion for _, companion in wanted):
            if companion == BUILD:
                packages[companion], _ = harness.build_package(Path(work))
            else:
                packages[companion] = Path(work) / f"{companion}.zip"
                packages[companion].write_bytes(fetch_package(harness.SITE_MANIFEST, companion))
        with ThreadPoolExecutor(max(1, args.jobs)) as pool:
            results = list(pool.map(lambda pair: run_pair(harness, binary, *pair, packages[pair[1]], args.cache_dir, stamp), wanted))
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "report.json").write_text(json.dumps({"passed": all(result["passed"] for result in results), "pairs": results}, indent=2) + "\n", encoding="utf-8")
    for result in results:
        print(f"{'PASS' if result['passed'] else 'FAIL'} app {result['desktop']} with Companion {result['companion']}"
              + (f": {', '.join(result['used'])}" if result["passed"] else f": {result['error']} ({result['evidence']})"))
    print(f"report: {(OUT / 'report.json').relative_to(ROOT)}")
    return 0 if all(result["passed"] for result in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
