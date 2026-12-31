"""The five services a Companion talks to, played on loopback with fixed answers.

Seerr, Sonarr and Radarr are plain HTTP under /seerr, /sonarr and /radarr. MDBList
and TMDB have fixed addresses, so an HTTPS proxy with a throwaway certificate
answers for them and refuses every other host. scripts/e2e/record-companion.py and
scripts/e2e/companion-compatibility.py point real Companions at both.
"""

from __future__ import annotations

import base64
import datetime
import http.server
import json
import re
import socketserver
import ssl
import subprocess
import threading
import urllib.parse
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterator

import companion_living as living

API_KEY = living.API_KEY
PROVIDER_KEY = "0123456789abcdef0123456789abcdef"
PROVIDER_HOSTS = ("api.mdblist.com", "api.themoviedb.org", "image.tmdb.org")
SERVICES = ("sonarr", "radarr", "seerr", "mdblist", "tmdb")
KEYED_BY_URL = ("sonarr", "radarr", "seerr")
PIXEL = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
POSTER = "/poster-e2e.png"
MOVIE, OWNED_MOVIE, SERIES = 604, 603, 1396
SEERR_USER, REQUEST = 7, 41
PENDING, AVAILABLE = 2, 5


def day(offset: int) -> str:
    return (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=offset)).strftime("%Y-%m-%d")


def _title(kind: str, tmdb: int, name: str, date: str, media: dict | None = None) -> dict:
    named = {"title": name, "originalTitle": name, "releaseDate": date} if kind == "movie" \
        else {"name": name, "originalName": name, "firstAirDate": date}
    return {"id": tmdb, "mediaType": kind, "overview": f"About {name}.", "posterPath": POSTER, "backdropPath": POSTER,
            "voteAverage": 8.2, "voteCount": 4200, "adult": False, "genreIds": [28], **named,
            **({"mediaInfo": media} if media else {})}


def _media(kind: str, tmdb: int, status: int, tvdb: int | None = None) -> dict:
    return {"id": tmdb, "mediaType": kind, "tmdbId": tmdb, "tvdbId": tvdb, "status": status, "status4k": 1,
            "downloadStatus": [], "requests": []}


TITLES = [
    _title("movie", OWNED_MOVIE, "The Matrix", "1999-03-31", _media("movie", OWNED_MOVIE, AVAILABLE)),
    _title("movie", MOVIE, "The Matrix Reloaded", "2003-05-15"),
    _title("tv", SERIES, "Breaking Bad", "2008-01-20", _media("tv", SERIES, PENDING, living.SERIES_TVDB)),
]


def _page(results: list[dict]) -> dict:
    return {"page": 1, "totalPages": 1, "totalResults": len(results), "results": results}


def _detail(kind: str, tmdb: int) -> dict | None:
    title = next((title for title in TITLES if (title["mediaType"], title["id"]) == (kind, tmdb)), None)
    if title is None:
        return None
    detail = {
        **{name: value for name, value in title.items() if name != "genreIds"},
        "genres": [{"id": 28, "name": "Action"}], "status": "Released", "tagline": "Free your mind.",
        "homepage": "https://example.org/title", "originalLanguage": "en", "keywords": [{"id": 9715, "name": "hero"}],
        "productionCompanies": [{"id": 79, "name": "Village Roadshow Pictures"}],
        "productionCountries": [{"iso_3166_1": "US", "name": "United States of America"}],
        "spokenLanguages": [{"iso_639_1": "en", "englishName": "English", "name": "English"}],
        "externalIds": {"imdbId": "tt0133093", "tvdbId": living.SERIES_TVDB if kind == "tv" else None},
        "credits": {
            "cast": [{"id": 6384, "name": "Keanu Reeves", "character": "Neo", "order": 0, "profilePath": POSTER}],
            "crew": [{"id": 9340, "name": "Lana Wachowski", "job": "Director", "department": "Directing", "profilePath": None}],
        },
        "relatedVideos": [{"site": "YouTube", "type": "Trailer", "key": "abcdefghijk", "name": "Official trailer"}],
    }
    if kind == "movie":
        return {**detail, "imdbId": "tt0234215", "runtime": 138, "budget": 150000000, "revenue": 741800000,
                "releases": {"results": [{"iso_3166_1": "US", "release_dates": [
                    {"certification": "R", "type": 3, "release_date": "2003-05-15T00:00:00.000Z"}]}]}}
    season = {"episodeCount": 7, "airDate": "2008-01-20", "overview": "", "posterPath": POSTER}
    return {**detail, "status": "Ended", "type": "Scripted", "inProduction": False, "lastAirDate": "2013-09-29",
            "numberOfSeasons": 2, "numberOfEpisodes": 14, "episodeRunTime": [47], "createdBy": [{"id": 66633, "name": "Vince Gilligan"}],
            "networks": [{"id": 174, "name": "AMC"}],
            "contentRatings": {"results": [{"iso_3166_1": "US", "rating": "TV-MA"}]},
            "seasons": [{**season, "id": number, "seasonNumber": number, "name": f"Season {number}"} for number in (1, 2)]}


