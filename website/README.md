# MediaFlick website

This directory contains the static landing page for `flick.media`. It has no
build step and does not share dependencies with the desktop UI: `worker.js`
(Cloudflare Worker adding HTTP `206 Partial Content` Range support for
`/media/*.mp4` and `/media/*.webm`), `public/index.html`, `public/styles.css`,
`public/motion.css`, `public/site.js`, `public/motion.js`,
`public/backdrop.js`, `public/toys.js`, `public/accent.js`,
`public/noscript.css`, the fonts in `public/fonts`, and the screenshots and
loops in `public/media`.

`public/companion/` is the Companion's install guide (`/companion/`, with
`copy.js` for its copy button) and its Jellyfin plugin repository
(`/companion/manifest.json`). Keep both URLs: Desktop links to the guide and
Jellyfin servers poll the manifest. Change the manifest only through
`plugin/package.py add` (see [Companion release](../plugin/README.md#release)).

The page leads with what sets MediaFlick apart. After the hero come the
**Living Library**, then **the Companion** (requests, releases, franchises and
ratings, then the key boundary), and only then the features any Jellyfin app
has (playback, browsing, the rest of the desktop app). Keep that order when
adding features, and give each feature one home on the page. Describe what
MediaFlick does rather than what other clients lack; nobody can vouch for every
client. Every Companion feature carries a **Built-in** or **Companion** tag.

The real captures are the page's pictures. Nothing is drawn over a screenshot:
the Living Library's outlines appear around the part of the screen its selected
button names and never take pointer events, and its zoom shows crops of the same
capture (`living-*.webp`). Phones get crops of the captures instead of shrunken
full screens (`*-mobile.webp`, through `<picture>`). `just website-encode` cuts both from the encoded captures; nothing is redrawn.
The hero opens with a continuous, autoplaying 16:10 introduction video (`intro.webm` / `intro.mp4`) recorded live against the local Showcase Stack with the Companion enabled — covering Home & Releases, Living Library on *Les Vampires*, Seerr Discover & Requests, Movie Franchises, and Instant Search — paired with a five-chapter seek rail, live timecode, Restart, and Pause/Play controls below the frame. Full-size `Home` remains inspectable in the Screens gallery lightbox, and each secondary recording lives in one place: the built-in player in Playback, search and the hover card in Browsing.

The page follows the app's "Signal" look, with tokens mirrored from
`ui/src/app.css`. Type is self-hosted: Space Grotesk for headings, Inter for
text and JetBrains Mono for data, latin subsets of the Fontsource variable
builds under the SIL Open Font License (`public/fonts/LICENSE.txt`).
`public/_headers` sets a strict CSP. Scripts, styles, fonts and media are
same-origin only, and the only outside connection allowed is
`https://api.github.com`. Don't add inline scripts, inline `style` attributes,
or third-party assets.

`accent.js` applies the accent saved by either page's swatches before the page
paints, so `/companion/` keeps the visitor's choice. `site.js` is optional.
Without JavaScript, `noscript.css` shows every tab panel in order and hides the
tab lists and accent controls, and every video keeps its own controls. With it,
the script adds the tabs (arrow keys, Home and End), the loops that play only
while in view and selected, their Pause/Play toggles, the Living Library
buttons (hover, click, tap or focus), the header's section tracking
(`aria-current="location"`), the screenshot lightbox (a `<dialog>`; arrow keys
step through every `a[data-shot]` on the page, Esc closes), and download links
for the newest GitHub release, picking the visitor's platform for the hero
button. iPads, which report a Mac, get no platform pick.

## Motion

Motion lives in `motion.css`, `motion.js`, `backdrop.js`, and `toys.js`, which
both pages load through `motion.js`; `site.js` keeps only what is specific to
the landing page. Every continuous animation sits behind
`prefers-reduced-motion: no-preference`, `backdrop.js` freezes to a single
static composition under `reduce` and pauses when `document.hidden` is true, and
`styles.css` stops any remaining transitions or animations under `reduce`.

- **Interactive cinema backdrop (`backdrop.js`).** A zero-dependency 2D canvas
  (DPR capped at 2) renders volumetric projector light cones, drifting luminous
  film-frame geometry with magnetic corner lock and signal-constellation
  sightlines, and reactive cinema dust motes behind both `/` and `/companion/`.
  The backdrop shifts atmosphere with the section in view, stretches softly with
  scroll velocity, ripples on clicks and interactive toy actions, and sweeps an
  accent color-wave shockwave (paired with `.accent-wave`) from whichever accent
  dot or swatch you click.
- **Header and controls.** A 2px line under the header shows reading progress,
  the nav underline and segmented tab indicators slide with spring overshoot,
  primary buttons apply subtle magnetic pull and hover sheen, accent dots and
  format chips (`EPUB`–`CBT`) bounce playfully, and monospace section kickers
  run a brief optical decode shimmer as they enter view.
- **Hero and cards.** The headline, lede and stage rise in turn, corner
  viewfinder ticks lock in, and cards, tiles and platform boxes follow the mouse
  with spring-damped 3D tilt and specular rim light while the hero video frame
  stays compositor-flat.
- **Living Library (`toys.js`).** While in view and untouched, the spotlight
  cycles through its four regions every 4.5 seconds with a progress line on the
  active button; hovering or focusing pauses it and clicking stops it. A
  spring-damped four-corner optical reticle glides across the *Les Vampires*
  screenshot from region to region with a focus-lock scanline and a
  spring-bouncing loupe zoom.
- **Interactive Companion topology (`toys.js`).** Hovering, focusing or clicking
  any service chip (`Seerr`, `Sonarr`, `Radarr`, `MDBList`, `TMDB`) or the
  Companion vault launches glowing packet bursts from Desktop through the
  encrypted Jellyfin Companion shield to that fixed-origin service and back.
- **Playable segment-skip demo (`toys.js`).** The timeline auto-plays smoothly
  when untouched, lets visitors hover or drag to scrub with a live timecode
  tooltip, jump straight to Recap, Intro or Credits markers, click **Skip intro**
  to warp past the intro with a flash confirmation (`Skipped → 2:10`), and click
  any of the four skip-mode cards (`Always skip`, `Ask me`, `Never`,
  `Don't show`) to preview its behavior live.
- **Hero introduction video & recordings.** The hero plays one continuous
  limited-range BT.709 `yuv420p` introduction video (`intro.webm` / `intro.mp4`,
  1-second IDR keyframes for instant chapter seeking, zero overlays over video)
  with a five-chapter progress rail, dynamic captions, live timecode, click-to-toggle,
  Restart, and Pause/Play controls driven directly from `video.currentTime`.
  Under reduced motion, the video starts paused with native browser controls
  visible while the five chapter buttons seek quietly without playing. Video
  loops play only while in view (5% threshold) and unpaused, and pause when
  hidden.

Under reduced motion nothing moves continuously: the canvas renders static with
zero animation frames, no beams, reveals, cycling, tilt or seek loop run, and
recordings wait with their own controls instead of a toggle.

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
check does not depend on the network; the hero button is expected to name the
platform the check runs on. Set `CHROME_NO_SANDBOX=1` to pass `--no-sandbox`,
which Playwright's Chromium needs under Ubuntu's AppArmor rules. Chrome starts
with `--password-store=basic`; without it, Chrome on a GNOME desktop can hold
every request waiting for the keyring. It fails on:

- console errors, CSP violations and 404s
- missing or undecodable images (including every `<picture>` crop), videos
  that don't load, and self-hosted fonts that don't load
- horizontal overflow, with JavaScript and without it
- a hero video that starts lower than 400px on the desktop or past 60% of the
  phone viewport, is narrower than 85% of the desktop, is not 16:10, fails to
  autoplay cleanly without native controls, mentions mpv in the hero copy/title,
  or has anything drawn over it
- sections out of order (`top, living, companion, playback, browsing,
  desktop, screens, download`), or a header that doesn't mark the section in
  view with `aria-current="location"` (and never with an empty value)
- a page that doesn't say "Untested alpha", "Jellyfin 10.11" and
  "Jellyfin 12.0"
- a tab that doesn't show its panel alone, or a tab list whose arrow keys,
  Home and End don't move the selection
- a hero introduction video whose `currentTime`, decoded video frames, or
  rendered canvas pixels fail to advance across playback, that pauses while
  still partially in view, whose Pause/Play, Restart or chapter-seek controls
  don't work, or whose caption or clock fails to track the active chapter
- a Living Library button that doesn't outline its part of the screen and show
  its zoom on load, hover, tap and keyboard focus
- a built-in player recording that doesn't play in view, or External mpv rows
  whose descriptions are hidden
- accent swatches or header dots that don't recolor the page or aren't
  remembered
- a lightbox that doesn't open at full size with a readable caption, step with
  the arrow keys and buttons, close on Esc, and return focus
- a hero download button that doesn't name the platform and link its release
  asset, or a download link that doesn't point at its asset
- a backdrop canvas or seek-bar playhead that doesn't animate across frames, a
  playable segment-skip demo that doesn't skip past Intro, a Companion topology
  that doesn't fire packet bursts, an accent switch that doesn't trigger a
  color-wave, a reading-progress line that doesn't follow the scroll, or a nav
  underline that doesn't slide to the section's link
- a Living Library spotlight or gliding reticle that doesn't step on its own
  while in view, or keeps stepping after a click
- under reduced motion, any running CSS animation, advancing canvas frame,
  advancing seek bar, cycling spotlight, recordings that play or lack controls,
  or hidden content; without JavaScript, a hidden panel or a video without
  controls
- an install guide that does not show the repository URL, its three steps and
  the Jellyfin 12.0.0 minimum, link back to the overview, keep the chosen
  accent, or whose copy button does not copy the URL
- a Companion manifest that is not served as JSON in Jellyfin's repository
  format, or that has an entry pointing anywhere but its published
  `companion-v<version>` release asset

Pass an output directory as the first argument (default
`build/website-check`). It receives `report.json` and the screenshots
`desktop-hero.png`, `desktop-intro-chapter.png`, `desktop-living.png`,
`desktop-companion.png`, `desktop-playback.png`, `desktop-speed.png`,
`desktop-desktop.png`, `desktop-download.png`, `desktop-full.png`,
`mobile-hero.png`, `mobile-full.png`, `companion-desktop.png` and
`companion-mobile.png`.

## Regenerate the screenshots and loops

All media comes from the real app, driven over the Chrome DevTools Protocol
against a self-contained local **Showcase Stack** (portable Jellyfin 12.0.0,
the freshly published MediaFlick Companion plugin, loopback Sonarr/Radarr/Seerr
servers, and a local Companion fixture proxy). You need `just stage` (or
`just build`), `ffmpeg` on `PATH`, and `xvfb-run` + `xdotool` on Linux or Win32
on Windows.

```bash
just website-showcase
just website-check
```

Or run the stages separately (`just website-capture showcase`, then
`just website-encode`). Pass scene names to re-capture only those, for example
`just website-capture showcase living-library timeline`. Raw captures,
`living-spots.json` (measured Living Library reticle coordinates), and
`report-showcase.json` go to `build/website-capture/raw`;
`build/website-capture/showcase-media/rights-manifest.json` records per-asset
source and license provenance; `build/website-capture/encode-report.json` lists
every encoded file with its size and dimensions. `just website-encode` cuts the
`*-mobile.webp` and `living-*.webp` crops from the encoded stills (`CROPS` in
`encode.mjs`) and preserves the existing `player.*` files unless a new
`player.png` raw capture is present.

How the capture works:

- **Isolated profiles.** The `showcase` profile runs under
  `build/website-capture/profiles/showcase` with isolated XDG / AppData paths
  and never reads, copies, or writes any personal MediaFlick profile.
- **Window sizing.** CEF tiles screenshots taken under a device-metrics
  override. The script sizes the real window to a 1600×1000 CSS viewport
  instead (`xdotool` on Linux, Win32 on Windows), and captures at the display's
  own scale.
- **Built-in player.** libmpv draws the video natively under a transparent
  page, so the player scene captures the page with alpha at the film's exact
  position. `encode.mjs` then composites it over the same seconds of the
  source file. No desktop capture is involved. Audio is muted the moment the
  player appears.
- **Provenance & fixture scope.** Showcase titles pair U.S. Public Domain films
  and pre-1920 silent serials with copyrighted Creative Commons Attribution
  (`CC BY 2.5`/`3.0`/`4.0`) Blender Open Movies from Wikimedia Commons (not
  public domain; credited in the page footer). Multi-source ratings, franchise
  groupings, request states, release dates, ghost seasons, and download queues
  shown in the captures are synthetic local showcase fixtures for UI
  demonstration, not factual upstream values or real MDBList/TMDB/Seerr API
  verification.

## Deploy with Cloudflare Workers Builds

The repository also contains the desktop app's Vite project under `ui`. Set the
Worker's root directory to `website` so Cloudflare finds this directory's
`wrangler.jsonc` instead of auto-detecting the desktop UI. `wrangler.jsonc`
wires `worker.js` with `run_worker_first` strictly on `/media/*.mp4` and
`/media/*.webm` so video requests receive RFC 9110 `206 Partial Content` byte
ranges and `Accept-Ranges: bytes` (which Safari/WebKit requires for `<video>`
playback) while all other static files bypass the Worker on the edge. `node
--test scripts/website/worker.test.mjs` verifies the Range handler against the
real `player.mp4` bytes.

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
