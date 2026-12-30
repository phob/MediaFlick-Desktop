# Living library: arrivals, ghost episodes and the binge guard

With a Companion that advertises `living-library-v1` (Sonarr or Radarr configured), MediaFlick shows what Radarr and Sonarr are downloading: a `Downloading · N` pill in the sidebar footer that opens a list of live transfers, ghost seasons and ghost episodes on a series page for what Sonarr knows but Jellyfin does not have yet, a binge guard when two or fewer episodes remain before a gap, a live download pill on a Discover title that turns into `Play` once the title lands in Jellyfin, and a `<title> is ready to play` toast. Without the capability none of it renders and Desktop makes no living-library call.

## Sub-features

- `arrivals-pill`: the sidebar footer pill above the sync progress, hidden while nothing downloads; its popover lists each arrival with its title (`<series> S1E5` for an episode), quality badge, `Downloading 74% · 3m left` / `Importing…` / a status hint, a progress bar, and a link to the library item, the series or the Discover page.
- `ghost-episodes`: on a series page, Sonarr's episodes the library lacks sit in episode order between the owned cards as dashed cards (`downloading` with live progress, `importing`, `stalled`, `queued`, `missing`, `unmonitored`, `upcoming` with its air date); an owned episode being upgraded carries an `Upgrade: …` badge. Spoiler protection hides ghost titles.
- `ghost-seasons`: seasons Sonarr or Seerr know but Jellyfin lacks join the season rail as dashed posters (`Season N (not in your library)`); selecting one shows its ghost episodes and, when Seerr has not requested it, `Request season N`, which opens the request dialog with only that season checked.
- `binge-guard`: above the episodes, when the viewer's season has two or fewer unwatched owned episodes left and a concrete gap follows (downloading, upcoming, missing, or a next season Seerr has not requested, with `Request season N`).
- `discover-cta`: a Discover title being downloaded shows a status pill with the live percentage and ETA; when the title lands it flips to `Play` beside `Open in library`.
- `item-activity`: an owned movie or series shows an `Upgrade: …` or `Arriving: …` pill in the hero while Radarr or Sonarr moves a file for it.
- `arrival-toast`: an arrival that was downloading and lands in the catalog raises `<title> is ready to play` with `Play` and `Open`; one already in the library when first seen (an upgrade) never does.

## How to get to it (user POV)

- The sidebar footer (`Downloading · N`), signed in, with the Companion advertising `living-library-v1`.
- Any series page; the season rail and episode grid.
- A Discover title page (`/discover/movie/<tmdbId>`), for example from the arrivals popover.
- Settings → `Settings navigation` → Integrations → `MediaFlick Companion` lists `Living library` with what it needs while the Companion does not offer `living-library-v1`.

## Driving it with ctx (just verify)

Preconditions: your own server with the Companion, `just verify living-library --account SERVER --signed-out --timeout 900`. The drive signs in through a loopback proxy that plays the Companion: it rewrites `/MediaFlick/info` to drop or add `living-library-v1`, answers `/MediaFlick/living/*` with crafted Radarr and Sonarr state (with extra release, indexer, client, path and status text Desktop must drop), keeps one movie and one middle season 1 episode out of `/Items` until it "imports" them, and then pushes Jellyfin's `LibraryChanged` on the app's own WebSocket (`proxy.push`).

- **Absent capability.** `/api/living/arrivals` answers `available: false`; with the sidebar open, a series page shows only owned episodes, no `[role="group"][aria-label^="Binge guard"]`, no ghost season and no pill; the Companion page names `Living library`; the proxy saw no `/MediaFlick/living/` request. *Proven by `living-library` (`00-series-without-living`, `01-companion-living-missing`, `living-library.json`).*
- **Re-probe.** Opening Settings → `Collections` forces a Companion probe; `/api/companion/info` then lists `living-library-v1`. *Proven by `living-library`.*
- **Arrivals pill.** `{ role: "button", name: "Downloading · 7, 2 need attention" }` (with `data-attention`) opens `{ role: "list", name: "Live arrivals" }` whose links are named `<title>, <summary>`; it shows `Import needs review` and `Download stalled`; `/api/living/arrivals` joins `libraryItemId` and `seriesLibraryItemId` from `library.db` and carries none of the stub's release text. *Proven by `living-library` (`02-arrivals-popover`).*
- **Ghost episodes and the binge guard.** Episode cards are `main section` (`h2` `Episodes`) `ul > li`; ghosts carry `data-ghost-episode="<state>"` and `aria-label="Episode N, <status>"`; a missing middle episode sits between its neighbours; the upgrade badge is `[aria-label^="Upgrade:"]`; the hero shows `Arriving: …` and `Upgrade: …` groups; the banner is `role="group"` named `Binge guard: 2 episodes left. S1E<n> is downloading (40%, 5m left).` *Proven by `living-library` (`03-series-ghost-episodes`).*
- **Ghost season and request.** `{ role: "button", name: "Season N (not in your library)" }`, then `Request season N` opens `{ role: "dialog" }` with only that season checked while another unrequested season stays unchecked; the drive presses `Cancel`. *Proven by `living-library` (`04-ghost-season`, `05-request-season-dialog`).*
- **Owned movie upgrade.** `{ role: "group", name: "Upgrade: Downloading 50% · 10m left" }` on the movie's page. *Proven by `living-library` (`06-owned-movie-upgrade`).*
- **Spoiler protection.** With Settings → Viewing → `Spoiler protection` saved, neither the popover nor the ghost cards show an episode title. *Proven by `living-library` (`07-spoiler-protected`).*
- **Discover flip and landings.** `{ role: "group", name: "Downloading 74% · 3m left" }` before the import; after it, `Play` in `.detail-page`, `Open in library`, the `<movie> is ready to play` toast (its `Open`, `[data-sonner-toast] [data-cancel]`, opens `/item/<id>`) and `/api/living/movie` resolving the movie's id. The episode's import turns its ghost card into the owned card and raises `<series> S1E<k> is ready to play`, whose `Play` (`[data-sonner-toast] [data-button]:not([data-cancel])`) plays it; no upgrade ever raises a toast. *Proven by `living-library` (`08-discover-downloading`, `09-discover-ready-to-play`, `10-episode-landed`).*

## Gotchas

- Never press `Request` in the request dialog; `living-library` presses only `Cancel`. Its toast `Play` plays an episode on the test server (the stop key `q` ends it, and the episode is restored after the run).
- The drive marks all but the last two season 1 episodes of an unwatched series played (`setPlayedOnServer`) and restores them after the run.
- The arrivals query polls every 12 s while something moves and every 45 s otherwise; the movie and series lookups are cached by the Companion for a minute, so a real import can take that long to show `hasFile`.
- The landing toast fires only for arrivals first seen without a library item; it waits on the catalog's own `library-changed` and `live-changed` events, so a server whose WebSocket is down learns of an import only at the next sync.
