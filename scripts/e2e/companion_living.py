"""Living-library checks for scripts/e2e/companion-jellyfin.py.

A loopback HTTP server plays Radarr and Sonarr (paths /radarr and /sonarr)
with realistic v3 queue, series, episode and movie answers whose records carry
release titles, indexers, download clients, output paths, download ids and
status messages. The Companion is pointed at it through
POST /MediaFlick/admin/config, then /MediaFlick/info, /MediaFlick/living/* and
/MediaFlick/calendar are read as the administrator, as an unrestricted user
and as users restricted by folders, by a parental rating limit, by a blocked
tag and by an allowed tag.
"""

from __future__ import annotations

import datetime
import http.server
import json
import threading
import urllib.parse
from typing import Callable

API_KEY = "e2e-arr-key"
MOVIE_TMDB = 603
SERIES_TVDB = 81189
SERIES_TMDB = 1396
NEXT_AIRING = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=30)).strftime("%Y-%m-%dT02:00:00Z")
NEXT_SEASON = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=60)).strftime("%Y-%m-%dT02:00:00Z")
RADARR_TOTAL = 305
LEAKS = [
    "Living.E2E.2026.1080p.BluRay.x264-LEAKGROUP",
    "LeakTracker",
    "LeakClient",
    "/downloads/leak/path",
    "LEAKHASH0123456789ABCDEF",
    "leak: unregistered torrent",
]
UNRESTRICTED_USER = "e2e-living-open"
RESTRICTIONS: dict[str, dict[str, object]] = {
    "folders": {"EnableAllFolders": False, "EnabledFolders": []},
    "parental-rating": {"MaxParentalRating": 13},
    "blocked-tags": {"BlockedTags": ["e2e-blocked"]},
    "allowed-tags": {"AllowedTags": ["e2e-allowed"]},
}
CALENDAR = "/MediaFlick/calendar?start=2000-01-01&end=2100-01-01"
USER_PASSWORD = "e2e-living-password"


def _record(record_id: int, status: str, tracked_state: str, tracked_status: str) -> dict[str, object]:
    return {
        "id": record_id,
        "size": 4000,
        "sizeleft": 1040,
        "timeleft": "00:03:05",
        "status": status,
        "trackedDownloadState": tracked_state,
        "trackedDownloadStatus": tracked_status,
        "title": LEAKS[0],
        "indexer": LEAKS[1],
        "downloadClient": LEAKS[2],
        "outputPath": LEAKS[3],
        "downloadId": LEAKS[4],
        "errorMessage": LEAKS[5],
        "statusMessages": [{"title": LEAKS[0], "messages": [LEAKS[5]]}],
        "quality": {"quality": {"id": 7, "name": "Bluray-1080p"}},
    }


def _radarr_queue(page: int) -> dict[str, object]:
    start = (page - 1) * 100
    count = max(0, min(100, RADARR_TOTAL - start))
    records = []
    for index in range(start, start + count):
        record = _record(index + 1, "downloading", "downloading", "ok")
        tmdb = MOVIE_TMDB if index == 0 else 900000 + index
        record["movie"] = {"title": f"E2E Movie {tmdb}", "tmdbId": tmdb}
        records.append(record)
    if page == 1:
        records[1] = {**records[1], "status": "completed", "trackedDownloadState": "importPending",
                      "trackedDownloadStatus": "warning"}
    return {"page": page, "pageSize": 100, "totalRecords": RADARR_TOTAL, "records": records}


def _sonarr_queue() -> dict[str, object]:
    record = _record(1, "downloading", "downloading", "ok")
    record["series"] = {"title": "E2E Series", "tvdbId": SERIES_TVDB, "tmdbId": SERIES_TMDB}
    record["episode"] = {"seasonNumber": 1, "episodeNumber": 3, "title": "Third", "hasFile": False}
    return {"page": 1, "pageSize": 100, "totalRecords": 1, "records": [record]}


