#!/usr/bin/env python3
"""Boot a local Jellyfin 12 + MediaFlick Companion + loopback Arr/Seerr + fixture proxy stack for website showcase captures."""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.parse
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
E2E_DIR = ROOT / "scripts" / "e2e"
CATALOG_PATH = Path(__file__).resolve().parent / "showcase-catalog.json"
SHOWCASE_BASE = ROOT / "build" / "website-capture"
MEDIA_ROOT = SHOWCASE_BASE / "showcase-media"
LIBRARY_ROOT = MEDIA_ROOT / "library"
CONNECTION_FILE = SHOWCASE_BASE / "showcase-connection.json"
USERNAME = "cinema"
PASSWORD = "showcase-password"


def load_companion_e2e():
    if str(E2E_DIR) not in sys.path:
        sys.path.insert(0, str(E2E_DIR))
    spec = importlib.util.spec_from_file_location("companion_jellyfin", E2E_DIR / "companion-jellyfin.py")
    if spec is None or spec.loader is None:
        raise SystemExit("cannot load scripts/e2e/companion-jellyfin.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules["companion_jellyfin"] = module
    spec.loader.exec_module(module)
    return module


def start_node_server(args: list[str], log_path: Path) -> tuple[subprocess.Popen[str], dict[str, object]]:
    proc = subprocess.Popen(
        ["node", str(Path(__file__).resolve().parent / "showcase-providers.mjs"), *args],
        stdout=subprocess.PIPE,
        stderr=log_path.open("w", encoding="utf-8"),
        text=True,
        cwd=str(ROOT),
    )
    assert proc.stdout is not None
    line = proc.stdout.readline().strip()
    if not line:
        code = proc.poll()
        raise RuntimeError(f"showcase-providers {' '.join(args)} exited early ({code}); see {log_path}")
    info = json.loads(line)
    return proc, info


def stop_proc(proc: subprocess.Popen | None) -> None:
    if proc is None or proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()


def setup_wizard_cinema(cj, base: str) -> None:
    cj.expect_ok(
        cj.request(
            base,
            "POST",
            "/Startup/Configuration",
            body={"UICulture": "en-US", "MetadataCountryCode": "US", "PreferredMetadataLanguage": "en"},
        ),
        "startup configuration",
    )
    cj.expect_ok(cj.request(base, "GET", "/Startup/User"), "startup user lookup")
    cj.expect_ok(
        cj.request(base, "POST", "/Startup/User", body={"Name": USERNAME, "Password": PASSWORD}),
        "startup cinema user",
    )
    cj.expect_ok(cj.request(base, "POST", "/Startup/Complete"), "startup completion")


def sign_in_cinema(cj, base: str) -> tuple[str, str]:
    session = cj.expect_ok(
        cj.request(base, "POST", "/Users/AuthenticateByName", body={"Username": USERNAME, "Pw": PASSWORD}),
        "cinema sign-in",
    ).json()
    if not isinstance(session, dict) or not isinstance(session.get("AccessToken"), str):
        raise RuntimeError("cinema sign-in returned no access token")
    user_id = str(session["User"]["Id"])
    return session["AccessToken"], user_id


def add_local_library(cj, base: str, token: str, name: str, collection_type: str, folder: Path, item_types: list[str]) -> None:
    type_options = [
        {
            "Type": item_type,
            "MetadataFetchers": [],
            "MetadataFetcherOrder": [],
            "ImageFetchers": [],
            "ImageFetcherOrder": [],
        }
        for item_type in item_types
    ]
    body = {
        "LibraryOptions": {
            "EnablePhotos": False,
            "EnableRealtimeMonitor": False,
            "EnableInternetProviders": False,
            "EnableChapterImageExtraction": False,
            "ExtractChapterImagesDuringLibraryScan": False,
            "MetadataSavers": [],
            "DisabledLocalMetadataReaders": [],
            "LocalMetadataReaderOrder": ["Nfo"],
            "DisabledSubtitleFetchers": [],
            "SubtitleFetcherOrder": [],
            "TypeOptions": type_options,
            "PathInfos": [{"Path": str(folder)}],
        }
    }
    query = urllib.parse.urlencode({"name": name, "collectionType": collection_type, "refreshLibrary": "false"})
    cj.expect_ok(cj.request(base, "POST", f"/Library/VirtualFolders?{query}", token=token, body=body), f"add library {name}")


def wait_for_library_scan(cj, base: str, token: str, user_id: str, expected_movies: int, expected_series: int, expected_episodes: int) -> list[dict[str, object]]:
    cj.expect_ok(cj.request(base, "POST", "/Library/Refresh", token=token), "trigger library refresh")
    deadline = time.monotonic() + 180
    last_counts = (0, 0, 0)
    while time.monotonic() < deadline:
        query = urllib.parse.urlencode({
            "Recursive": "true",
            "IncludeItemTypes": "Movie,Series,Episode",
            "Fields": "ProviderIds,MediaSources,Overview,Genres",
        })
        payload = cj.expect_ok(cj.request(base, "GET", f"/Users/{user_id}/Items?{query}", token=token), "list scanned items").json()
        items = payload.get("Items", []) if isinstance(payload, dict) else []
        movies = [item for item in items if item.get("Type") == "Movie"]
        series = [item for item in items if item.get("Type") == "Series"]
        episodes = [item for item in items if item.get("Type") == "Episode"]
        counts = (len(movies), len(series), len(episodes))
        if counts != last_counts:
            print(f"scan progress: movies={counts[0]}/{expected_movies} series={counts[1]}/{expected_series} episodes={counts[2]}/{expected_episodes}", flush=True)
            last_counts = counts
        movies_ready = len(movies) >= expected_movies and all(item.get("ProviderIds", {}).get("Tmdb") for item in movies)
        series_ready = len(series) >= expected_series and all(item.get("ProviderIds", {}).get("Tvdb") for item in series)
        episodes_ready = len(episodes) >= expected_episodes
        if movies_ready and series_ready and episodes_ready:
            time.sleep(3)
            return items
        time.sleep(2)
    raise RuntimeError(f"library scan timed out at {last_counts} (expected {expected_movies}, {expected_series}, {expected_episodes})")


def seed_watch_state(cj, base: str, token: str, user_id: str, catalog: dict[str, object], items: list[dict[str, object]]) -> None:
    movies_by_tmdb = {
        str(item.get("ProviderIds", {}).get("Tmdb", "")): item
        for item in items
        if item.get("Type") == "Movie"
    }
    series_by_tvdb = {
        str(item.get("ProviderIds", {}).get("Tvdb", "")): item
        for item in items
        if item.get("Type") == "Series"
    }
    episodes_by_key = {
        (item.get("SeriesId"), item.get("ParentIndexNumber"), item.get("IndexNumber")): item
        for item in items
        if item.get("Type") == "Episode"
    }

    def set_resume(item: dict[str, object], fraction: float) -> None:
        item_id = str(item["Id"])
        runtime = int(item.get("RunTimeTicks") or 600_000_000)
        position = max(10_000_000, int(runtime * fraction))
        cj.expect_ok(
            cj.request(base, "POST", "/Sessions/Playing", token=token, body={"ItemId": item_id, "PositionTicks": position}),
            f"start playback {item.get('Name')}",
        )
        cj.expect_ok(
            cj.request(base, "POST", "/Sessions/Playing/Stopped", token=token, body={"ItemId": item_id, "PositionTicks": position}),
            f"stop playback {item.get('Name')}",
        )

    for show in catalog["series"]:
        series_item = series_by_tvdb.get(str(show["tvdbId"]))
        if series_item is None:
            continue
        series_id = series_item["Id"]
        for ep in show["episodes"]:
            if not ep.get("onDisk"):
                continue
            ep_item = episodes_by_key.get((series_id, ep["season"], ep["episode"]))
            if ep_item is None:
                continue
            if ep.get("watched"):
                cj.expect_ok(cj.request(base, "POST", f"/Users/{user_id}/PlayedItems/{ep_item['Id']}", token=token), f"mark watched {ep['title']}")
            elif ep.get("resumeFraction"):
                set_resume(ep_item, float(ep["resumeFraction"]))

    time.sleep(1.1)
    for movie in catalog["movies"]:
        if not movie.get("inLibrary") or not movie.get("resumeFraction"):
            continue
        item = movies_by_tmdb.get(str(movie["tmdbId"]))
        if item is not None:
            set_resume(item, float(movie["resumeFraction"]))
            time.sleep(0.25)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", default="", help="Jellyfin minor version such as 12.0")
    parser.add_argument("--cache-dir", type=Path, default=ROOT / "build" / "e2e" / "jellyfin-servers")
    parser.add_argument("--run", nargs=argparse.REMAINDER, help="Command to execute once showcase stack is live")
    args = parser.parse_args()

    if not (LIBRARY_ROOT / "Movies").is_dir() or not (LIBRARY_ROOT / "Shows").is_dir():
        raise SystemExit("showcase media missing; run `node scripts/website/showcase-media.mjs` first")

    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    cj = load_companion_e2e()
    arch = cj.server_arch()
    target_abi = cj.load_package_module().target_abi()
    major, minor = target_abi.split(".")[:2]
    version = args.version or f"{major}.{minor}"
    args.cache_dir.mkdir(parents=True, exist_ok=True)
    binary = cj.fetch_server(version, args.cache_dir, arch)

    logs_dir = SHOWCASE_BASE / "server-logs"
    logs_dir.mkdir(parents=True, exist_ok=True)

    arr_proc = None
    proxy_proc = None
    jf_server = None
    exit_code = 0

    with tempfile.TemporaryDirectory(prefix="mediaflick-showcase-jf-", dir=SHOWCASE_BASE) as scratch:
        scratch_path = Path(scratch)
        archive, meta = cj.build_package(scratch_path / "pkg")
        jf_server = cj.Server(binary, scratch_path)
        plugin_dir = jf_server.data / "plugins" / f"MediaFlick Companion_{meta['version']}"
        plugin_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(archive) as zipped:
            zipped.extractall(plugin_dir)

        try:
            print(f"starting Jellyfin {version} with Companion {meta['version']}...", flush=True)
            public = jf_server.start(logs_dir / "jellyfin-console.log")
            print(f"Jellyfin ready: {public.get('Version')} at {jf_server.base}", flush=True)
            setup_wizard_cinema(cj, jf_server.base)
            token, user_id = sign_in_cinema(cj, jf_server.base)

            add_local_library(cj, jf_server.base, token, "Movies", "movies", LIBRARY_ROOT / "Movies", ["Movie"])
            add_local_library(cj, jf_server.base, token, "Shows", "tvshows", LIBRARY_ROOT / "Shows", ["Series", "Season", "Episode"])

            expected_movies = sum(1 for movie in catalog["movies"] if movie.get("inLibrary"))
            expected_series = sum(1 for show in catalog["series"] if show.get("inLibrary", True))
            expected_episodes = sum(
                1 for show in catalog["series"] if show.get("inLibrary", True)
                for ep in show["episodes"] if ep.get("onDisk")
            )
            items = wait_for_library_scan(cj, jf_server.base, token, user_id, expected_movies, expected_series, expected_episodes)
            seed_watch_state(cj, jf_server.base, token, user_id, catalog, items)

            arr_proc, arr_info = start_node_server(["arr", "0", user_id], logs_dir / "arr-stderr.log")
            arr_base = str(arr_info["baseUrl"])
            proxy_proc, proxy_info = start_node_server(["proxy", jf_server.base, "0"], logs_dir / "proxy-stderr.log")
            proxy_base = str(proxy_info["baseUrl"])

            cj.expect_ok(
                cj.request(
                    jf_server.base,
                    "POST",
                    "/MediaFlick/admin/config",
                    token=token,
                    body={
                        "sonarr": {"enabled": True, "baseUrl": f"{arr_base}/sonarr", "apiKey": "showcase-sonarr-key"},
                        "radarr": {"enabled": True, "baseUrl": f"{arr_base}/radarr", "apiKey": "showcase-radarr-key"},
                        "seerr": {"enabled": True, "baseUrl": f"{arr_base}/seerr", "apiKey": "showcase-seerr-key"},
                        "autoImportSeerrUsers": False,
                    },
                ),
                "configure Companion Arr/Seerr endpoints",
            )
            jf_server.stop()
            jf_server.start(logs_dir / "jellyfin-console-restarted.log")
            token, user_id = sign_in_cinema(cj, jf_server.base)

            info = cj.expect_ok(cj.request(proxy_base, "GET", "/MediaFlick/info", token=token), "verify /MediaFlick/info").json()
            arrivals = cj.expect_ok(cj.request(proxy_base, "GET", "/MediaFlick/living/arrivals", token=token), "verify arrivals").json()
            living_series = cj.expect_ok(
                cj.request(proxy_base, "GET", "/MediaFlick/living/series?tvdbId=910001&tmdbId=910001", token=token),
                "verify living series",
            ).json()
            calendar = cj.expect_ok(cj.request(proxy_base, "GET", "/MediaFlick/calendar", token=token), "verify calendar").json()
            seerr_status = cj.expect_ok(cj.request(proxy_base, "GET", "/MediaFlick/seerr/status", token=token), "verify seerr status").json()
            seerr_reqs = cj.expect_ok(cj.request(proxy_base, "GET", "/MediaFlick/seerr/requests", token=token), "verify seerr requests").json()
            print(
                f"Companion verified: caps={len(info.get('capabilities', []))} arrivals={len(arrivals.get('items', []))} "
                f"livingSeasons={len(living_series.get('seasons', []))} calendar={len(calendar.get('entries', []))} "
                f"seerrLinked={seerr_status.get('linked')} requests={len(seerr_reqs.get('results', []))}",
                flush=True,
            )

            connection = {
                "proxyUrl": proxy_base,
                "jellyfinUrl": jf_server.base,
                "arrUrl": arr_base,
                "username": USERNAME,
                "password": PASSWORD,
                "userId": user_id,
                "serverVersion": public.get("Version"),
                "companionVersion": meta["version"],
            }
            CONNECTION_FILE.write_text(json.dumps(connection, indent=2) + "\n", encoding="utf-8")
            print(f"showcase ready: {proxy_base} (connection written to {CONNECTION_FILE.relative_to(ROOT)})", flush=True)

            if args.run:
                cmd = args.run[1:] if args.run[0] == "--" else args.run
                env = {**os.environ, "MEDIAFLICK_SHOWCASE_URL": proxy_base, "MEDIAFLICK_VERIFY_SCREEN": "1920x1080x24"}
                completed = subprocess.run(cmd, env=env, cwd=str(ROOT))
                exit_code = completed.returncode
            else:
                stop_event = False

                def handle_signal(_signum, _frame):
                    nonlocal stop_event
                    stop_event = True

                signal.signal(signal.SIGTERM, handle_signal)
                signal.signal(signal.SIGINT, handle_signal)
                while not stop_event:
                    time.sleep(0.5)
        finally:
            stop_proc(proxy_proc)
            stop_proc(arr_proc)
            if jf_server is not None:
                jf_server.stop()
                if jf_server.logs.is_dir():
                    shutil.copytree(jf_server.logs, logs_dir / "jellyfin", dirs_exist_ok=True)
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
