# MediaFlick Companion

The server-side companion for MediaFlick Desktop. It exposes typed,
Jellyfin-authenticated endpoints under `/MediaFlick`, keeps provider
credentials on the server, and runs Seerr calls as the mapped Jellyfin user.
There is no arbitrary proxy endpoint.

The plugin targets Jellyfin 12.0.0 (`net10.0`) and builds with the .NET 10 SDK
pinned in the repository's `global.json`. Build it with `just plugin`, test it
with `just plugin-test`, and deploy the release publish output to the configured
development server with `just plugin-deploy`.

## Jellyfin compatibility

Jellyfin reads a plugin's `targetAbi` as the minimum server version. The
Companion compiles against the oldest Jellyfin it supports, so one build loads
on that release and every later release with the same major version. A build
compiled against newer packages could call APIs that older servers lack and
would fail at runtime there.

- The `Jellyfin.Controller` version in the plugin project is the floor.
  `package.py` derives `targetAbi` from it, so the two cannot drift.
  Desktop's `MINIMUM_SERVER` in `src/companion/mod.rs`, which tells users on an
  older server that the Companion needs a newer Jellyfin, has a Rust test that
  reads the same reference.
- Renovate proposes only new major Jellyfin packages. Raise the floor by hand,
  in one change to every Jellyfin package reference, and only when the plugin
  needs a newer API.
- Before raising the floor, keep earlier catalog entries in the repository
  manifest. Jellyfin then offers older servers the newest build they can load.
- `just plugin-e2e` downloads the official portable server for the floor and
  for the newest minor release. On each clean server it reads the committed
  repository manifest, installs the packaged plugin from a loopback
  repository through Jellyfin's catalog, restarts, and calls
  `/MediaFlick/info`. Pass versions such as `12.0 12.2` to choose them. The
  report and server logs go to `build/e2e/companion-jellyfin/`.

## Install

Administrators install the Companion from its Jellyfin plugin repository:

```text
https://flick.media/companion/manifest.json
```