def _answer(path: str, query: dict[str, list[str]]) -> object | None:
    service, _, rest = path.lstrip("/").partition("/")
    if rest == "api/v3/queue":
        page = int(query.get("page", ["1"])[0])
        return _radarr_queue(page) if service == "radarr" else _sonarr_queue()
    if service == "radarr" and rest == "api/v3/movie":
        tmdb = int(query.get("tmdbId", [str(MOVIE_TMDB)])[0])
        if tmdb != MOVIE_TMDB:
            return []
        return [{"title": f"E2E Movie {tmdb}", "tmdbId": tmdb, "monitored": True, "hasFile": False,
                 "status": "released", "inCinemas": "2026-03-01T00:00:00Z", "digitalRelease": "2026-06-01T00:00:00Z",
                 "path": LEAKS[3]}]
    if service == "sonarr" and rest == "api/v3/series":
        return [{"id": 7, "title": "E2E Series", "tvdbId": SERIES_TVDB, "tmdbId": SERIES_TMDB, "status": "continuing",
                 "monitored": True, "path": LEAKS[3],
                 "seasons": [{"seasonNumber": 1, "monitored": True, "statistics": {"episodeFileCount": 1}},
                             {"seasonNumber": 2, "monitored": False, "statistics": {"episodeFileCount": 0}}]}]
    if service == "sonarr" and rest == "api/v3/episode":
        return [{"seasonNumber": 1, "episodeNumber": number, "title": f"Episode {number}", "monitored": True,
                 "hasFile": number == 1, "airDateUtc": "2026-01-0%dT02:00:00Z" % number} for number in (1, 2, 3)]
    if service == "sonarr" and rest == "api/v3/calendar" and query.get("unmonitored") == ["true"]:
        return [{"seriesId": 7, "seasonNumber": 1, "episodeNumber": 4, "monitored": False, "airDateUtc": NEXT_AIRING},
                {"seriesId": 7, "seasonNumber": 2, "episodeNumber": 1, "monitored": False, "airDateUtc": NEXT_SEASON}]
    if service == "sonarr" and rest == "api/v3/calendar" and query.get("unmonitored") == ["false"]:
        return [{"title": "Fourth", "seasonNumber": 1, "episodeNumber": 4, "monitored": True, "hasFile": False,
                 "airDateUtc": NEXT_AIRING,
                 "series": {"title": "E2E Series", "tvdbId": SERIES_TVDB, "tmdbId": SERIES_TMDB, "path": LEAKS[3]}}]
    if rest == "api/v3/system/status":
        return {"version": "4.0.0"}
    return None


class _ArrHandler(http.server.BaseHTTPRequestHandler):
    requests: list[str] = []

    def do_GET(self) -> None:
        url = urllib.parse.urlsplit(self.path)
        type(self).requests.append(self.path)
        if self.headers.get("X-Api-Key") != API_KEY:
            self._reply(401, {"error": "bad key"})
            return
        body = _answer(url.path, urllib.parse.parse_qs(url.query))
        self._reply(404, {"error": "unknown"}) if body is None else self._reply(200, body)

    def _reply(self, status: int, body: object) -> None:
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format: str, *args: object) -> None:
        return


def start_arr() -> tuple[str, http.server.ThreadingHTTPServer]:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _ArrHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_address[1]}", server


Request = Callable[..., object]


def _user(request: Request, base: str, admin: str, name: str, restriction: dict[str, object]) -> str:
    created = request(base, "POST", "/Users/New", token=admin, body={"Name": name, "Password": USER_PASSWORD})
    if created.status not in (200, 204):
        raise RuntimeError(f"creating {name} returned HTTP {created.status}: {created.body[:300]}")
    user_id = created.json()["Id"]
    if restriction:
        policy = request(base, "GET", f"/Users/{user_id}", token=admin).json()["Policy"]
        policy.update(restriction)
        updated = request(base, "POST", f"/Users/{user_id}/Policy", token=admin, body=policy)
        if updated.status not in (200, 204):
            raise RuntimeError(f"restricting {name} returned HTTP {updated.status}: {updated.body[:300]}")
    session = request(base, "POST", "/Users/AuthenticateByName", body={"Username": name, "Pw": USER_PASSWORD})
    if session.status != 200:
        raise RuntimeError(f"signing in as {name} returned HTTP {session.status}")
    return session.json()["AccessToken"]


def _releases(calendar: dict[str, object]) -> set[tuple[str, str]]:
    return {(entry["kind"], entry["seriesTitle"] or entry["title"]) for entry in calendar.get("entries", [])}