@dataclass
class Services:
    """What the played Seerr remembers, and what the Companion asked in vain.

    Jellyfin's own TMDB plugin asks too, for things nobody plays; those do not count.
    """

    jellyfin_users: list[str] = field(default_factory=list)
    requests: list[dict] = field(default_factory=list)
    unknown: list[str] = field(default_factory=list)

    def request_record(self, body: dict) -> dict:
        kind, tmdb = body["mediaType"], body["mediaId"]
        seasons = body.get("seasons")
        wanted = [1, 2] if seasons == "all" else seasons or []
        return {"id": REQUEST, "type": kind, "status": 1, "is4k": body.get("is4k", False),
                "createdAt": "2020-01-02T03:04:05.000Z", "updatedAt": "2020-01-02T03:04:05.000Z",
                "media": _media(kind, tmdb, PENDING, living.SERIES_TVDB if kind == "tv" else None),
                "requestedBy": {"id": SEERR_USER, "displayName": "E2E"},
                "seasons": [{"id": number, "seasonNumber": number, "status": 1} for number in wanted]}

    def seerr(self, method: str, path: str, query: dict[str, str], body: dict | None) -> object | None:
        if path == "status":
            return {"version": "2.7.3"}
        if path == "auth/me":
            return {"id": SEERR_USER, "displayName": "E2E", "username": "e2e", "avatar": "/avatar.png", "permissions": 2 | 32 | 8192}
        if path == f"user/{SEERR_USER}/quota":
            return {"movie": {"days": 7, "limit": 10, "used": 1, "remaining": 9, "restricted": False},
                    "tv": {"days": 7, "limit": 0, "used": 0, "restricted": False}}
        if path == "settings/public":
            return {"movie4kEnabled": False, "series4kEnabled": False, "partialRequestsEnabled": True}
        if path == "user":
            return {"pageInfo": {"page": 1, "pages": 1, "results": len(self.jellyfin_users)},
                    "results": [{"id": SEERR_USER, "jellyfinUserId": user} for user in self.jellyfin_users]}
        if path == "search":
            wanted = query["query"].lower()
            return _page([title for title in TITLES if wanted in (title.get("title") or title["name"]).lower()])
        if path == "search/company":
            return _page([{"id": 79, "name": "Village Roadshow Pictures", "logoPath": None, "originCountry": "US"}])
        if path.startswith("discover/genreslider/"):
            return [{"id": 28, "name": "Action", "backdrops": [POSTER]}]
        if path.startswith("discover/"):
            kinds = {"movies": ("movie",), "tv": ("tv",)}.get(path.split("/")[1], ("movie", "tv"))
            return _page([title for title in TITLES if title["mediaType"] in kinds])
        if re.fullmatch(r"person/\d+/combined_credits", path):
            return {"id": int(path.split("/")[1]), "cast": [{**title, "character": "Neo"} for title in TITLES], "crew": []}
        if path in ("service/radarr", "service/sonarr"):
            return [{"id": 0, "name": path.split("/")[1].title(), "is4k": False, "isDefault": True, "activeProfileId": 4,
                     "activeDirectory": "/media"}]
        if path in ("service/radarr/0", "service/sonarr/0"):
            return {"server": {"id": 0}, "profiles": [{"id": 4, "name": "HD-1080p"}, {"id": 5, "name": "Ultra-HD"}]}
        if path == "request" and method == "POST":
            record = self.request_record(body or {})
            self.requests = [record]
            return record
        if path == "request":
            return {"pageInfo": {"page": 1, "pages": 1, "results": len(self.requests), "pageSize": 20}, "results": self.requests}
        if path == f"request/{REQUEST}" and method == "DELETE":
            self.requests = []
            return {}
        if match := re.fullmatch(r"(movie|tv)/(\d+)", path):
            return _detail(match[1], int(match[2]))
        if match := re.fullmatch(r"(movie|tv)/(\d+)/(recommendations|similar)", path):
            return _page([title for title in TITLES if title["mediaType"] == match[1]])
        return None

    def arr(self, service: str, path: str, query: dict[str, str]) -> object | None:
        if path == "calendar" and service == "sonarr" and query.get("unmonitored") == "false":
            return [{"title": "Fourth", "seasonNumber": 1, "episodeNumber": 4, "airDate": day(3), "airDateUtc": f"{day(3)}T02:00:00Z",
                     "tvdbId": 349235, "monitored": True, "hasFile": False,
                     "series": {"title": "Breaking Bad", "tmdbId": SERIES, "tvdbId": living.SERIES_TVDB,
                                "images": [{"coverType": "poster", "remoteUrl": f"https://image.tmdb.org/t/p/original{POSTER}"}]}}]
        if path == "movie" and "tmdbId" not in query:
            return [{"title": "The Matrix Reloaded", "tmdbId": MOVIE, "monitored": True, "hasFile": False, "status": "released",
                     "digitalRelease": f"{day(5)}T00:00:00Z", "physicalRelease": f"{day(9)}T00:00:00Z", "images": []}]
        if path == "queue" and service == "radarr":
            page = living._radarr_queue(1)
            return {**page, "totalRecords": 2, "records": page["records"][:2]}
        return living._answer(f"/{service}/api/v3/{path}", {name: [value] for name, value in query.items()})

    def tmdb(self, path: str, query: dict[str, str]) -> object | None:
        row = {"id": OWNED_MOVIE, "title": "The Matrix", "original_title": "The Matrix", "release_date": "1999-03-31",
               "overview": "About The Matrix.", "poster_path": POSTER, "backdrop_path": POSTER, "adult": False}
        reloaded = {**row, "id": MOVIE, "title": "The Matrix Reloaded", "release_date": "2003-05-15"}
        series = {"id": SERIES, "name": "Breaking Bad", "original_name": "Breaking Bad", "first_air_date": "2008-01-20",
                  "overview": "About Breaking Bad.", "poster_path": POSTER, "backdrop_path": POSTER, "adult": False}
        if path == "configuration":
            return {"images": {"secure_base_url": "https://image.tmdb.org/t/p/"}, "success": True}
        if path.startswith(("discover/", "trending/")):
            rows = [series] if path.split("/")[1] == "tv" else [row, reloaded]
            return {"page": 1, "total_pages": 1, "total_results": len(rows), "results": rows}
        if re.fullmatch(r"movie/\d+", path):
            return {**row, "id": int(path.split("/")[1]), "belongs_to_collection": {"id": 2344, "name": "The Matrix Collection"}}
        if path == "collection/2344":
            return {"id": 2344, "name": "The Matrix Collection", "poster_path": POSTER, "backdrop_path": POSTER, "parts": [row, reloaded]}
        if path.startswith("find/"):
            return {"movie_results": [row], "tv_results": [series]}
        return None

    def mdblist(self, method: str, path: str, query: dict[str, str], body: dict | None) -> object | None:
        listed = {"id": 12345, "name": "E2E list", "user_name": "e2e", "username": "e2e", "private": False, "mediatype": "movie"}
        if path == "user":
            return {"api_requests": 1000, "api_requests_count": 1, "rate_limit_reset": 2000}
        if path == "lists/search":
            return [listed]
        if path == "lists/12345/items":
            return [{"id": OWNED_MOVIE, "title": "The Matrix", "release_year": 1999, "mediatype": "movie", "adult": 0, "rank": 1}]
        if path == "lists/12345":
            return listed
        if method == "POST" and body and re.fullmatch(r"(tmdb|imdb)/(movie|show)/?", path):
            provider = path.split("/")[0]
            return [{"id": name, "ids": {provider: name}, provider: name, "title": "Rated", "score": 85, "score_average": 80,
                     "updated_at": "2020-01-02T03:04:05Z",
                     "ratings": [{"source": "imdb", "value": 8.7, "score": 87, "votes": 2000000},
                                 {"source": "tomatoes", "value": 83, "score": 83, "votes": 200}]} for name in body["ids"]]
        return None

    def answer(self, method: str, url: str, body: dict | None, key: str | None, agent: str) -> tuple[int, object]:
        parts = urllib.parse.urlsplit(url)
        query = dict(urllib.parse.parse_qsl(parts.query))
        host = parts.netloc
        path = parts.path.lstrip("/")
        if host == "image.tmdb.org":
            return 200, PIXEL
        if host == "api.themoviedb.org":
            found = self.tmdb(path.removeprefix("3/"), query)
        elif host == "api.mdblist.com":
            found = self.mdblist(method, path, query, body)
        else:
            if key != API_KEY:
                return 401, {"error": "bad key"}
            service, _, rest = path.partition("/")
            rest = re.sub(r"^api/v[13]/", "", rest)
            found = self.seerr(method, rest, query, body) if service == "seerr" else self.arr(service, rest, query)
        if found is None:
            if host not in PROVIDER_HOSTS or agent.startswith("MediaFlick"):
                self.unknown.append(f"{method} {host}/{path}")
            return 404, {"error": "unknown"}
        return 200, found


