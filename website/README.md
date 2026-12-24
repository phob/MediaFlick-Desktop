# MediaFlick website

This directory contains the static landing page for `flick.media`. It has no
build step and does not share dependencies with the desktop UI: `worker.js`
(Cloudflare Worker adding HTTP `206 Partial Content` Range support for
`/media/*.mp4` and `/media/*.webm`), `public/index.html`, `public/styles.css`,
`public/motion.css`, `public/scenes.css`, `public/scenes.js`, `public/site.js`, `public/motion.js`,
`public/backdrop.js`, `public/toys.js`, `public/accent.js`,
`public/noscript.css`, the fonts in `public/fonts`, and the screenshots and
loops in `public/media`.

`public/companion/` is the Companion's install guide (`/companion/`, with
`copy.js` for its copy button) and its Jellyfin plugin repository
(`/companion/manifest.json`). Keep both URLs: Desktop links to the guide and
Jellyfin servers poll the manifest. Change the manifest only through
`plugin/package.py add` (see [Companion release](../plugin/README.md#release)).

The page is built for visitors who look and don't read. Each feature is one
scene: a headline of a few words and one large picture, animation or thing to
click. Everything that needs a sentence belongs in the closed **details** groups
at the bottom (`#details-*`; a link to one opens it). The check fails when the
page above them has more than 300 words, so cut something before adding text.

The scenes are, in order: hero, requests, Living Library, releases, franchises,
ratings, search, playback, accent color, every other screen, the Companion and
download. Give each feature one scene and describe what MediaFlick does rather
than what other clients lack. A scene whose picture needs the plugin carries the
**Companion** pill, and macOS is always marked as an untested alpha.

Screens are real captures (`media/`). Around them the scenes use posters from
the intro's atlas (`intro/media/posters.webp`, placed with the `cN rN` classes),
rating marks copied from `ui/src/components/RatingSourceIcon.tsx`, and labels
drawn in HTML. Posters, dates and scores are showcase fixtures, which the
showcase credits say. Phones get crops of the captures through `<picture>`
(`*-mobile.webp`), cut by `just website-encode`.

The hero plays a 16:10 introduction video (`intro.webm` / `intro.mp4`) recorded
against the Showcase Stack, with a five-chapter seek rail, timecode, Restart and
Pause. The search and player recordings each have one scene.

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
Without JavaScript, `noscript.css` hides the accent controls, every scene shows
its finished picture, the details still open, and every video keeps its own
controls. With it, the script adds the loops that play only while in view, their
Pause/Play buttons, the header's section tracking
(`aria-current="location"`), the screenshot lightbox (a `<dialog>`; arrow keys
step through every `a[data-shot]` on the page, Esc closes), and download links
for the newest GitHub release, picking the visitor's platform for the hero
button. iPads, which report a Mac, get no platform pick.

## Motion

Motion lives in `motion.css`, `motion.js`, `backdrop.js`, and `toys.js`, which
both pages load through `motion.js`; `site.js`, `scenes.css` and `scenes.js` hold
what is specific to the landing page. Every continuous animation sits behind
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
  the nav underline slides with spring overshoot, primary buttons apply subtle
  magnetic pull and hover sheen, and accent dots and the playback chips bounce.
- **Hero and cards.** The headline, lede and stage rise in turn, corner
  viewfinder ticks lock in, and the platform boxes follow the mouse with
  spring-damped 3D tilt and specular rim light while the hero video frame
  stays compositor-flat.
- **Scroll scenes (`scenes.js`).** Every `[data-scene]` gets `--p` (0 to 1 while it
  crosses the screen) and `--in` (0 to 1 while it enters). `scenes.css` turns them
  into the tilting poster wall, the Living Library screen that stands up, the
  timeline that slides past Today and the reel of screens. Their defaults are the
  finished picture, which is what no JavaScript and reduced motion show.
- **Posters you can request (`scenes.js`).** Clicking a poster fills it and ends in
  a Play mark. The wall requests posters by itself until the visitor clicks one.
  It is one tab stop with arrow keys. The missing film in the franchise fan works
  the same way and completes the count.
- **Interactive Companion topology (`toys.js`).** Hovering, focusing or clicking
  any service chip (`Seerr`, `Sonarr`, `Radarr`, `MDBList`, `TMDB`) or the
  Companion vault launches glowing packet bursts from Desktop through the
  encrypted Jellyfin Companion shield to that fixed-origin service and back.
- **Playable segment-skip demo (`toys.js`).** The timeline auto-plays when
  untouched, lets visitors hover or drag to scrub with a live timecode tooltip,
  jump to the Recap, Intro or Credits markers, and click **Skip intro** to warp
  past it (`Skipped → 2:10`).
- **Hero introduction video & recordings.** The hero plays one continuous
  limited-range BT.709 `yuv420p` introduction video (`intro.webm` / `intro.mp4`,
  1-second IDR keyframes for instant chapter seeking, zero overlays over video)
  with a five-chapter progress rail, live timecode, click-to-toggle,
  Restart, and Pause/Play controls driven directly from `video.currentTime`.
  Under reduced motion, the video starts paused with native browser controls
  visible while the five chapter buttons seek quietly without playing. Video
  loops play only while in view (5% threshold) and unpaused, and pause when
  hidden.

Under reduced motion nothing moves continuously: the canvas renders static with
zero animation frames, no beams, reveals, cycling, tilt or seek loop run, and
recordings wait with their own controls instead of a toggle.

## Intro

`public/intro/` holds the full-screen intro a visitor sees once. Its first 15
seconds walk through four numbered steps for watching a film you don't have:
search Jellyfin, request it in Seerr, watch Radarr, go back to Jellyfin and
search again. It shows no library scan, because MediaFlick also depends on
Jellyfin noticing the file. Then a WebGL poster wall opens, where one click
requests the film, downloads it, plays it and lands exactly on the hero video.
It is live Three.js and DOM, not a video, and is the one place where captures
are recomposed freely.

- `gate.js` runs before the first paint and decides whether the intro plays. It
  doesn't on repeat visits (`mf-intro` in `localStorage`), links to a section,
  reduced motion or data saver. `/#intro` always replays it, and so does the
  hero's **Replay intro** button, which is hidden under reduced motion.
- `intro.js` owns the clock, skipping (the Skip button, or any click, key or
  scroll) and the hand-over. A visitor whose assets fail or take over five
  seconds, or whose browser lacks WebGL, goes straight to the page. The hero video waits
  until `mf:intro-end`.
- `score.js` lists every note and effect against the same beats, and `sound.js`
  synthesizes a cyberpunk synth soundtrack and futuristic UI effects with Web
  Audio, so there are no audio files. Sound starts automatically on load unless
  the visitor muted it (`mf-intro-sound`); when a browser's autoplay policy
  suspends audio on a cold visit, the **Sound** button unlocks it without
  skipping the intro.
- `timeline.js` holds every beat in seconds; the MediaFlick half counts from
  `SWITCH`. `stage.js`, `shaders.js` and
  `windows.js` draw the 3D scene, and `overlay.js` the captions, button, cursor
  and player bar. Each frame depends only on the time.
- `vendor/three.min.js` is Three.js 0.187.0 (MIT), tree-shaken to the classes
  `stage.js` imports with `rolldown --format esm --minify`. Rebuild it when that
  import list changes.
- `media/jellyfin-*.webp` are captures of an unmodified Jellyfin 12.4 web client
  serving showcase posters. The Seerr and Radarr windows are simplified
  drawings. The posters and the *Charge* still are crops of the
  Commons files in `scripts/website/showcase-catalog.json`.

After changing any of these files, raise their `?v=` in `index.html`, `gate.js`
and the imports together.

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
every request waiting for the keyring.

The check is split into independent parts (`parts` in the script). Each runs in
its own browser and profile, several at a time depending on the CPU, on the
ports from `CDP_PORT` (default 9351) up. Keep the list longest first, and don't
raise the number of workers: more of them starve the animations being timed. On
Linux, Chrome uses the GPU when `/dev/dri` is accessible; without one, fewer
parts run at once and the check takes longer. Wait for a result with `until`
rather than a fixed `sleep`.

The intro parts watch all 25 seconds of it three times, so they only run when
something they depend on differs from `main` and from the last run where the
intro passed: `public/intro/`, the hero video, the intro's lines in `index.html`,
`_headers`, the page's scripts and stylesheets, or the check's own intro code
(`scripts/website/intro-changes.mjs`). Text and pictures elsewhere don't count.
`just website-check --all` runs them anyway, for example after a browser update.

It fails on:

- console errors, CSP violations and 404s
- missing or undecodable images (including every `<picture>` crop), videos
  that don't load, and self-hosted fonts that don't load
- horizontal overflow, with JavaScript and without it
- an intro that doesn't play on a first visit, hold the hero video, hand over to
  it, or that plays again on a second visit or under reduced motion, a Skip
  button, Escape or scroll that doesn't end it, a sound button that ends it or
  plays nothing, or a Replay intro button that doesn't start it over with sound
- a hero video that starts lower than 400px on the desktop or past 60% of the
  phone viewport, is narrower than 85% of the desktop, is not 16:10, fails to
  autoplay cleanly without native controls, mentions mpv in the hero copy/title,
  or has anything drawn over it
- more than 300 words above the details, or details that start open or don't open
  from a link
- sections out of order (`SECTION_ORDER` in the script), or a header that doesn't mark the section in
  view with `aria-current="location"` (and never with an empty value)
- a page that doesn't say "Untested alpha", "Jellyfin 10.11" and
  "Jellyfin 12.0"
- a hero introduction video whose `currentTime`, decoded video frames, or
  rendered canvas pixels fail to advance across playback, that pauses while
  still partially in view, whose Pause/Play, Restart or chapter-seek controls
  don't work, or whose clock fails to track the active chapter
- a poster wall that doesn't request a poster on its own, on click and on tap,
  has unnamed posters or more than one tab stop, or a missing film that doesn't
  complete its franchise
- a Living Library picture that doesn't follow the scroll, or rating scores that
  don't settle on their values
- a search or player recording that doesn't play in view or follow its
  Pause/Play button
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
- under reduced motion, any running CSS animation, advancing canvas frame,
  advancing seek bar, moving scene, recordings that play or lack controls, or
  hidden content; without JavaScript, missing posters or details or a video
  without controls
- an install guide that does not show the repository URL, its three steps and
  the Jellyfin 12.0.0 minimum, link back to the overview, keep the chosen
  accent, or whose copy button does not copy the URL
- a Companion manifest that is not served as JSON in Jellyfin's repository
  format, or that has an entry pointing anywhere but its published
  `companion-v<version>` release asset

Pass an output directory as the first argument (default
`build/website-check`). It receives `report.json` and the screenshots
`desktop-intro.png`, `mobile-intro.png`, `desktop-hero.png`, `desktop-intro-chapter.png`, `desktop-requests.png`, `desktop-living.png`,
`desktop-ratings.png`, `desktop-playback.png`, `desktop-companion.png`,
`desktop-download.png`, `desktop-full.png`,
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
