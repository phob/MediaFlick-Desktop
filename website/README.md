# MediaFlick website

This directory contains the static landing page for `flick.media`. It has no
build step and does not share dependencies with the desktop UI:
`public/index.html`, `public/styles.css`, `public/site.js`, `public/noscript.css`,
and the screenshots and loops in `public/media`.

`public/companion/` is the Companion's install guide (`/companion/`, with
`copy.js` for its copy button) and its Jellyfin plugin repository
(`/companion/manifest.json`). Keep both URLs: Desktop links to the guide and
Jellyfin servers poll the manifest. Change the manifest only through
`plugin/package.py add` (see [Companion release](../plugin/README.md#release)).

The page leads with what sets MediaFlick apart. After the hero come the
**Living Library**, then **Requests · Releases · Collections · Ratings**, then
the **Companion** boundary, and only then the features any Jellyfin app has
(playback, browsing). Keep that order when adding features, and give each
feature one home on the page. Describe what MediaFlick does rather than what
other clients lack; nobody can vouch for every client. Every Companion feature
carries a **Built-in** or **Companion** tag.

The real captures are the page's pictures. Nothing is drawn over a screenshot:
the Living Library's highlight boxes are outlines that appear only while the
matching legend entry is hovered, and they never take pointer events. Each
recording lives in one place: the tour in the hero, the player in Playback,
search and the hover card in Browsing.

The page follows the app's "Signal" look, with tokens mirrored from
`ui/src/app.css`. `public/_headers` sets a strict CSP. Scripts, styles, and
media are same-origin only, and the only outside connection allowed is
`https://api.github.com`. Don't add inline scripts, inline `style`
attributes, or third-party assets.

`site.js` is optional. Without JavaScript, `noscript.css` shows every tab
panel in order and hides the tab lists, and every video keeps its own
controls. With it, the script adds the tabs (arrow keys, Home and End), the
loops that play only while in view and selected, their Pause/Play toggles, the
hero's readout, the accent swatches, the screenshot lightbox (a `<dialog>`;
arrow keys step through every `a[data-shot]` on the page, Esc closes), and
download links for the newest GitHub release, picking the visitor's platform
for the hero button.

## Motion

Motion is limited to what the app does:

- **Reveals.** Section headings and screens fade up once as they enter.
- **Recordings.** Loops play only while on screen and selected, and pause when
  their tab is left. While the hero tour plays, the readout above it shows its
  time and whether it is in the library or in playback (`data-play-at` on the
  tour video is that second; `just website-encode` prints it).
- **Companion wires.** A pulse runs along the two connections in the schematic.
- **Highlights.** Hovering a Living Library legend entry outlines that part of
  the screenshot.

`prefers-reduced-motion` turns all of it off: nothing reveals, the wires stay
still, and the recordings wait with their own controls instead of a toggle.

## Run locally

From the repository root:

```powershell
python -m http.server 4173 --directory website/public
```

Then open `http://localhost:4173`. This server doesn't apply `_headers`; use
`just website-check` to test with the real CSP.

## Check

```powershell
just website-check
```

`scripts/website/check-site.mjs` serves `public/` with the production CSP and
drives headless Chrome or Edge (`CHROME_PATH` picks one) at 1440×900 and
390×844. GitHub's release API is answered with a fixed `v0.2.2` release, so the
check does not depend on the network. Set `CHROME_NO_SANDBOX=1` to pass
`--no-sandbox`, which Playwright's Chromium needs under Ubuntu's AppArmor
rules. Chrome starts with `--password-store=basic`; without it, Chrome on a
GNOME desktop can hold every request waiting for the keyring. It fails on:

- console errors, CSP violations and 404s
- missing or undecodable images, and videos that don't load
- horizontal overflow, with JavaScript and without it
- a hero screen that starts below 62% of the desktop viewport, is narrower
  than 85% of it, isn't the full-size capture, or has anything drawn over it
- sections out of order (`top, living, suite, companion, playback, browsing,
  desktop, gallery, download`)
- a tab that doesn't show its panel alone, or a tab list whose arrow keys,
  Home and End don't move the selection
- a hero tour that doesn't autoplay, a readout that doesn't follow it into
  playback, a Pause/Play toggle that doesn't work, or a tour that keeps playing
  after its tab is left
- a Living Library legend entry that doesn't outline its own part of the screen
- a built-in player recording that doesn't play in view
- accent swatches that don't recolor the page or aren't remembered
- a lightbox that doesn't open at full size, step with the arrow keys and
  buttons, close on Esc, and return focus
- a hero download button that doesn't name the platform and link its release
  asset, or a download link that doesn't point at its asset
- under reduced motion, recordings that play or lack controls, or hidden
  content; without JavaScript, a hidden panel or a video without controls
- an install guide that does not show the repository URL, its three steps and
  the Jellyfin 12.0.0 minimum, or whose copy button does not copy the URL
- a Companion manifest that is not served as JSON in Jellyfin's repository
  format, or that has an entry pointing anywhere but its published
  `companion-v<version>` release asset

Pass an output directory as the first argument (default
`build/website-check`). It receives `report.json` and the screenshots
`desktop-hero.png`, `desktop-living.png`, `desktop-playback.png`,
`desktop-speed.png`, `desktop-download.png`, `desktop-full.png`,
`mobile-hero.png`, `mobile-full.png`, `companion-desktop.png` and
`companion-mobile.png`.

## Regenerate the screenshots and loops

All media comes from the real app, driven over the Chrome DevTools Protocol.
You need `just build`, ffmpeg on `PATH`, and Windows (window sizing uses
Win32).

```powershell
just build
just website-capture demo    # Jellyfin's public demo server, empty throwaway profile
just website-capture home    # copy of your signed-in profile, for Companion features
just website-encode          # raw captures -> website/public/media
just website-check
```

Pass scene names to re-capture only those, for example
`just website-capture demo player tour`. Raw captures and
`report-<profile>.json` go to `build/website-capture/raw`;
`build/website-capture/encode-report.json` lists every encoded file with its
size and dimensions, plus `heroPlayAt`, the second at which the hero recording
cuts to playback. After re-encoding, copy that value to `data-play-at` on the
hero video in `public/index.html`.

How the capture works:

- **Profiles.** Both profiles run under `build/website-capture/profiles` and
  never write to your real one. The `home` copy leaves out `instance.json`, so
  it runs beside a normal session. Before any capture, it replaces the account
  name and server host with neutral stand-ins, forces the default accent, and
  hides Letterboxd reviews, since those come from real people.
- **Window sizing.** CEF tiles screenshots taken under a device-metrics
  override. The script sizes the real window to a 1600×1000 CSS viewport
  instead, and captures at the display's own scale.
- **Built-in player.** libmpv draws the video natively under a transparent
  page, so the player scene captures the page with alpha at the film's exact
  position. `encode.mjs` then composites it over the same seconds of the
  source file. No desktop capture is involved. Audio is muted the moment the
  player appears.

The demo content is public-domain films plus *Caminandes* (Blender Foundation,
CC BY), which the page credits in its footer.

## Deploy with Cloudflare Workers Builds

The repository also contains the desktop app's Vite project under `ui`. Set the
Worker's root directory to `website` so Cloudflare finds this directory's
`wrangler.jsonc` instead of auto-detecting the desktop UI.

Use these settings under **Settings > Build**:

- Root directory: `website`
- Build command: leave empty
- Deploy command: `npx wrangler deploy`
- Non-production deploy command: `npx wrangler versions upload`
- Build watch paths, include: `website/**`

The Wrangler project name is `flick-media`. Change the `name` in
`wrangler.jsonc` if the existing Worker has a different name.

## Deploy with Cloudflare Pages

If the project is a Pages project rather than a Worker, use:

- Framework preset: None
- Root directory: `website`
- Build command: `exit 0`
- Build output directory: `public`
- Build watch paths, include: `website/**`

After the first deployment, add `flick.media` as a custom domain. Add
`www.flick.media` too if you want Cloudflare to redirect it to the apex domain
with a Redirect Rule.

The page links to GitHub Releases and reads the newest version from the GitHub
API, so publishing a new desktop version does not require a website deployment.