def _handler(services: Services, host: str | None) -> type[http.server.BaseHTTPRequestHandler]:
    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def sent(self) -> bytes:
            if self.headers.get("Transfer-Encoding", "").lower() != "chunked":
                return self.rfile.read(int(self.headers.get("Content-Length") or 0))
            data = b""
            while size := int(self.rfile.readline(), 16):
                data += self.rfile.read(size)
                self.rfile.readline()
            self.rfile.readline()
            return data

        def reply(self) -> None:
            sent = self.sent()
            body = json.loads(sent) if sent else None
            url = f"https://{self.headers['Host']}{self.path}" if host is None else f"http://{host}{self.path}"
            status, answer = services.answer(self.command, url, body, self.headers.get("X-Api-Key"), self.headers.get("User-Agent", ""))
            data = answer if isinstance(answer, bytes) else json.dumps(answer).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "image/png" if isinstance(answer, bytes) else "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        do_GET = do_POST = do_DELETE = reply

        def log_message(self, format: str, *args: object) -> None:
            return

    return Handler


def _certificate(directory: Path) -> tuple[Path, Path]:
    key, certificate = directory / "key.pem", directory / "certificate.pem"
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=MediaFlick E2E",
         "-addext", "subjectAltName=" + ",".join(f"DNS:{host}" for host in PROVIDER_HOSTS),
         "-keyout", str(key), "-out", str(certificate)],
        check=True, capture_output=True,
    )
    return key, certificate


