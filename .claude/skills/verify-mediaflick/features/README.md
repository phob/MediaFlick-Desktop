# MediaFlick Desktop verification map

This directory is the maintained source for verifying the user-facing behavior of MediaFlick Desktop. Read this index before driving the app, then use the matching feature file as the recipe. `SKILL.md` covers launch, the harness and evidence.

## Baseline preconditions

- Every run starts through `just verify <drive>`: a fresh disposable profile, the staged app on a private desktop (Windows) or Xvfb display (Linux), CDP on a free loopback port.
- A fresh profile is signed out on the sign-in screen (`document.title` is `Sign in — MediaFlick`).
- Signed-in features use Jellyfin's public demo server: `ctx.signIn({ server: "https://demo.jellyfin.org/stable", username: "demo" })` (empty password). It needs internet access. The account is shared by everyone on the internet, so its data changes under you: watch progress, favorites and Continue Watching belong to strangers.
- Your own server covers what the demo server cannot: writes, playback, and the MediaFlick Companion (Releases, ratings, Discover, Requests, Movie Franchises, My Collections). Cache a session once with `just verify-login SERVER` (you approve a Quick Connect code), then run drives with `--account SERVER`; see SKILL.md, Your own server. The proofs below name the test server they ran against: Jellyfin 12.2.0 with a non-admin `Testuser` (684 movies, 97 series, 4,371 episodes, 85 BoxSets) and Companion 0.2.2 with Seerr, Sonarr, Radarr, MDBList and TMDB.
- The MediaFlick Companion is not installed on the demo server.
- `just verify-doctor` reports `ready` and no leftovers before you start.
- Every drive shipped by 2026-10-13 except `close-minimize` and `close-guard` (Linux only: `ctx.wmClose`) has passed on Windows 11, and `segments`, `playstate` and `music` passed there on both backends, and `book-progress`, on 2026-11-14; drives that [drives/README.md](../drives/README.md) marks Linux run only there. Every drive has passed on Linux, `segments` with every case on both backends.

## Driving conventions

- Find elements by role and accessible name (`ctx.find({ role, name })`). Use `{ css }` only for a control without a stable name, and say why in a comment.
- Act through `ctx.press`, `ctx.fill`, `ctx.choose` and `ctx.hover`, which are real CDP mouse and keyboard input. Use `ctx.api` only to read results, never to perform the action under test.
- Reach pages the way a user does: sidebar links, settings navigation, cards. Do not jump with `ctx.app.route()` when the feature is the navigation itself.
- Never write to the shared demo account: no favorites, watched marks, playback, or Letterboxd/Companion changes. Write paths run on your own server with `--account`; never put credentials in a drive.
- Play only with `--account` on your own server (see [Playback](./playback.md)). Playback writes the test user's playstate and plays real audio; on Windows the private desktop does not isolate it.
- A drive that changes server state puts it back through the user path and registers an after-run safety net (`ctx.restoreItemAfterRun`, `ctx.unfavoriteAfterRun`, `ctx.cancelSeerrRequestAfterRun`) that runs once the app has exited.

## Proof and skip reporting

- Each run leaves `build/verify/<run-id>/` with `steps.log` (actions and checks), `doctor.json`, `result.json`, `guard.json`, screenshots, `.ax.txt` accessibility snapshots, `app.log`, and `profile/config/` (the files the app wrote).
- Capture the action and the resulting state: a snapshot or screenshot after each meaningful state, not only at the end.
- A mutation is proven by the stored side effect (`ctx.readConfig`, file modification times, `/api/*` read-back) and a second visit to the page.
- Report an entry point that cannot be driven as not verified, naming the unmet precondition. Do not substitute another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior, then exactly four H2 sections: `Sub-features`, `How to get to it (user POV)`, `Driving it with ctx (just verify)`, and `Gotchas`. Handles marked *proven* were exercised by a shipped drive; the rest come from the UI source and need their first live run before you rely on them.