In Jellyfin 12.0.0 or newer, open **Dashboard → Plugins → Repositories**, add
this URL with the name **MediaFlick Companion**, install **MediaFlick
Companion** from the catalog, and restart Jellyfin. Desktop's **Settings →
MediaFlick Companion** then reports the plugin. Configure provider services in
Jellyfin's plugin dashboard. The same steps are on
[flick.media/companion](https://flick.media/companion/), which Desktop links to
when a server has no Companion.

The manifest is `website/public/companion/manifest.json`. Its entries point
only at published GitHub Release assets: Jellyfin downloads without signing
in, so a draft's asset would answer 404. Until the first Companion release is
published, the manifest is an empty list, which Jellyfin reads without error
(a missing manifest logs an error on every catalog refresh).

## Release

Companion versions are independent of Desktop versions and must be three or
four numbers; Jellyfin accepts no suffix such as `-test.1`. Compatibility uses
the advertised API version and capabilities, plus the package's Jellyfin ABI.
`plugin/build.yaml` names the next release; `just plugin-test` checks that its
`version` matches `Directory.Build.props` and its `targetAbi` matches the
`Jellyfin.Controller` floor. The version is raised with the first feature that
the released Companions do not have, and the workflow refuses any other one.

What the Companion advertises comes from `companion/features.json`, the list it
shares with Desktop. Add a feature there, run `just companion-features`, and mark
its routes with `[Provides]`. The rules are in
[ADR 0031](../docs/adr/0031-one-companion-feature-list.md).

1. Run **Companion Release** in GitHub Actions on `main` with step `draft` and
   the version. It tests, stamps and verifies the DLL version, packages the
   plugin with `package.py build`, and creates a draft release
   `companion-v<version>` excluded from Latest.
2. Test the draft: download its ZIP and extract it into a test server's
   `plugins/MediaFlick Companion_<version>` directory, or run
   `just plugin-e2e` on the same commit.
3. Publish the draft with **Set as the latest release** unchecked. The
   desktop updater and the website's download buttons read GitHub's Latest
   release, so a Companion release there would stop Desktop updates. The
   **Latest Release Guard** workflow runs on every published or edited release
   and puts Latest back on the newest desktop release, failing red when it had
   to.
4. Publishing runs the workflow's `repository` step. `package.py add`
   downloads the published ZIP anonymously, takes the entry's checksum from
   those bytes, keeps earlier versions and refuses to replace a listed one.
   `scripts/e2e/record-companion.py` then records what the package advertises in
   `companion/released/` and what it answers in `companion/answers/`. The step
   pushes them with the entry to `companion-repository/v<version>` and the run summary
   links a pull request to open. If the release event did not run it, run
   **Companion Release** with step `repository` and the version.
5. Merge that pull request. Cloudflare deploys the website, and servers with
   the repository offer the update.

## Sonarr, Radarr and Seerr connections

The address and API key of each service are encrypted together, with the same
Data Protection key ring as the MDBList and TMDB keys, and stored as one
`ProtectedConnection` value per service in Jellyfin's plugin configuration. The
settings page shows the address again but never the key. Jellyfin's own plugin
configuration API returns only the encrypted value, and because the key is
encrypted together with its address, it cannot be combined with another one. An
address or key sent to that API in plain text is encrypted before it is saved,
and nothing is saved when that fails.

- **Changing the address.** Leaving the key blank keeps it only while the
  protocol, host and port in the settings stay the same. **Test connection** and
  **Save settings** both ask for the key again when one of them changes, and
  send nothing until it is typed. Clearing the address forgets the key.
- **Updating from Companion 0.2.3 or older.** Those versions stored both in
  plain text. They are encrypted when Jellyfin starts, and the new file replaces
  the old one only once it is completely written. If that fails, the plain
  values stay and keep working, the Jellyfin log has a warning, and the next
  start tries again. Backups made before the update still contain the plain keys.
- **Going back to Companion 0.2.3 or older.** It cannot read the encrypted
  values, so the three services are not configured until an administrator enters
  the addresses and keys again, which that version stores in plain text. Any
  settings or key saved in the older version also removes the encrypted values.
  Without such a save they work again after updating.
- **Lost key ring.** When the plugin data directory is lost or replaced, the
  saved values cannot be decrypted, and neither can the MDBList and TMDB keys.
  The service then counts as not configured, the settings page says so, and the
  plugin keeps running. Enter the address and key again, or restore the
  directory: while the service is enabled, the encrypted values stay in the
  configuration until they are replaced. Saving it turned off with a blank
  address and key removes them.

## MDBList and TMDB administrator setup

Open **Dashboard → Plugins → MediaFlick Companion**. MDBList and TMDB keys are
optional and have independent **Save / replace**, **Validate**, and **Remove**
actions. Inputs are password fields and saved values are never filled back into
the page or returned by an API. Purpose-bound ASP.NET Data Protection ciphertext
is stored in Jellyfin's plugin configuration; its persistent key ring lives in
the plugin data directory with owner-only modes where the host filesystem
supports them.

MDBList is validated through the inexpensive fixed-origin `/user` endpoint.
The page distinguishes valid, rejected, unreachable, and rate-limited states
and shows only non-secret quota/retry facts. TMDB credentials accept supported
v3 and v4 shapes and are verified with a bounded provider request before the
collection capability becomes available.

Desktop reads MDBList ratings only through the Companion's authenticated
contract. The administrator key stays on the Jellyfin server and is never
returned to Desktop. MDBList OAuth is intentionally not used because the
official API documents the same account-tier rate limits for API keys and
OAuth.

## Ratings v1 contract

Authenticated clients probe `GET /MediaFlick/info` (Companion API version 1).
When the saved MDBList key is valid, the response advertises `ratings-v1` and a
non-secret `ratings` capability object containing:

- ratings boundary version/range (`1`), server ownership metadata, and
  server-key validity;
- the supported source catalog, including Letterboxd and separate Rotten
  Tomatoes critic/audience entries;
- quota, retry, validation timestamp, and TMDB validation status—never an API
  key, bearer token, or reusable credential.

Desktop v1 then posts its exact versioned payload to
`POST /MediaFlick/ratings/v1/batch`:

```json
{
  "boundaryVersion": 1,
  "items": [
    {
      "itemId": "jellyfin-item-id",
      "kind": "Movie",
      "mediaType": "movie",
      "provider": "tmdb",
      "providerId": "603"
    }
  ]
}
```

The endpoint requires normal Jellyfin authentication, accepts at most 500
strict TMDB/IMDb identities, and uses only MDBList's fixed host and allowlisted
media-info batch paths. Upstream groups contain at most 100 IDs and are
serialized through one shared refresh gate.

Results are keyed back to each requested `itemId`, with normalized source
identifiers, source update/fetch timestamps, `server_mdblist` origin, and stale
metadata. Missing ratings are omitted without failing the batch. Ratings from
sources outside the fixed catalog are dropped, so no upstream source text is
returned.

## Shared quota and cache behavior

The administrator's MDBList quota is shared by every Jellyfin user (the
published free tier is 1,000 requests/day), so the plugin maintains one
server-wide, stable-ID cache—not a cache per client or card. Entries are fresh
for seven days (negative results for one day), remain
stale-servable for 30 days, and are persisted atomically in the plugin data
directory. Changes are batched into one write about two seconds later and
written on shutdown; expired entries are dropped and the file holds at most
100,000 titles. Stale entries return immediately while one deduplicated background
refresh runs. Concurrent cache misses re-check behind the shared gate, and
MDBList receives media-info batches rather than one request per item or source.

