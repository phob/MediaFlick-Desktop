# Companion: Releases, ratings and status

With the MediaFlick Companion installed on the Jellyfin server, MediaFlick shows Sonarr and Radarr release dates on the Releases page and in Home's Releases shelf, MDBList ratings on cards and detail pages once the user picks rating sources, and a read-only page under Settings → Integrations with the installed version, whether a newer one is out, and what every feature needs. A Companion older than the minimum in `companion/features.json` turns all its features off and asks for the update; the library and playback keep working. Without the Companion's `calendar` capability, and for an account limited in what it may see, Releases falls back to Jellyfin's upcoming episodes; without `ratings-v1` the rating-source picker is disabled.

## Sub-features

- `companion-page` shows the installed version and, for everyone, a newer one (`Update it in Jellyfin's dashboard.` with the install guide for administrators, `Ask your administrator to update it.` for others); a row for every feature with `available`, `needs Companion X`, `needs <service>` or `not available for your account`; and each service (Seerr, Sonarr, Radarr, MDBList, TMDB). A green dot marks `MediaFlick Companion` in Settings navigation while an update is out or the Companion is too old. It has no save bar. Settings → AI names the Companion it needs when the server's is older.
- `older-and-newer-companions`: this app works with the oldest supported, the newest published and the current Companion, and every published app since 0.2.0 works with the current one.
- `releases-page` shows a month's releases (`/calendar`) as an Agenda or a Month grid, with month navigation and toggles for Episodes, Digital, Cinema and Physical releases.
- `releases-shelf` is Home's Releases shelf; see [Home](./home.md).
- `ratings` shows MDBList ratings for the sources picked in Settings → Appearance → Rating sources, on library and Home cards, the hover preview, Discover cards and the detail hero.

## How to get to it (user POV)

- Sidebar `Releases` (always shown when signed in).
- Settings → `Settings navigation` → Integrations → `MediaFlick Companion`.
- Settings → `Settings navigation` → Account → `Appearance` → Rating sources.

## Driving it with ctx (just verify)

Preconditions: your own server with the Companion, `just verify companion --account SERVER`, after the first sync.

- **Probe.** `ctx.api("/api/companion/info")` returns `available`, `compatible`, and `info.pluginVersion`, `info.capabilities`, `info.services`. Jellyfin 12.2 with Companion 0.2.2 advertised `collection-experience-v1`, `franchise-memberships-v1`, `calendar`, `seerr`, `seerr-person-discovery`, `seerr-discovery-v2`, `seerr-discovery-v4`, `seerr-request-profiles` and `ratings-v1`. *Proven by `companion` (`companion.json`).*
- **Companion page.** `{ role: "link", name: "MediaFlick Companion" }` opens `/settings/integrations/companion`. The `Plugin` card has the `h3` `Version <version>` with the notice below it and, once the published list was read and nothing newer is out, the status `up to date`. `Features` and `Services` hold an `h3` row each with a status label, lower case in the DOM and upper-cased by CSS, so the AX tree reads `AVAILABLE`. The dot is `.settings-nav-dot`; the link carries the notice as `aria-description`. Without a Companion the card's row is `Connection`, which reads `Not found on this server.`, or on a server older than Jellyfin 12.0.0 `Needs Jellyfin 12.0.0 or newer. This server runs Jellyfin <version>.` (*proven by `server-versions` on 10.11.0, 10.11.11 and the demo server*). The Seerr row names the mapped user (`Linked as Testuser.`). Only that link carries `data-active="true"` in Settings navigation; none carries `aria-current`. *Proven by `companion` on the server's own Companion (`01-companion-status`).*
- **Every state of the page.** `companion-page` needs `--account SERVER --signed-out` and an app built and run with `MEDIAFLICK_DESKTOP_UPDATE_TEST_ORIGIN=http://127.0.0.1:<free port>`, where it serves the published manifest, with or without newer versions. A loopback proxy answers `/MediaFlick/info` with what the released Companions really advertised (`companion/released/`). No answer, up to date, an update for a member and for an administrator, a limited account, only Seerr, a newer and a too old Companion; with the too old one a movie still opens and plays. *Proven by `companion-page` (`companion-page.json`, `ai-settings.png`).*
- **Older and newer Companions.** `just companion-compatibility` starts a clean Jellyfin for each pair and needs no account of yours; `--desktop 0.2.1 --companion build` runs one. The services behind the Companion are played by `scripts/e2e/companion_upstreams.py`. *Proven by `companion-compatibility` (`companion-compatibility.json`, `05-releases.png`).*
- **Releases.** Sidebar `Releases` opens `/calendar`; `main h1` is the month (`October 2026`), the `Agenda` tab is selected, and entries are `main article`s, each with a `Ready`, `Tracked` or `Untracked` badge and `Play <title>` plus `Details` (in the library), `Series details` (series in the library), or `Request options` (Seerr linked and a TMDB id known). With spoiler protection on, an episode entry shows its series title, so its button reads `Play <series title>`. `Previous month` steps back; the Month grid shows at most three entries a day plus `+N more`, without actions. The type toggles are plain buttons without `aria-pressed`: pressing `Episodes` hid the episode entries (56 → 11) and pressing it again restored them. The `Month` tab shows 42 `[data-calendar-cell]` days; `Next month` and `Today` move the heading. Read back with `ctx.api("/api/calendar?start=YYYY-MM-DD&end=YYYY-MM-DD")`. *Proven by `companion` (`02-releases-agenda`, `03-releases-month`).*
- **Ratings.** In Appearance, the Rating sources fieldset holds checkboxes named by source (`IMDb`, `Rotten Tomatoes Critics`, `MDBList Score`, …). Check two and `Save`: `/api/settings` `appearance.ratingSources` holds their ids, and Movies cards gain `dl[aria-label="Ratings for <title>"]` whose entries are named `<Source> rating <value>` (`IMDb rating 7.3 out of 10`, `Rotten Tomatoes Critics rating 85 percent`), only for the picked sources. `Restore defaults` and `Save` clear them. *Proven by `companion` (`05-movie-ratings`, `06-detail-ratings`).*
- **Empty and error states.** `No releases in this window`, with `Your account is limited, so only upcoming episodes from your libraries appear here.` for a limited account; `Could not load this page` with `Try again`; `<source> unavailable. Showing the last cached releases.` Source-only.

## Gotchas

- Never press `Play <title>` (playback) or `Request options` (a Seerr write) on a Releases entry outside the drives that own those paths.
- Ratings are off by default: a fresh profile shows no readouts until a source is saved. `Sort: Rating` uses Jellyfin's community rating, never MDBList.
- The server's MDBList quota is shared by every user (free tier 1,000 a day); the plugin caches ratings for 7 days and Desktop for 24 h, so repeated runs mostly hit caches.
- Calendar dates are plain dates; Today and the month grid use the local time zone, so an entry near midnight can sit a day off from Sonarr or Radarr.
- Spoiler protection (on by default) shows the series title instead of the episode title on Releases.
- The agenda includes the grid's leading and trailing days from the neighbouring months.