A proof claim in this map names the drive that proves it, and any evidence it cites by the file name that drive writes (`segments.json`, `02-playing.png`), never a run id. `scripts/ci/check_feature_map.py` fails a claim that names no existing drive or evidence its drive does not write (PR checks, `just check-pr`). Whether the prose matches what the drive checks is left to review: read the drive before you trust or change a claim. A new drive check also needs a recorded negative control ([SKILL.md](../SKILL.md#negative-control)).

## Features

- [Sign in and sign out](./sign-in.md): server address, username and password, `--url` prefill, Quick Connect, the user menu, sign-out (which revokes the token), an expired session. Proven by `smoke`, `browse`, `sign-in`, `labels`, `sidebar-user-menu`, `sidebar-hover` and `library-filters` on the demo server, `account-session` on your own, and `server-versions` (the Jellyfin 10.11.0 floor) on real 10.10 and 10.11 servers; the wrong-password path is not driven (lockout).
- [Client settings](./client-settings.md): Player, Playback and Application shelves (including Display language and `--locale-file` / `locales/override.json` translator preview) with Save, Discard, Restore defaults and restart notices, the leave-without-saving guard, the Delete local account data dialog, and what closing the window does (Close behavior and the leave guard on a window close), and the settings carried over from 0.1.6. Proven by `application-settings`, `client-settings`, `player-shelf`, `i18n-override`, `labels`, `close-minimize`, `close-guard` and `upgrade-0-1-6`.
- [Home](./home.md): billboard, shelves of poster cards, arrows, cards to detail, the Releases shelf, the `Latest in <library>` shelves, and the empty states. Proven by `browse`, `home-library`, `home-settings` and `home-library-shelves`, and the Releases shelf by `companion`; the load-error state is not reached.
- [Books](./books.md): a book's page with Read, Continue at N% and Read again, and the full-window reader for nine formats, driven by keyboard and remote keys alone: pages, chapters, the menu, Contents, Go to, Appearance, Keys, Back; the exact place per account and Jellyfin's position in jellyfin-web's units. Proven by `books` on your own server.
- [Library and search](./library-search.md): Movies, Series and Favorites from the sidebar, sort and direction, filters and chips, the A–Z rail, the unwatched badge, expanded card hover preview dismissal across multi-row grids, sidebar search, the empty result. Proven by `browse`, `home-library`, `library-filters`, `library-parity`, `preview-dismissal` and `punctuation-search`.
- [Library loading and the retry screen](./bootstrap-retry.md): the startup cover after sign-in, the retry screen when the first catalog page fails (reason, next attempt, Retry now, Sign out), and the window on relaunch. Proven by `bootstrap-retry` with a failing loopback proxy, and the storage reason by `storage-failure`.
- [Item detail](./item-detail.md): movie, series and episode pages, the Cast and Crew rails, More info, seasons, episodes, breadcrumbs, ratings, favorite and watched toggles, text readability over bright backdrops, the end time, and series Next Up / sequential episode ordering. Read-only parts proven by `browse`, `item-detail`, `detail-end-time`, `detail-crew`, `detail-backdrop-contrast`, `episode-order`, `labels` and `person-discover`; watched by `playback`, favorites by `top-level-titles` and ratings by `companion` on your own server.
- [Playback](./playback.md): Play, the built-in radial iris transition, the player bar and keys, playstate reports, the resume point, Resume with the startup seek rules, stop, on the Built-in player and External mpv. Proven by `playback` on both backends on Linux and Windows, and the Built-in radial iris transition by `playback-iris` on Linux. Segment skipping through `segments`, which adds media segments with a loopback proxy: `Ask me`, `Never` and `Don't show` proven on both backends on Linux, on files with and without embedded chapters. What Jellyfin keeps after playing to the end, finishing an episode (Next Up), stopping early, skipping a segment and signing out while playing: proven by `playstate` and `segments` on both backends on Linux.
- [Companion: Releases, ratings and status](./companion.md): the Companion status page, the Releases page and its toggles, MDBList ratings. Proven by `companion`.
- [Living library](./living-library.md): the sidebar arrivals pill and popover, ghost seasons and episodes, the binge guard, the Discover download pill that flips to Play, and the ready-to-play toast, and their absence without `living-library-v1`. Proven by `living-library` through a loopback Companion stub on your own server.
- [What's new after a 0.1.6 update](./whats-new.md): the one-time dialog after sign-in on a 0.1.6 profile, the Companion install offer for administrators, and the install guide row on Companion settings. Proven by `whats-new` on a local Jellyfin administrator and the demo server.
- [Discover and Requests](./discover-requests.md): Seerr rows, genres, search, title pages, a real request and its cancellation. Proven by `discover-requests`.
- [Collections](./collections.md): Movie Franchises, My Collections from a template, Jellyfin mode with BoxSets and the route guard, and custom posters kept while a damaged `collections.json` is set aside. Proven by `collections` and `poster-cleanup`.
- [Updating from MediaFlick 0.2.0](./upgrades.md): the first start on a 0.2.0 profile keeps `library.db` row for row before any sync, the session and device, every file and choice; the way back to the real 0.2.0 and forward again; a newer `library.db`, or one whose schema change failed, refused once, left as it was, and its reason shown on a startup error screen instead of sign-in, which offers Open data folder and a confirmed Recreate library that moves the file aside and continues in the same window, except while another program holds the file. Proven by `upgrade-0-2-0` and `library-refused`, which `scripts/e2e/upgrade-0-2-0.mjs` runs on your own server.
- [Account settings and integrations](./account-settings.md): Viewing, Appearance, the leave guard between account shelves, Letterboxd. Proven by `account-settings` and `episode-order`.
- [Shell crash recovery](./crash-recovery.md): bounded renderer auto-reload on crash, fallback to the native error page after repeated crashes, and recovery via `Try again`. Proven by `renderer-crash` (`renderer-crash.json`, `01-after-auto-reload.png`, `02-error-page.png`, `03-recovered-after-retry.png`).
- Startup and shell boot: cold Sign-In and warm Home reveal, `no-store` HTML vs immutable content-hashed `/assets/*` code-split chunks, renderer switch inheritance (`--hide-scrollbars` via unstyled iframe probe for `show_scrollbars` false/true and OSR desktop pointer/hover media queries), Home scroll restoration, lazy routes, `/settings/player` probed `libmpv`/`mpv` versions (including `PATCH /api/settings/client/player` + `GET /api/settings` for a fresh external `mpv` path), and real playback on both built-in `libmpv` and external `mpv`. Proven by `startup-boot` (`startup-boot.json`, `01-cold-signin.png`, `02-warm-home.png`, `03-settings-player-libmpv.png`, `04-settings-player-external-mpv.png`).

## Unmapped surfaces

- The update banner (GitHub release check): never press its install action; it downloads and runs an installer.
- The next-episode countdown: mapped in [Playback](./playback.md) from source; `playstate` plays to the end of an episode, but only with the default `Automatically play`.
