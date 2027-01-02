# 0020. The living library is a redacted, cached projection of the Radarr and Sonarr queues

Status: Accepted (2026-11-29). Decided in PR #460.

## Context

Desktop wants to show what Radarr and Sonarr are downloading, which episodes Sonarr knows but Jellyfin lacks, and when a download lands. The raw `*arr` queue carries release titles, indexer and download-client names, output paths, download hashes and free-text status messages: tracker and filesystem details that ADR [0004](0004-companion-trust-boundary.md) keeps on the server. The Companion holds the only Radarr and Sonarr credentials, Desktop polls, and every user of the Jellyfin server would see the same server-wide queue, including titles their own library access hides.

## Decision

- **A redacted projection, not a relay.** The Companion reads Radarr's and Sonarr's `api/v3/queue` (up to three pages of 100 records each, known media only), `api/v3/series`, `api/v3/episode` and `api/v3/movie`, and answers only typed records: tracked movie, series and episode titles, TMDB/TVDB ids, the quality name, clamped progress, the ETA, and a TMDB poster path. Release names, indexers, download clients, paths, download ids and status messages never leave the plugin. A queue that is longer than what was read is reported as `truncated`.
- **Closed enums.** An arrival's `status` is one of `downloading`, `importing`, `stalled`, `queued` or `warning`, its `statusHint` one of `Waiting for import`, `Import needs review`, `Download stalled` or `Download failed`, and an episode's `state` one of `available`, `downloading`, `importing`, `stalled`, `queued`, `upcoming`, `missing` or `unmonitored`. Desktop decodes them as closed Rust enums and rejects any other value, so adding a value needs a new capability (`living-library-v2`).
- **Cached polling.** Arrivals are cached for ten seconds behind one refresh gate with a five-second bound per request; a failing queue is skipped for a minute and serves its last arrivals for up to ten minutes, marked `stale`. Detail lookups are cached for a minute and never take a queue offline. Desktop polls every 12 s while something moves and every 45 s otherwise, and learns of a landing from its own catalog (`library-changed`) plus `GET /api/living/landed`.
- **Unrestricted Jellyfin users only.** `living-library-v1` is advertised, and `/MediaFlick/living/*` answers, only for administrators and for enabled accounts with every folder, no parental rating limit and no tag or unrated-item restriction. Anyone else gets `403` and `livingLibraryRestricted: true` in `/MediaFlick/info`, which Desktop reads so Companion settings does not ask for a newer plugin. A missing or unknown user fails closed.
- **The release calendar follows the same rule (2026-12-30).** `GET /MediaFlick/calendar` used to answer every signed-in account with every title Sonarr and Radarr monitor. A limited account now gets `200` with no entries and no sources. `calendar` keeps its id, its entry in `companion/features.json` and its place in `/MediaFlick/info` for limited accounts ([0031](0031-one-companion-feature-list.md)): the answer keeps its shape and only leaves out what the account may not see, so released Desktops show an empty month instead of an error. For an account with `livingLibraryRestricted: true`, Desktop does not ask the Companion at all and shows Jellyfin's own upcoming episodes, which Jellyfin filters for the account. Every supported Companion sends that flag, so this also covers one without the check.

## Rejected alternatives

- Relaying the raw `*arr` queue to Desktop and filtering there: the release, tracker and path text would cross the trust boundary of ADR 0004 and reach every client.
- Radarr/Sonarr webhooks or a push channel from the Companion: they need per-instance webhook setup by the administrator and a server-to-client channel the plugin does not have; a ten-second shared cache keeps polling cheap for the `*arr` services.
- Filtering the queue per user by library access: the queue is server-wide and names titles before Jellyfin knows them, so per-item access cannot be decided; restricted accounts get nothing instead.
- A `calendar-v2` for the access rule, or `403` for limited accounts: the Companion would have to keep serving the open `calendar` to released Desktops, or show them an error page.
- Open enums with an "other" fallback: a new state would render as nothing meaningful; versioning the capability keeps old Desktops correct.

## Consequences

- A restricted account sees no living-library surface, even for titles it may play.
- The queue view is at most ten seconds old, and detail facts (`hasFile`, release dates) up to a minute old; a landing shows as soon as Desktop's catalog has the item.
- Queues longer than 300 records per service are truncated, and the popover says so.