`X-RateLimit-*` and `Retry-After` are persisted with exponential transient
backoff, so restarts do not create a retry storm. HTTP calls have connect,
per-request, body-size, and foreground-refresh bounds and honor cancellation.
Provider failures affect only the optional rating overlay; Jellyfin browsing and
MediaFlick's progressive catalog readiness never wait on this service.

Older clients ignore the new capability data. Unsupported ratings boundary
versions receive `409` with the supported range, while a plugin without a valid
server key simply omits `ratings-v1` from the established capability list.

## Seerr request activity

Seerr reports one `processing` state for everything between an approved
request and an imported file. For every Seerr result, title detail, season,
and request in that state, the Companion adds an `activity` (`activity4k`, or
`mediaActivity` on requests) that explains it:

- `downloading` when Seerr's own download queue lists the title (or, for a
  season, one of its episodes);
- otherwise, from the configured Radarr: `searching` when the movie is
  available, `in-cinemas` or `unreleased` while Radarr waits for a digital or
  physical release;
- or from the configured Sonarr, matched by TVDB id: `unreleased` when no
  monitored episode has aired, `searching` when aired episodes are missing,
  and `awaiting-episodes` when every aired episode is present and more are
  scheduled.

Each lookup is one fixed by-id request (`/api/v3/movie?tmdbId=` or
`/api/v3/series?tvdbId=`), cached for five minutes in bounded memory, and
bounded to a three-second budget per Seerr call. A failing service is skipped
for a minute. The activity is null whenever those facts are unavailable, and a
lookup failure never fails the Seerr response. The regular-quality Radarr and
Sonarr file counts are not applied to 4K states.

Radarr and Sonarr are optional here. Without them, requests work unchanged
(Seerr hands them to its own download services), `downloading` still comes
from Seerr's queue, and every other in-progress title has a null activity,
which Desktop shows as "Processing" with a description saying the request is
approved and on its way.

## Release calendar

`GET /MediaFlick/calendar?start=&end=` returns the releases Sonarr and Radarr
monitor, cached for a day. The first read after an administrator turns either
service on or off, or changes its address or API key, asks both again; other
settings leave the cache alone. A service that fails keeps its last releases,
marked `stale`, and is asked again after 15 minutes. One that is turned off
keeps none, since nothing would ever refresh them.

