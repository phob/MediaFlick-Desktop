# 0024. App-scheme API requests run asynchronously on a three-lane Rust worker pool

Status: Accepted (2026-12-11). Decided in PR #535 (`perf/cef-network-pool`). Supersedes the threading and cancellation bullet of [0007](0007-cef-custom-scheme-and-bridge-boundary.md).

## Context

Under [0007](0007-cef-custom-scheme-and-bridge-boundary.md), `AppResourceHandler::open()` ran `api::handle()` synchronously (`*handle_request = 1; return 1;`) on CEF's background thread pool. Empirically on CEF 158, that pool caps at 16 concurrent workers. Because blocking `ureq` network calls (uncached artwork, remote Jellyfin metadata, Companion/Seerr/Letterboxd requests) shared those 16 workers with fast local requests (SQLite queries, `/api/status`, player controls, settings, and cached artwork), any burst of 16 or more slow upstream requests saturated CEF's pool and stalled local API requests behind full upstream round-trips (470–970 ms on 500 ms upstream latency).

At the same time, [0007](0007-cef-custom-scheme-and-bridge-boundary.md)'s custom-scheme origin, CSP, and window-reveal guarantees remain mandatory, including showing the startup error screen when native services fail to open, and `ResourceHandler::cancel()` can still race with `open()` or worker completion from CEF's IO thread.

## Decision

- **Async `open()` with a single-owner callback slot.** Static embedded assets (`try_static_asset`) still resolve inline in `AppResourceHandler::open()` (`*handle_request = 1; return 1;`) with zero copy (`ResponseBody::Static`). All `/api/*` requests use CEF's async `ResourceHandler::open()` path (`*handle_request = 0; return 1;`), storing a cloned `cef::Callback` in a per-request `Arc<Mutex<Option<Callback>>>` shared with the worker job. If the request was already cancelled before submission, `open()` sets `*handle_request = 1` and returns `0` to cancel immediately per CEF's contract.
- **Cancellation and shutdown coordination.** `ResourceHandler::cancel()`, worker completion, and `api_pool::shutdown()` (invoked from `mark_cef_shutting_down()`) all consume the callback slot via `.take()` outside I/O so each `Callback` is resolved at most once via either `callback.cont()` or `callback.cancel()`. Workers also check the shared `AtomicBool` cancellation flag and global shutdown flag before and after `api::handle()`, so requests abandoned while queued never invoke `ureq` or SQLite.
- **Three isolated worker lanes.** `src/shell/cef/api_pool.rs` classifies `/api/*` paths into three dedicated Rust worker pools:
  1. `FastLocal` (8 workers): local SQLite and app routes (`/api/status`, `/api/startup`, `/api/home`, `/api/billboard`, `/api/items` without `personId`, `/api/items/*`, `/api/libraries`, `/api/libraries/{id}/{items,letters,options,latest}`, `/api/settings*`, `/api/shell/*`, `/api/player/*`, `/api/recovery*`, `/api/i18n/*`, `/api/sync*`, `/api/collections/artwork/*`), plus `/api/image/*`, `/api/seerr/image/*`, and `/api/collections/provider-artwork` requests whose artwork is already cached in RAM or on disk.
  2. `InteractiveUpstream` (16 workers): interactive remote Jellyfin, Companion, Seerr, and Letterboxd endpoints (including `/api/items?personId=...`, `/api/item/*`, `/api/technical/batch`, `/api/ratings/batch`, `/api/auth/*`, `/api/play*`, `/api/collections/*`).
  3. `BulkArtwork` (16 workers): uncached `/api/image/*`, `/api/seerr/image/*`, `/api/collections/provider-artwork`, and `/api/trickplay/*` fetches.
- **Preserved thread and session boundaries.** `api::handle()` still executes strictly off CEF's UI and IO threads. UI-thread-only work still crosses through `ShellBridge` / `post_task(ThreadId::UI)`, and account-switch isolation remains enforced by `SessionScope` / `Scoped<T>` / `Live` ([0009](0009-type-enforced-account-scoping-and-session-lifecycle.md)).

## Rejected alternatives

- **Keeping synchronous `open()` and relying on CEF's internal pool:** cannot isolate local SQLite/player calls from upstream HTTP bursts because CEF shares one 16-worker pool across all custom-scheme requests.
- **Switching `mediaflick-desktop://` to a localhost HTTP/2 server:** rejected in [0007](0007-cef-custom-scheme-and-bridge-boundary.md) because it opens a local port, complicates auth/CSRF, and weakens origin isolation.
- **Moving the backend onto a `tokio` + async HTTP runtime:** introduces a major runtime and dependency migration across SQLite, `ureq`, and mpv IPC when a small fixed-lane thread pool eliminates starvation directly.

## Consequences

- Local navigation, status probes, player controls, and cached artwork remain responsive during heavy upstream or artwork bursts without blocking CEF's internal thread pool.
- Startup error-screen visibility is preserved when native services fail to open: static assets resolve inline without touching the pool, and `/api/status` and `/api/recovery` run on `FastLocal` and return `ApiResponse::startup_failed` / recovery state even while `Services` is down.
- Because `FastLocal` has 8 dedicated workers rather than sharing CEF's 16-thread pool, an uncontended burst of 40 cached images can take slightly longer in wall time (~2 ms) in exchange for complete isolation from slow upstream traffic.
- Lane classification in `api_pool::classify_lane` must stay aligned with route handlers: any new route added under a `FastLocal` prefix that performs slow upstream HTTP work must be explicitly routed to `InteractiveUpstream` (as `/api/items?personId=...` is) so it cannot starve local requests; live (non-synced) library endpoints under `/api/libraries/{id}/{items,latest}` remain an accepted trade-off because typical Movies/Shows libraries are served from local SQLite.