def _serve(handler: type[socketserver.BaseRequestHandler]) -> tuple[str, http.server.ThreadingHTTPServer]:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_address[1]}", server


@contextmanager
def played(directory: Path) -> Iterator[tuple[Services, str, dict[str, str]]]:
    """Yield the services, the address of the three with one, and what Jellyfin needs in its environment."""
    services = Services()
    key, certificate = _certificate(directory)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certificate, key)
    provider = _handler(services, None)

    class Proxy(http.server.BaseHTTPRequestHandler):
        def do_CONNECT(self) -> None:
            if self.path.removesuffix(":443") not in PROVIDER_HOSTS:
                self.send_error(502)
                return
            self.send_response(200)
            self.end_headers()
            with context.wrap_socket(self.connection, server_side=True) as tunnel:
                provider(tunnel, self.client_address, self.server)
            self.close_connection = True

        def log_message(self, format: str, *args: object) -> None:
            return

    proxy, proxy_server = _serve(Proxy)
    url, server = _serve(_handler(services, "services"))
    try:
        yield services, url, {"HTTPS_PROXY": proxy, "HTTP_PROXY": proxy, "NO_PROXY": "127.0.0.1", "SSL_CERT_FILE": str(certificate)}
    finally:
        proxy_server.shutdown()
        server.shutdown()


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