Releases are server-wide and can name titles an account may not see, so only the
accounts that may use the [living library](#living-library-v1) get them. Any
other account gets the same answer with empty `entries` and `sources`, and a
request without a Jellyfin user gets `401`. `/MediaFlick/info` still lists
`calendar` for everyone, as released Companions do;
`livingLibraryRestricted: true` tells Desktop that the account is limited, and
Desktop then shows Jellyfin's own upcoming episodes instead.

## Living library v1

`living-library-v1` is advertised when Sonarr or Radarr is configured and the
caller is an unrestricted Jellyfin account. The decision and its rejected
alternatives are [ADR 0020](../docs/adr/0020-living-library-redacted-queue-projection.md).

- **Access.** Administrators, and enabled accounts with every folder, no
  parental rating limit (`MaxParentalRatingScore`, `MaxParentalRatingSubScore`,
  `Policy.MaxParentalRating`) and no `BlockedTags`, `AllowedTags` or
  `BlockUnratedItems`. Other accounts do not get the capability;
  `/MediaFlick/info` then sets `livingLibraryRestricted: true` (when Sonarr or
  Radarr is configured) and `/MediaFlick/living/*` answers `403`. A request
  without a Jellyfin user answers `401`; an unknown user is refused.
- `GET /MediaFlick/living/arrivals` returns `items`, `refreshedAt` and a
  `sources` status per service (`radarr`, `sonarr`). Each queue is read up to
  three pages of 100 records (known media only), behind one ten-second cache
  and a single refresh gate, each request bounded to five seconds. A failing
  queue is skipped for a minute and serves its last arrivals, for up to ten
  minutes, with `available: false` and `stale: true`; it never hides the
  other service's arrivals. `truncated` is true when the queue holds more
  records than were read.
- Each arrival has a stable `id`: `radarr:movie:{tmdbId}` or
  `sonarr:ep:{seriesTvdbId}:s{season}:e{episode}` (`radarr:q:{queueId}` or
  `sonarr:q:{queueId}` when the media ids are unknown); duplicate queue
  records collapse to one. `kind` is `movie` or `episode`, `tmdbId` and
  `tvdbId` are the movie's or the series' ids. `progress` is
  `(size - sizeleft) / size` clamped to 0..1 and `etaSeconds` comes from the
  queue's `timeleft`. Finished (`imported`) and ignored records are dropped.
- **Closed values.** `status` is one of `downloading`, `importing`,
  `stalled`, `queued`, `warning`; `statusHint` one of `Waiting for import`,
  `Import needs review` (an import that is blocked, or pending with a
  `warning` or `error` tracked status), `Download stalled`, `Download failed`;
  an episode `state` one of `available`, `downloading`, `importing`,
  `stalled`, `queued`, `upcoming`, `missing`, `unmonitored`. Adding a value
  needs a new capability.
- Arrivals carry only the tracked movie, series and episode titles, the
  quality name and a TMDB poster path. The release title, indexer, download
  client, output path, download id and status messages never leave the
  plugin.
- `GET /MediaFlick/living/series?tvdbId=&tmdbId=` needs one positive id
  (else `400`). It finds the series in Sonarr by TVDB id, or by TMDB id in
  Sonarr's series list (cached for a minute, with its own 15-second bound),
  reads its episodes (cached for a minute) and joins the active queue.
  Regular seasons come back with counts and episodes whose `state` is
  `available` when Sonarr has the file (an upgrade keeps its `arrival`),
  otherwise the arrival's status (`warning` reads `stalled`), `unmonitored`,
  `upcoming` before its air date or without one, or `missing`. An unknown
  series answers `tracked: false`.
- `GET /MediaFlick/living/series-statuses`, advertised as
  `living-series-statuses-v1` under the same access rule, returns `items` with
  the `tvdbId`, `tmdbId`, `status`, `nextAiringUtc` and `nextSeason` of every series in that
  cached Sonarr list, so Desktop's cards and series pages agree. The next airing
  is the earliest future episode outside the specials, monitored or not, that
  Sonarr's calendar lists for the next 365 days (cached for a minute).
  `nextSeason` is the first season after the newest one with files, only for a
  continuing series: its `seasonNumber`, the `airDateUtc` of its first episode
  (in the past once it is out, `null` without a date) and `monitored`, which
  also needs the series itself to be monitored. Without Sonarr `items` is empty.
- `GET /MediaFlick/living/movie?tmdbId=` needs a positive TMDB id (else
  `400`) and returns Radarr's `monitored`, `hasFile`, `releaseStatus`, the
  cinema, digital and physical release dates (cached for a minute) and the
  active arrival.
- Detail lookups never put a queue into its one-minute backoff. The caches
  hold parsed records, never raw upstream JSON.

Desktop joins arrivals to its own catalog (`libraryItemId`,
`seriesLibraryItemId`); the plugin never sets them. Without the capability
Desktop makes none of these calls.

## Future seasons

`seerr-future-seasons-v1` is advertised when both Seerr and Sonarr are
configured. `POST /MediaFlick/seerr/request` then takes an optional
`futureSeasons` for a regular-quality series. Once Seerr has approved the
request and Sonarr has finished adding the series, the plugin sets it in Sonarr:

- `true` monitors new seasons, and the seasons Sonarr already lists after the
  newest one Seerr has episodes for.
- `false` stops monitoring new seasons.

This is the plugin's only write to Sonarr. It runs in the background for up to
two minutes and logs a warning if the series never shows up. Without the field,
for 4K, or when an administrator still has to approve, Sonarr is left alone.

## Seerr studio and network discovery

`seerr-discovery-v5` adds Discover filters by studio (movie catalog) and by
network (TV catalog):

- `GET /MediaFlick/seerr/discover/movies?studio=<TMDB company id>` and
  `GET /MediaFlick/seerr/discover/tv?network=<TMDB network id>`. Ids must be
  positive, and each parameter is rejected with `400` on any other catalog.
  Both combine with the genre, decade, sort and score filters.
- `GET /MediaFlick/seerr/companies?query=&page=` searches TMDB companies
  through Seerr as the mapped user. The trimmed query must be 1 to 100
  characters and the page 1 to 500; answers carry only company ids and names.
- `GET /MediaFlick/seerr/networks` returns the curated network list in
  `Services/SeerrNetworks.cs`. Neither Seerr nor TMDB can search networks, so
  the plugin owns this list and updates it with new releases. Each id was
  checked against `themoviedb.org/network/{id}`.
- Title details add `studioRefs` and `networkRefs` (id and name) beside the
  name-only `studios` and `networks`, which older Desktops keep reading.

## Seerr recommendations and themes

`seerr-discovery-v6` adds what Desktop's For you page, More like this row and
theme filter need:

- `GET /MediaFlick/seerr/media/{movie|tv}/{tmdbId}/related` returns Seerr's
  recommendations for a title, filled up with its similar titles when there are
  fewer than ten, without duplicates or the title itself.
- `GET /MediaFlick/seerr/discover/{movies|tv}?keyword=<TMDB keyword id>` filters
  either catalog by a theme and combines with the other filters. Any other
  catalog answers `400`.
- Title details add `keywords` (id and name), and results add `originalTitle`,
  so Desktop can recognize a title whose name Seerr translated.

The Companion has no part in Ask Claude: that key is each user's own and stays
in Desktop ([ADR 0028](../docs/adr/0028-personal-claude-key-on-the-desktop.md)).

## Collection experience v1

Authenticated Desktop clients use `collection-experience-v1` for normalized
TMDB Discover and exact-collection results, public MDBList search and list
results, franchise resolution, IMDb/TVDB-to-TMDB mapping, and provider artwork.
The plugin filters adult results, owns request bounds and caching, accepts only
public MDBList selectors, and reduces private, forbidden, or missing lists to
`List not available`. Desktop never receives provider credentials or calls a
provider host directly.

This contract replaces the former derived, curated, and native-mirroring
collection APIs. The hard cut does not import legacy collection definitions and
does not create, change, or delete Jellyfin BoxSets.