def check_living(request: Request, base: str, admin: str, arr_base: str,
                 restart: Callable[[], object]) -> tuple[dict[str, object], dict[str, bool]]:
    """Jellyfin restarts once the services are saved: the Companion fills its calendar at startup and keeps it for a day."""
    checks: dict[str, bool] = {}
    service = lambda prefix: {"enabled": True, "baseUrl": f"{arr_base}/{prefix}", "apiKey": API_KEY}
    saved = request(base, "POST", "/MediaFlick/admin/config", token=admin, body={
        "sonarr": service("sonarr"),
        "radarr": service("radarr"),
        "seerr": {"enabled": False, "baseUrl": "", "apiKey": None},
        "autoImportSeerrUsers": False,
    })
    checks["arrConfigured"] = saved.status == 200
    restart()
    info = request(base, "GET", "/MediaFlick/info", token=admin).json()
    checks["adminSeesCapability"] = "living-library-v1" in info.get("capabilities", []) and info.get("livingLibraryRestricted") is False

    arrivals = request(base, "GET", "/MediaFlick/living/arrivals", token=admin)
    body = arrivals.json() if arrivals.status == 200 else {}
    items = body.get("items", [])
    by_id = {item.get("id"): item for item in items}
    movie = by_id.get(f"radarr:movie:{MOVIE_TMDB}", {})
    pending = by_id.get("radarr:movie:900001", {})
    episode = by_id.get(f"sonarr:ep:{SERIES_TVDB}:s1:e3", {})
    checks["arrivalsAnswer"] = arrivals.status == 200 and set(body) >= {"items", "refreshedAt", "sources"}
    checks["arrivalCamelCaseSchema"] = set(movie) >= {"id", "kind", "title", "seriesTitle", "seasonNumber", "episodeNumber",
                                                       "tmdbId", "tvdbId", "status", "progress", "etaSeconds", "quality",
                                                       "statusHint", "posterPath", "libraryItemId", "seriesLibraryItemId"}
    checks["movieArrival"] = movie.get("status") == "downloading" and abs(movie.get("progress", 0) - 0.74) < 1e-6 \
        and movie.get("etaSeconds") == 185 and movie.get("quality") == "Bluray-1080p"
    checks["importPendingWarningNeedsReview"] = pending.get("status") == "warning" and pending.get("statusHint") == "Import needs review"
    checks["episodeArrival"] = episode.get("kind") == "episode" and episode.get("seriesTitle") == "E2E Series"
    radarr = body.get("sources", {}).get("radarr", {})
    checks["radarrPagedAndTruncated"] = len([item for item in items if item.get("kind") == "movie"]) == 300 and radarr.get("truncated") is True
    checks["sonarrNotTruncated"] = body.get("sources", {}).get("sonarr", {}).get("truncated") is False

    series = request(base, "GET", f"/MediaFlick/living/series?tvdbId={SERIES_TVDB}", token=admin)
    series_body = series.json() if series.status == 200 else {}
    states = [entry.get("state") for season in series_body.get("seasons", []) for entry in season.get("episodes", [])]
    checks["seriesStates"] = series.status == 200 and series_body.get("tracked") is True and states == ["available", "missing", "downloading"]
    statuses = request(base, "GET", "/MediaFlick/living/series-statuses", token=admin)
    status_items = statuses.json().get("items", []) if statuses.status == 200 else []
    tracked = [item for item in status_items if item.get("tvdbId") == SERIES_TVDB]
    checks["seriesStatuses"] = [item.get("status") for item in tracked] == [series_body.get("seriesStatus")]
    checks["seriesNextAiring"] = [datetime.datetime.fromisoformat(item.get("nextAiringUtc") or "0001-01-01T00:00:00Z") for item in tracked] \
        == [datetime.datetime.fromisoformat(NEXT_AIRING)]
    next_seasons = [item.get("nextSeason") or {} for item in tracked]
    checks["seriesNextSeason"] = [(season.get("seasonNumber"), season.get("monitored"),
                                   datetime.datetime.fromisoformat(season.get("airDateUtc") or "0001-01-01T00:00:00Z")) for season in next_seasons] \
        == [(2, False, datetime.datetime.fromisoformat(NEXT_SEASON))]
    detail = request(base, "GET", f"/MediaFlick/living/movie?tmdbId={MOVIE_TMDB}", token=admin)
    detail_body = detail.json() if detail.status == 200 else {}
    checks["movieDetail"] = detail_body.get("tracked") is True and detail_body.get("inCinemas") == "2026-03-01" \
        and (detail_body.get("arrival") or {}).get("id") == f"radarr:movie:{MOVIE_TMDB}"
    invalid = [request(base, "GET", path, token=admin).status for path in (
        "/MediaFlick/living/series", "/MediaFlick/living/series?tvdbId=0", "/MediaFlick/living/movie", "/MediaFlick/living/movie?tmdbId=-1")]
    checks["invalidIdsAnswer400"] = invalid == [400, 400, 400, 400]
    texts = arrivals.body + series.body + statuses.body + detail.body
    leaked = [leak for leak in LEAKS if leak in texts]
    checks["noReleaseTextLeaks"] = not leaked

    open_token = _user(request, base, admin, UNRESTRICTED_USER, {})
    open_info = request(base, "GET", "/MediaFlick/info", token=open_token).json()
    checks["unrestrictedUserSeesCapability"] = "living-library-v1" in open_info.get("capabilities", []) \
        and open_info.get("livingLibraryRestricted") is False
    checks["unrestrictedUserReadsArrivals"] = request(base, "GET", "/MediaFlick/living/arrivals", token=open_token).status == 200
    open_calendar = request(base, "GET", CALENDAR, token=open_token)
    open_calendar_body = open_calendar.json() if open_calendar.status == 200 else {}
    checks["unrestrictedUserReadsCalendar"] = _releases(open_calendar_body) == {("episode", "E2E Series"), ("movie", f"E2E Movie {MOVIE_TMDB}")} \
        and set(open_calendar_body.get("sources", {})) == {"sonarr", "radarr"}

    restricted: dict[str, dict[str, object]] = {}
    for name, restriction in RESTRICTIONS.items():
        limited_token = _user(request, base, admin, f"e2e-living-{name}", restriction)
        policy = request(base, "GET", "/Users/Me", token=limited_token).json().get("Policy", {})
        limited_info = request(base, "GET", "/MediaFlick/info", token=limited_token).json()
        limited = {path: request(base, "GET", path, token=limited_token) for path in (
            "/MediaFlick/living/arrivals", "/MediaFlick/living/series-statuses",
            f"/MediaFlick/living/series?tvdbId={SERIES_TVDB}", f"/MediaFlick/living/movie?tmdbId={MOVIE_TMDB}")}
        calendar = request(base, "GET", CALENDAR, token=limited_token)
        calendar_body = calendar.json() if calendar.status == 200 else {}
        checks[f"{name}UserPolicyApplied"] = all(policy.get(key) == value for key, value in restriction.items())
        checks[f"{name}UserLacksCapability"] = "living-library-v1" not in limited_info.get("capabilities", []) \
            and "calendar" in limited_info.get("capabilities", []) and limited_info.get("livingLibraryRestricted") is True
        checks[f"{name}UserRefused403"] = all(response.status == 403 for response in limited.values())
        checks[f"{name}UserGetsEmptyCalendar"] = calendar.status == 200 and calendar_body.get("entries") == [] \
            and calendar_body.get("sources") == {}
        restricted[name] = {
            "policy": {key: policy.get(key) for key in restriction},
            "info": {key: limited_info.get(key) for key in ("capabilities", "livingLibraryRestricted")},
            "statuses": {path: response.status for path, response in limited.items()},
            "body": limited["/MediaFlick/living/arrivals"].body[:200],
            "calendar": {"status": calendar.status, "body": calendar.body[:300]},
        }
    checks["anonymousLivingRefused401"] = request(base, "GET", "/MediaFlick/living/arrivals").status == 401

    evidence = {
        "arrivalsStatus": arrivals.status,
        "arrivalCount": len(items),
        "sources": body.get("sources"),
        "movieArrival": movie,
        "importPendingWarning": pending,
        "episodeArrival": episode,
        "seriesStates": states,
        "movieDetail": detail_body,
        "invalidStatuses": invalid,
        "leaked": leaked,
        "unrestrictedInfo": {key: open_info.get(key) for key in ("capabilities", "livingLibraryRestricted")},
        "unrestrictedCalendar": {"status": open_calendar.status, "body": open_calendar.body[:2000]},
        "restricted": restricted,
        "arrRequests": len(_ArrHandler.requests),
    }
    return evidence, checks
