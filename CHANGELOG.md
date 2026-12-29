# Changelog

## [Unreleased]

### Highlights

### Breaking Changes

### Added

### Changed

### Fixed

### Removed


## [0.2.3] - 2026-12-29

MediaFlick 0.2.3 shows what an update brings before you install it, and downloads updates in the background on Windows. It also starts on Windows PCs without the Microsoft Visual C++ runtime.

This is a prerelease. The in-app updater and flick.media keep offering 0.2.2 until 0.2.3 becomes the Latest release, so install it by hand from the 0.2.3 release assets on GitHub.

On Windows 11, updating an installed 0.2.2 to this version, and this version updating itself through its new dialog, keep your sign-in, settings and library. 0.2.2 finding and downloading 0.2.3 by itself can only be checked once 0.2.3 is Latest. Nothing was checked on a real Mac, where MediaFlick remains an untested alpha.

### Highlights

- **See what's new first.** Installing an update opens its highlights, and nothing is installed until you confirm.
- **Updates in the background.** On Windows, updates download by themselves and wait until nothing is playing.

### Added

- **See what's new before you update.** When a newer MediaFlick is available, **Install** opens a dialog with its highlights, and those of any release you skipped. Nothing is installed until you press **Install and restart**. On Linux and macOS, and in the portable Windows version, the dialog opens the download page. A link leads to the full release notes, and a release without highlights can still be installed.
- After an update, MediaFlick shows the new highlights once, unless you already saw them before updating. A fresh install shows nothing. `settings.json` gains a `whats_new_version` field; an older 0.2.x release opens the file as usual and drops the field the next time it saves.

### Changed

- On Windows, updates of an installed MediaFlick now download in the background. The notice appears when the update is ready to install and waits while something is playing. A finished download is checked against the release's checksum and kept, so choosing **Later** does not download it again.

### Fixed

- MediaFlick starts on Windows PCs that do not have the Microsoft Visual C++ runtime, such as a fresh Windows. Until now neither the installed nor the portable version opened there.
- The portable Windows version no longer downloads and runs the installer, which left a second, installed copy next to the portable one.
- Downloading an update, or external mpv from the Player settings on Windows, no longer fails when it takes longer than 30 seconds.

### Removed

- The What's new dialog for people coming from 0.1.6. The new highlights replace it.
## [0.2.2] - 2026-11-29

MediaFlick 0.2.2 adds the Living Library, which shows what Sonarr and Radarr are downloading for your library. Playback shows in your system's media controls and keeps the display awake, the built-in player gets timeline thumbnails, audio passthrough and native Wayland video on Linux, and playback progress now survives a server outage. This release also fixes many races in Settings, Collections, sign-in and library sync.

This is a prerelease. The in-app updater and flick.media keep offering 0.2.1 until 0.2.2 becomes the Latest release, so install it by hand from the 0.2.2 release assets on GitHub.

On a real Windows PC, these work: the built-in player's GPU video (`gpu-next` on Direct3D 11 with `d3d11va-copy` hardware decoding) under the interface, resuming at the saved position and reporting progress to Jellyfin, a new `library.db` at schema 25, the Living Library, saving the **Audio passthrough** setting, and a clean exit. On GNOME under native Wayland, the new title bar works: its Minimize, Maximize/Restore and Close buttons, dragging the window, double-click to maximize or restore, the right-click window menu, and resizing from its edges. These are still to be checked during this prerelease: whether MediaFlick shows in the Windows media overlay, whether Windows keeps the display awake during playback, updating an installed 0.2.0 or 0.2.1 on Windows, audio passthrough to a real receiver, updating MediaFlick Companion to 0.2.3.0 from its plugin repository, the Living Library with real, active download queues, Wayland desktops with server-side decorations, such as KDE Plasma or Sway, the title bar on a real HiDPI display, and anything on a real Mac, where MediaFlick remains an untested alpha.

### Added

- **Living Library.** For Jellyfin administrators and unrestricted accounts on a server whose MediaFlick Companion has Sonarr or Radarr, a **Downloading · N** pill in the sidebar lists what Radarr and Sonarr are downloading, with progress, time left, quality, and a hint when a download is stalled or needs review. Series pages place the episodes and seasons Sonarr knows about but Jellyfin does not have yet (downloading, stalled, missing or upcoming) between the ones you own, mark episodes and movies being upgraded, and warn when two or fewer episodes remain before a gap, with **Request Season N** when Seerr has not requested the next season. A Discover title that is downloading shows its progress and turns into **Play** once it arrives, and a "ready to play" notice offers Play and Open: one notice per series when several episodes arrive together, and none for upgrades. Spoiler protection hides episode titles throughout. Release names, indexers, download clients and paths never reach Desktop, restricted accounts see none of it, and servers without the Companion's Living Library support, including Jellyfin 10.11, are unchanged. It needs MediaFlick Companion 0.2.3.0, which the Companion plugin repository publishes separately from this release. flick.media and the Companion install guide now show it.
- MediaFlick appears in your system's media controls and answers hardware media keys while it plays: MPRIS on Linux, the media overlay on Windows, and Now Playing on macOS. On Linux, play, pause, stop and seeking are confirmed on GNOME.
- While a video plays, the display and the computer no longer go to sleep; while music or an audiobook plays, the computer stays awake but the display may sleep. Pausing or stopping lets them sleep again. On Linux this is confirmed through `systemd-inhibit` and the desktop's screen saver service.
- Scrubbing the built-in player's timeline shows thumbnail previews from Jellyfin's trickplay images, cached on this device for each account and cleaned up after a while.
- **Audio passthrough** in Player settings sends Dolby and DTS audio from the built-in player to your receiver untouched. It is off by default. External mpv keeps using the `audio-spdif` setting in your own `mpv.conf`. The setting is saved in `settings.json`: an older 0.2.x release opens the file as usual and drops the setting the next time it saves. MediaFlick also tells Jellyfin which formats this computer can decode, and **Original** quality still plays every file directly.
- Watch progress and stop reports that cannot reach Jellyfin, because the server is down or MediaFlick was closed, are kept on this device for each account and sent in order once the server answers again, so you keep your place. Access tokens are never stored with them.
- The player's diagnostics panel shows the active video output, GPU context, hardware decoder, pixel format, color space and HDR peak, audio format, dropped and mistimed frames, A/V sync and vsync jitter.
- On Linux under Wayland, the built-in player draws the video and the interface natively on Wayland instead of through XWayland, without copying every interface frame through the CPU. When the GPU path is unavailable it falls back on its own, and `MEDIAFLICK_FORCE_X11=1` brings back the X11 path. The bundled libmpv now plays sound through PulseAudio, including PipeWire's PulseAudio server, or ALSA, and needs no PipeWire library.
- On Linux, the built-in player runs in its own process, so a crash in playback, for example in a GPU driver, no longer takes the app down with it. Quitting no longer hangs on a stuck media or GPU driver.

### Changed

- On Windows, the built-in player now renders with `gpu-next` on Direct3D 11 with hardware decoding, presents frames without blocking the interface, and gives up waiting for libmpv after a bounded time when playback closes.
- Playback starts sooner: MediaFlick no longer fetches an item's details again when it already knows its streams, and sends the resume seek as soon as the player is ready, still landing at the saved position.
- `library.db` moves from schema 23 to schema 25 by only adding to it. The update keeps a queue of unsent playback reports, a full-text search index and per-series totals that keep search, browsing and filter lists fast on libraries of 100,000 items and more, and counts a double-episode file for every episode it holds. Going back to 0.2.0 keeps working. 0.2.1 shows its **MediaFlick could not start** screen for the newer database and leaves the file as it was, so reinstall 0.2.2 to keep using it. Do not choose **Recreate library** on that screen: it sets your library database aside and starts over with an empty one, so you sign in again, wait for a full sync, and wait for cached ratings and the titles in your collections to refill; a collection set to refresh manually stays empty until you refresh it.
- The README and What's new now say which fields local search covers: titles, original titles and genres. The README's Linux setup link leads to the Linux requirements in `BUILDING.md`, and the Linux libmpv notes say that Built-in player is the Linux default and that a saved External mpv choice or `mpv_path` is kept.

### Fixed

- The built-in player no longer closes the app when playback control stops answering for a moment: it reconnects and keeps the window open. On Linux, the app no longer closes when the interface waits too long on a busy player, for example while it loads a remote subtitle; it skips that frame and catches up.
- Pressing the seek keys quickly no longer loses presses, for video and audio.
- Starting or resuming playback inside an intro or another skippable segment in **Ask me** mode no longer skips the rest of the segment by itself.
- Seeking backward in the first seconds of a resumed title keeps the position you chose instead of jumping back to the resume point.
- Signing out while a video or audio plays stops playback and sends the final position and watched status to Jellyfin before the session ends. A server that does not answer cannot hold up sign-out.
- External mpv now ends playback cleanly at the end of a file even with `keep-open=yes` in your mpv configuration.
- Replacing the video that is playing no longer hides the player bar or overlay, and stopping playback no longer lets a late status update reopen the player bar for a moment.
- Remote playback commands that arrive during sign-out are ignored, and MediaFlick reconnects to Jellyfin's live updates right away after you switch accounts or sign in again.
- Reinstalling external mpv on Windows stops a running external mpv before replacing its files, and Player settings show the new install even if you left the page while it ran. This is not yet checked on a Windows PC.
- When the interface process crashes, MediaFlick shows the window if it was still hidden and reloads the app, and after repeated crashes it shows an error screen with Retry instead of a blank or hidden window. An unexpected error in the interface shows a recovery screen with a reload button, and the window now appears after a timeout even if the interface never finishes starting.
- Restarting MediaFlick while your server or library is slow to answer shows the loading screen at once instead of leaving the window hidden.
- Starting MediaFlick a second time on Linux brings the running window forward instead of starting background services again or opening a stray browser window. On Windows, the single-instance check now belongs to the data folder, so two copies started at the same moment with the same data folder no longer both run. The Windows part is not yet checked on a Windows PC.
- The last log lines are written to disk before MediaFlick exits.
- Quick Connect stops waiting when a code expires or fails, says that it expired, and lets you request a new code without editing the server address. Cancelling Quick Connect, or leaving or changing the server address, can no longer sign you in afterwards.
- A slow server check on the sign-in screen can no longer point an active session back at the old address after you sign in to a different server, and leaving the sign-in screen stops that check.
- When checking your permissions fails at startup, MediaFlick tries again once the server answers, so collections and missing titles no longer stay hidden for the rest of the session.
- A slow sign-out can no longer sign out a newer session that started while it was still running.
- Saving Home, Appearance or Collections settings stays bound to the account that was signed in when you pressed Save, so switching accounts during a save can no longer write your edits to another account.
- Signing out from the sidebar menu or deleting local account data while a Settings page has unsaved changes asks first: **Keep editing** keeps your edits, and confirming discards them and continues. Unsaved edits on the Player, Playback and Application pages now survive account changes such as an expired session.
- Choosing **Settings** from the window's right-click menu with unsaved changes on another Settings page asks to discard them and opens Settings, instead of closing or minimizing the app, and choosing it on the Player page keeps your edits. Leaving a Settings page with unsaved changes no longer offers to close the app; that question appears only when you close the window.
- Home settings take in library or genre changes that arrive while you have unsaved edits, and try once more on a stale-list conflict instead of failing every Save until you discard.
- Switching the Player backend to External mpv no longer blocks Save on conflicts in the hidden built-in player shortcuts.
- Settings changes are applied in the order they were made, so an older change can no longer overwrite a newer one, and rapid library filter changes keep the latest selection for each account and page.
- Viewing settings check language codes, subtitle requirements and number limits as you type, before Save.
- **Restart required** and settings recovery notices stay visible after you save other settings, until they are resolved or you restart.
- Double-clicking a back link goes back only one page, and typing in search while the page is updating no longer drops keystrokes.
- Tab on the Appearance page no longer reaches the hidden Play, Favorite and Watched buttons inside the live preview.
- Saving the Collections page, for example after turning on **Include unreleased titles**, reordering or deleting a collection, no longer fixes your collection mode when you did not change **Mode**, and deleting your last collection while TMDB is unavailable now saves.
- Reordering collections on the Collections page keeps up with collections added or removed meanwhile, so new collections stay visible and Save stores the full order instead of failing with a `400` error. Save reorders before it deletes or changes collections, and after a partly failed save, the deletes and reorders that did go through no longer stay listed as unsaved.
- Previewing an MDBList collection in the collection editor no longer overwrites title, description, refresh or Home shelf edits made while the preview loads, and Preview is disabled while a custom poster uploads.
- The collection editor stays open while it saves, asks before discarding unsaved edits when you dismiss it, and an older save can no longer close an editor you opened since. Editing a collection no longer brings it back after it was deleted during a refresh.
- Collections set to refresh manually fill again on their own after the cache was wiped or recreated, while still backing off after repeated failures. A collection page whose results are still loading offers Retry or says the provider is unavailable instead of staying on "Updating results".
- Scheduled collection refreshes no longer update the same collection twice at once, and no longer save stale results or failures when a collection is deleted or the account changes during a refresh.
- Opening Movie Franchises while franchise refresh fails no longer retries in a tight loop or reruns failing scheduled collections. Failed automatic refreshes back off and start again at once when the Companion reconnects, gains franchise support, or is checked again from Settings.
- The daily background library refresh no longer hides the owned and missing split in collections, empties collection rows on Home, pauses scheduled collection updates, or switches the sidebar back to its first-load progress.
- Refreshing a Letterboxd profile no longer brings back a profile you removed or turns on a profile you turned off while the refresh ran.
- Library sync can no longer delete titles that still exist on the server when items shift or share a date while it pages through the library.
- Quitting during a library sync no longer marks the library as failed on the next start, so collections are available at once.
- A large incremental sync that reaches its page limit for one cycle keeps its place and runs a full refresh next, so no items past the limit are skipped.
- Home's **Because you watched** row no longer stays missing for the session when Home loads before the first sync page arrives, and sync progress no longer shows the previous cycle's phase for a moment.
- Card ratings no longer disappear for a while or wait for a delayed retry when you scroll away and back while they load; they show as soon as the running fetch finishes.
- The book reader's file requests keep to their exact size limit instead of allowing one byte more.
- On Linux, External mpv now starts without MediaFlick's packaged Chromium library in `LD_PRELOAD` even when `LD_PRELOAD` holds paths that are not UTF-8, and keeps every other entry.
- On GNOME under native Wayland, the MediaFlick window now has a 38 px title bar in the app's dark theme with Minimize, Maximize/Restore and Close (Close follows the app's close setting). It can be dragged to move the window, double-clicked to maximize or restore, right-clicked for the window menu, and the window resizes from its top, sides and bottom. The title bar hides in fullscreen and comes back afterwards, and the saved window size stays the full window size.
- On Wayland desktops that provide their own window title bars, MediaFlick keeps that title bar and does not draw a second one.
- GNOME now matches the native Wayland window to MediaFlick's installed launcher and icon.

## [0.2.1] - 2026-11-21

MediaFlick 0.2.1 keeps your library database across updates, explains a startup failure instead of showing the sign-in screen, and is the first version that starts on macOS, as an untested alpha.

This is a prerelease. The in-app updater and flick.media keep offering 0.2.0 until 0.2.1 becomes the Latest release, so install it by hand from the 0.2.1 release assets on GitHub.

### Added

- When MediaFlick cannot open its library at startup, for example because a newer MediaFlick moved `library.db` to a newer schema or a schema update failed and was rolled back, the window now shows a **MediaFlick could not start** screen with the reason instead of the sign-in screen, and leaves the file as it was. The screen offers **Open data folder**, which shows the folder holding `library.db` in your file manager, and **Recreate library**, which asks first and says what you lose and keep. Confirming it renames `library.db`, `library.db-wal` and `library.db-shm` to `library-replaced-<date>-<time>Z.db` (and `-wal`, `-shm`) in the same folder, with one UTC date and time for all three, without deleting anything. MediaFlick then continues in the same window on a new, empty library: you sign in again, Jellyfin lists MediaFlick as a new device, and the library syncs again. Your settings, Letterboxd profiles, collections and their posters, audio and subtitle choices, and reading positions are kept. Cached ratings and the titles in your collections refill through the Companion, which spends MDBList and TMDB requests, and a collection set to refresh manually stays empty until you refresh it. Cancel changes nothing, and MediaFlick never recreates the library on its own. When another program is using `library.db`, the screen offers neither button and asks you to close that program and restart MediaFlick, since moving a database another program has open can damage it.

### Changed

- A library database that a newer MediaFlick moved to a newer schema is left as it was instead of being opened by an older version: install that newer version again to keep using it. Before, an older version ran on it anyway.
- When MediaFlick cannot open its files at startup, it tries once instead of again on every request until you restart it.
- The Built-in player's control bar, with Pause and Stop, now shows when you move the mouse anywhere over the video, not only near the bottom edge. A small nudge of 10 pixels or less leaves it hidden, and it hides again 3 seconds after the mouse stops. It stays while the pointer is on it, one of its menus is open, or you are using it with the keyboard.
- MediaFlick now runs on CEF 156.7.0 (Chromium 156) instead of CEF 154.5.0 (Chromium 154), and uses rusqlite 0.43. The bundled SQLite is unchanged.
- The README is rewritten: a tighter structure, corrected Linux install and interface details, and the 0.2.0 features it was missing, including music, audiobooks, the built-in book reader and public Letterboxd profiles.

### Fixed

- Updating MediaFlick keeps your library database. From the database MediaFlick 0.2.0 created on, a later version adds what it needs to it and never deletes and rebuilds it, so you stay signed in on the same Jellyfin device and keep your library, franchises, collections and ratings without waiting for a new sync. Going back to 0.2.0 after an update keeps working.
- A failed schema update now names the step it failed on (from schema X to Y) and SQLite's error, without the statement text that made the message several kilobytes long; the log keeps the full error.
- Custom collection posters are no longer deleted at startup when `collections.json` is missing.
- Ratings cached under a different cache format are now fetched again from the Companion instead of being relabelled as current and shown as they were. If that fetch fails, those ratings are left out rather than shown, and the cached row is left untouched.
- MediaFlick Desktop now starts on macOS. Every earlier macOS build, 0.2.0 included, crashed at startup before a window opened, because the app never loaded the Chromium Embedded Framework. The app now loads it and ships the helper apps that Chromium runs its processes in. Cmd+Q, the app menu's Quit and the Dock's Quit close MediaFlick the way the window's Exit does, so it saves the playback position and settings first. The window has its close, minimize and zoom buttons: Close quits in the same orderly way, or minimizes the window when Close behavior is set to Minimize window, the green button takes the window full screen and back, and the window reopens at the size and position it was left at.
- macOS support is an untested alpha. It has only run on GitHub-hosted Apple silicon VMs without a GPU, where sign-in, browsing, detail pages, and playback in external mpv with software video worked. Playback on a real Mac with a GPU, Intel builds, audio, the update notice, and staying signed in are untested. Playback needs an external mpv such as Homebrew's; the built-in player is not available on macOS. Builds are ad-hoc signed, not notarized.
- The side menu off Home no longer collapses and re-expands with every pointer move when MediaFlick is used over macOS Screen Sharing. It now collapses a quarter of a second after the pointer leaves it.
## [0.2.0] - 2026-11-17

MediaFlick 0.2.0 replaces the embedded Jellyfin Web client with MediaFlick's own interface. Your library is kept on this device, so browsing and search answer as you type. A built-in player is now the default on Windows and Linux, and the optional MediaFlick Companion plugin adds Seerr discovery and requests, Sonarr and Radarr releases, MDBList ratings and TMDB movie franchises.

This is a prerelease. The in-app updater and flick.media keep offering 0.1.6 until 0.2.0 becomes the Latest release, so install it by hand from the downloads below:

- **Windows:** `MediaFlickDesktop-Setup-0.2.0.exe` installs for the current user. The portable `MediaFlickDesktop-v0.2.0-windows-x64.zip` runs from any folder. The in-app updater always downloads and runs the installer, so it cannot update a portable copy in place; replace a portable folder with the next zip. The app is not code-signed, so Windows SmartScreen may warn before the first start. Choose **More info**, then **Run anyway**.
- **Linux:** `MediaFlickDesktop-v0.2.0-linux-x86_64.AppImage` bundles its own libmpv. Make it executable and run it.
- **macOS:** `MediaFlickDesktop-v0.2.0-macos-arm64.dmg` (Apple silicon) or `-macos-x86_64.dmg` (Intel). The app is ad-hoc signed, not notarized, so Gatekeeper blocks the first start. Open it once from **System Settings → Privacy & Security → Open Anyway**. mpv is not bundled on macOS: install it yourself, for example with Homebrew, and MediaFlick detects it.
- **MediaFlick Companion** is installed on the Jellyfin server, not from this release. Add its plugin repository by following the guide at [flick.media/companion](https://flick.media/companion/), install it from Jellyfin's catalog and restart Jellyfin.

### Breaking Changes

- MediaFlick now has its own interface instead of the embedded Jellyfin Web client. It signs in to Jellyfin itself, so after updating from 0.1.6 you keep your server address but sign in once more. Anything the app does not rebuild, such as the server dashboard, users and metadata editing, opens in your browser from the right-click menu's **Open Jellyfin dashboard**.
- Your 0.1.6 settings carry over. On the first start MediaFlick copies your library's catalog to this device, which can take a while on a large library; the startup screen shows its progress.
- MediaFlick Desktop needs Jellyfin 10.11.0 or newer. On an older server the sign-in screen names the server's version and the minimum, and refuses sign-in and Quick Connect before any credentials are sent.
- MediaFlick Companion needs Jellyfin 12.0.0 or newer and installs on every 12.x release. Without it, or on Jellyfin 10.11, MediaFlick works fully and only the Companion features are missing; **Settings → MediaFlick Companion** says which applies.
- Removed the MPC-HC player. If you played with MPC-HC, MediaFlick switches you to the built-in player when you update and keeps your other settings. You can choose External mpv instead.
- Removed the welcome and setup screen. Enter the server address on the sign-in screen and choose the player in Settings.
- Scripts and workflows that used the injected `window.__mediaFlickDesktop*` hooks of the old Jellyfin Web bridge no longer work.

### Added

- **Discover and requests through Seerr (Companion).** Browse trending, popular and upcoming films and series, filter by genre, decade, minimum score, movie studio or series network, sort by popularity, rating or date, and search Seerr as you type. Request a title, single seasons or 4K where your Seerr permissions allow, choose a quality profile with Seerr's advanced-request permission, or use the quick-request button on a poster. Discover details show summaries, trailers, cast and crew, ratings, production data and regional release dates, and titles you already own link to your library.
- **Requests (Companion).** Follow your own Seerr requests until they reach your library, and cancel them while pending. Badges say what is actually happening: Downloading, In cinemas, Unreleased, Awaiting episodes or Searching, or Processing without Sonarr and Radarr.
- **Releases.** Agenda and month views of upcoming episodes and films with type filters and Today navigation, and a Releases shelf on Home that marks today. With the Companion they come from Sonarr and Radarr and show what is already downloaded, and the Home shelf also shows the past 30 days, marked downloaded or missing. Without it, Releases uses Jellyfin's upcoming metadata.
- **Ratings on every card.** Choose the review scores your cards, previews and details show from MDBList, such as IMDb, Rotten Tomatoes, Metacritic or Letterboxd, in your library and in Discover. MDBList ratings come through the Companion's shared, quota-aware cache, so the administrator's key never reaches Desktop.
- **Collections.** In MediaFlick mode, every TMDB movie franchise you own part of appears in release order with the films you are missing, and you can make My Collections from templates such as trending or streaming services, or from a public MDBList list, with your own poster. Jellyfin mode shows your existing Jellyfin collections without changing them. Collection settings belong to each account.
- **MediaFlick Companion**, an optional Jellyfin plugin with a stable plugin repository at `https://flick.media/companion/manifest.json`. It keeps Seerr, Sonarr, Radarr, MDBList and TMDB addresses and keys on the server, encrypted, and never sends them to Desktop. Its configuration page shows redacted keys and runs connection tests, it makes Seerr calls as the mapped Jellyfin user, and it logs outages to the Jellyfin log without keys or addresses. **Settings → MediaFlick Companion** in Desktop shows which services are available and links to the install guide when a server of Jellyfin 12.0.0 or newer does not have it.
- **Instant local search and browsing.** The library is kept in a local database on this device and kept current by Jellyfin's live updates and background syncs, so search answers as you type across titles and genres, and searching for a person's exact name adds a section with their movies and series. Every Jellyfin library has its own page in the sidebar under its Jellyfin name and order. Movies and TV libraries sort in either direction or by date played, play count, runtime, date episode added or in a repeatable random order, filter by genre, watch status, parental rating, studio or network, tag and series status, remember filters per library, and jump with an A–Z rail.
- **Home.** A billboard rotates through featured movies and plays their trailers, followed by Continue Watching with Next Up, Recently Added Movies, Recently Added Shows, Latest Movies, Latest Shows, a "Latest in" shelf for each library, Favorites, Releases, genre shelves and a Because you watched shelf. Reorder and hide shelves in Home settings, and add My Collections as shelves.
- **Title pages.** Full-page backdrops with wordmarks, ratings, genres, studios and tags that open filtered library views, a resume bar, cast and crew rails that open a person's titles on your server and in Discover, seasons and episodes on the series page, technical details for every video, audio and subtitle track, external links to IMDb, TMDB, TVDB, Trakt and Letterboxd, and a More like this rail. Every other Jellyfin item, such as albums, folders and photos, has a simple details page.
- **Hover previews.** Resting on a poster opens a larger card with artwork, wordmark, Play, Favorites, Mark watched, ratings, runtime and genres. Turn previews off in Appearance to show those buttons on the cards instead.
- **Letterboxd.** Connect Letterboxd profiles to show their ratings and reviews on movie pages and Seerr movie details.
- **Spoiler protection and viewing preferences.** Hide unwatched episodes' images, names and summaries, choose the next-episode behavior and countdown, episode limits, preferred audio and subtitle languages, original audio, resume rewind, text and poster size and the startup page, which can be any library. These settings belong to the signed-in account.
- **Music, audiobooks and books.** Albums, tracks and audiobooks play in the app through the built-in player or External mpv, with a now-playing bar, queues, shuffle and media keys while you keep browsing. Books open in a built-in reader for EPUB, MOBI, AZW, AZW3, PDF and comic archives, which works from the keyboard, mouse or a TV remote and keeps your place in Jellyfin.
- **Built-in player on Windows and Linux.** A bundled libmpv plays video in the app's own window under MediaFlick's controls, with seeking, tracks, chapters, volume, fullscreen, episode navigation and skip prompts, and needs no separate install. On Windows it detects SVP 4 automatically. On Linux it renders through Vulkan, with an OpenGL fallback, on X11 or Wayland through XWayland. External mpv remains available for your own `mpv.conf`, scripts and shaders.
- Sign in with a username and password or Quick Connect, with a copy button for the code. MediaFlick restores the session across restarts and appears in Jellyfin's Devices page.
- MediaFlick is a Jellyfin cast target. Play On in other Jellyfin apps starts movies, episodes, series, seasons, music and audiobooks, and pause, seek, next, volume and stop work from the remote.
- Built-in player settings for subtitle appearance with a preview, seek intervals and recordable keyboard shortcuts, plus a recordable mark-watched-and-play-next key for both players.
- A per-type **Don't show** segment option hides intros, credits, recaps or commercials entirely. **Never** still shows the Skip button and only never skips by itself.
- A streaming-quality picker beside Play overrides the saved quality for the rest of the session.
- Appearance settings for accent color, density, artwork and backdrop intensity, reduced motion, card previews and media information, with a live preview built from your own library.
- A one-time What's new after updating from 0.1.6.

### Changed

- Settings is now part of the app. Device settings are available before sign-in; Viewing, Appearance, Home, Letterboxd and Collections belong to the signed-in account. Every page has Save, Restore defaults and Discard, and leaving with unsaved changes asks first.
- Fresh Linux installations use the built-in player by default. Existing player choices and mpv paths are kept.
- Resume works the same in every player: the player seeks after the file loads and Jellyfin keeps the saved position until the seek lands.
- Continue Watching follows the server's resume thresholds, and series pages show episodes from the local library at once and check Jellyfin in the background.
- Back returns to the page and scroll position you came from, including with Mouse Button 4 and Alt+Left.
- The window opens only when its first screen is ready, and if the library cannot be loaded it shows why, when it retries, and buttons to retry or sign out.
- With the built-in player, closing the window follows **When the window closes**.
- MediaFlick Desktop is licensed under the GPL-2.0-or-later, and releases include the project and third-party notices and the corresponding sources of the bundled libmpv runtimes.

### Fixed

- Transcoded playback no longer puts the Jellyfin access token in the stream URL given to mpv; it is sent only in request headers.
- Device ids now come from the operating system's secure random source.
- Switching accounts or signing out stops playback, and answers still loading for the previous account no longer reach the next one.
- Settings, accounts, collections and playback preferences saved by a newer MediaFlick version are left untouched on disk instead of being overwritten with defaults or an older backup.
- Custom collection posters are kept when `collections.json` is found damaged.
- Intro and credits markers appear in mpv on files without chapters of their own.
- Fixed a crash when browsing for an external player executable on Linux and macOS.
- MediaFlick shows its own name and icon in Linux docks and taskbars, and TV remote keys work with the built-in player on Linux.

### Removed

- Removed the native Client Settings dialog. The right-click **Settings** item opens the app's Player settings.
- Removed Desktop's direct Seerr connection and provider keys. Seerr, MDBList and TMDB features now come only through MediaFlick Companion, which keeps the keys on the server.
## [0.1.6] - 2026-07-16

### Added

- Added infinite scroll to the Jellyfin library card/poster grid: scrolling toward the bottom now lazy-loads and appends the next page of items in place and hides the pagination controls, instead of requiring the Next/Previous page buttons. It reuses Jellyfin Web's own paged fetch and card rendering (so cards, images, and auth match exactly) by intercepting the grid container's content updates and appending rather than replacing, so it works across the different library controllers (Movies, TV Shows, and other paged grids). It applies only to the card grid layout (the list/table view keeps its native pager), only takes over once the full pager is present, and degrades to normal pagination if the expected Jellyfin Web DOM is not found.

- Added a `CI` GitHub Actions workflow that runs on every pull request and on pushes to `main`, checking formatting (`cargo fmt --check`) on Linux and running clippy (`-D warnings`), the test suite, and a binary build on both Linux and Windows so dependency and code changes are validated on every PR.
- Enabled Renovate auto-merge for non-major dependency updates and lock-file maintenance: once the `CI` checks pass, Renovate merges these PRs itself (`platformAutomerge` disabled), while major updates still open a PR for manual review.
- Added selectable streaming quality for external playback: keep original-quality direct playback, use Jellyfin's automatic connection limit, or choose a fixed bitrate from 1.5 to 120 Mbps. Auto and limited modes now advertise HLS transcoding support and let Jellyfin fall back to a server transcode when required, while applying saved changes to the next playback without reloading the app.

### Changed

- Rewrote `README.md` to lead with the external-mpv differentiator (SVP4 motion interpolation, SDR-to-HDR, shaders, full `mpv.conf`) rather than a generic "Jellyfin Web in a window" framing, and added a downloads badge.
- Demoted the high-frequency Jellyfin playstate log lines (state send, state sent, and progress-report-due) from `debug` to `trace` so the default `debug` log level is no longer dominated by them.
- Expanded the `sending mpv command` log line so `set_property` commands now report the property and its value inline (for example `set_property pause=true`), summarizing large array/object values like `chapter-list` as an item/field count instead of dumping them.
- Changed the Client Settings "Log level" control from a free-text input with suggestions to a proper dropdown listing Error, Warn, Info, Debug, and Trace.
- Updated the Rust `cef` crate to v149.2.0 ([#16](https://github.com/phob/MediaFlick-Desktop/pull/16) by [@renovate](https://github.com/apps/renovate)).
- Updated the Rust `cef` crate to v149.3.0 ([#17](https://github.com/phob/MediaFlick-Desktop/pull/17) by [@renovate](https://github.com/apps/renovate)).
- Updated the Rust `sevenz-rust2` crate to v0.21.2 ([#18](https://github.com/phob/MediaFlick-Desktop/pull/18) by [@renovate](https://github.com/apps/renovate)).
- Updated the Rust `sevenz-rust2` crate to v0.21.3 ([#19](https://github.com/phob/MediaFlick-Desktop/pull/19) by [@renovate](https://github.com/apps/renovate)).
- Refreshed locked Rust dependencies ([#20](https://github.com/phob/MediaFlick-Desktop/pull/20) by [@renovate](https://github.com/apps/renovate)).
- Refreshed locked Rust dependencies ([#22](https://github.com/phob/MediaFlick-Desktop/pull/22) by [@renovate](https://github.com/apps/renovate)).
- Reorganized the desktop app around playback, player-adapter, Jellyfin, preferences, maintenance, and shell domains. Playback requests, commands, events, context correlation, segment policy, and backend coordination are now backend-neutral contracts shared by mpv and MPC-HC, while CEF and native player protocols remain adapters; added `ARCHITECTURE.md` to document dependency and concurrency rules. The transitional `Mpv*` type aliases and `MpvFullscreenBehavior` were renamed to their backend-neutral `playback`/`preferences` names.
- Client Settings saves now apply only the runtime effects the change actually requires, as computed by `SettingsApplyPlan` (player rebuild and warmup, segment-skip policy update, bridge profile refresh, scrollbar CSS), and the save confirmation states when a log-level change needs an app restart to take effect.

### Fixed

- Replaced mpv's unconditional Windows minimize/restore focus pulse with a native foreground-activation fast path that finds the player window by process ID, restores it only when actually minimized, and verifies activation before retaining the previous pulse as a compatibility fallback. macOS, X11, and Wayland behavior is unchanged.
- Fixed selectable streaming quality sometimes being ignored because Jellyfin's PlaybackInfo query-string bitrate overrode the patched request body, and restored external bitmap-subtitle negotiation (including MPC-HC's encode fallback) so a quality limit does not silently remove subtitle paths that direct playback already supported.
- Fixed rejected mpv commands being mistaken for a dead IPC transport and tearing down an otherwise healthy player session. A command-reply timeout now poisons that IPC worker so later commands cannot pile up behind a stuck read, transport failures still restart mpv, startup-seek rejections retry after the file settles, and a rejected replacement `loadfile` explicitly resets the stale mpv session so it cannot continue untracked.
- Fixed queued Jellyfin progress reports surviving past a later stopped report or being lost during application exit. Pending progress is coalesced per playback session, stopped supersedes stale progress, and both mpv and MPC-HC shutdown now flush the ordered reporter before the process exits.
- Fixed a reused CEF renderer reinstalling the startup streaming-quality snapshot after settings had changed, and made settings persistence an atomic same-directory replacement so a partial write cannot make the next renderer fall back to defaults.
- Fixed transcoded mpv playback briefly starting at the beginning or aborting instead of reaching Jellyfin's resume position when loading a slow external subtitle occupied or closed the validated command pipe. External subtitles now follow Jellyfin MPV Shim's direct remote-URL, synchronous `sub-add` behavior, but are deferred until the resume seek reaches its target and use a subtitle-specific bounded reply wait while retaining the established two-pipe IPC session; on Unix, command-socket reads now use that per-command deadline instead of the event socket's fixed two-second read timeout, and application shutdown now budgets for the bounded subtitle wait before graceful mpv teardown and final Jellyfin report flushing.
- Fixed mpv playback stalls and replacement races by moving Jellyfin playstate HTTP requests onto an ordered background queue, waiting for and validating real mpv IPC command replies instead of treating pipe writes as acceptance, and preserving incoming pending playback when mpv emits the replaced file's stale `end-file` event.
- Fixed opening the app menus (Client Settings, About, Exit) or using the Client Settings buttons (Save, Browse, Get mpv, mpv.io link) during playback tearing down the active mpv session: the Jellyfin video backdrop vanished, the on-screen controls stopped responding (the back button became unclickable), and stopping mpv no longer reported back to Jellyfin. These bridge actions navigated the page via `window.location`, which fires Jellyfin Web's `beforeunload` handler — stopping and destroying the current player and orphaning the running mpv — before CEF cancels the navigation. They now use the same no-cors request the rest of the bridge already uses, which does not unload the page.
- Fixed the CI build-and-test jobs failing to resolve the CEF cache path by defining `CEF_PATH` at the job level.
- Fixed privileged resource-request bridge actions running directly on CEF's IO thread by marshalling them to the UI thread, and required the per-session bridge token for local welcome and data-page actions as well as Jellyfin-origin actions. Playback-context registration stays synchronous on the IO thread so a directly following stream capture always sees it, and rejected or unrecognized bridge requests now log their URL with the session token redacted.
- Fixed late playback context for another item being merged into MPC-HC's active Jellyfin reporter, and made playback IDs monotonic across runtime backend switches.
- Fixed player replacement and shutdown holding shell-state or coordinator locks during bounded process teardown, preventing long settings and CEF callback stalls. Retired backends now tear down on a detached thread so switching player backends never blocks the CEF UI thread, and a poisoned coordinator lock no longer silently drops player commands or leaks the running player.
## [0.1.5] - 2026-06-24

### Added

- Added in-app mpv setup: the welcome and Client Settings screens now offer a one-click "Download mpv" on Windows (fetched and extracted from the shinchiro mpv builds) and copyable per-OS install commands on macOS and Linux, plus a link to mpv.io/installation.
- Added native Jellyfin intro and credits skipping in mpv with prompt/always settings and forward-seek prompt acceptance.
- Added Jellyfin recap and commercial segment skipping in mpv with their own prompt/always Client Settings, alongside the existing intro and credits options.
- Added skip-segment markers on the mpv seek bar by injecting chapter ticks at each segment's boundaries, so the timeline shows where intros, credits, recaps, and commercials are skipped. Existing embedded file chapters are preserved and merged with the markers rather than replaced.
- Added an MPC-HC player backend on Windows: a new "Player backend" client setting switches playback between mpv and MPC-HC, driven over slave mode (`WM_COPYDATA` / `MpcApi.h`) — open, resume, play/pause, seek, playback speed, audio/subtitle track selection, segment skipping with on-screen prompts and auto-skip countdowns, Jellyfin progress reporting, and end-of-file auto-advance to the next episode. The setting is a segmented switch that shows only the active backend's options and applies live without restarting the app; MPC-HC launches on first playback rather than at app start. Both players sit behind a new `PlayerBackend` trait with a capability probe. On MPC-HC, external subtitles play by requesting a server-side burned-in transcode, volume and mute are emulated through relative volume steps, and the configured default fullscreen behavior is applied on every load (matching mpv); chapter-marker pips and the mark-watched hotkey remain mpv-only and degrade gracefully. On every file open MediaFlick asserts the selected audio/subtitle track (translating mpv's 1-based track ids to MPC-HC's 0-based indexes) and the resume position. Because MPC-HC services `CMD_SETPOSITION` with a synchronous seek that can block its window for many seconds while it re-fetches a remote stream (the duration depends heavily on the file — sub-second on some, ~15s on high-bitrate 4K), all slave-mode commands are dispatched on a dedicated sender thread so the app stays responsive during the seek, rapid seeks are coalesced to the latest target, and a "Seeking..." on-screen message is shown until MPC-HC reports the seek completed.
- Added unit tests for the CEF bridge origin allowlist, external-link scheme checks, and U+2028/U+2029, HTML, and percent-encoding escaping helpers, locking in recent security hardening.
- Added a single-instance gate so only one MediaFlick session runs at a time: a stable id is persisted in `instance.json` (mirroring Jellyfin Desktop's instance file) and used to name a Windows mutex acquired at startup. A second launch detects the existing session, shows an "already running" message, and exits without starting a duplicate player or WebUI. CEF subprocesses are unaffected.
- Added a reusable in-app error toast that surfaces user-facing failures as a dismissible notification injected into the WebUI (styled to match the update toast), with a Copy button to put the error text on the clipboard. It stays on screen until dismissed, and reports when playback is requested but no media player is configured, and when a player backend fails to start playback — mpv or MPC-HC failing to launch (for example a wrong executable path) or mpv rejecting the video — instead of failing silently in the log.

### Changed

- Redesigned the first-run welcome screen to match the app's dark, Jellyfin-compatible design system: removed the marketing-style gradient background, unified colors and typography with the settings dialog, reserved the violet→cyan gradient for the brand mark, and integrated the "get mpv" setup inline instead of as a nested card.
- Stopped bundling mpv in the Windows installer and zip; the app now downloads mpv on first run or guides the user to install it, producing a much smaller installer.
- Changed automatic intro and credits skipping to show a three-second countdown before seeking.
- Moved app-owned dialog and load-error markup templates out of Rust source files.
- Slimmed the README to a Why, Features, and short Install section, and moved the build instructions into a dedicated `BUILDING.md`.
- Replaced the About and Client Settings dialog brand marks with the app logo.
- Polished the About dialog and redesigned the update notification as a compact pill without installer filename copy.
- Changed the default CEF cache location to the project-local `.cache/cef` directory instead of an upstream Jellyfin Desktop checkout path.
- Updated the Rust `cef` crate to v149.1.0 ([#12](https://github.com/phob/MediaFlick-Desktop/pull/12) by [@renovate](https://github.com/apps/renovate)).
- Updated the draft release workflow to use `actions/cache@v6` ([#14](https://github.com/phob/MediaFlick-Desktop/pull/14) by [@renovate](https://github.com/apps/renovate)).
- Updated the Rust `sevenz-rust2` crate to v0.21.1 ([#15](https://github.com/phob/MediaFlick-Desktop/pull/15) by [@renovate](https://github.com/apps/renovate)).
- Changed the Windows auto-update installer launch to use Inno Setup `/SILENT` instead of `/VERYSILENT`.
- Changed the Windows in-app mpv download to install mpv inside the app installation directory.
- Changed Windows mpv window raising on file load to pulse the `window-minimized` IPC property so the player window takes focus, instead of the `ontop` pulse which only changed z-order.
- Scoped the Jellyfin page `fetch` and `XMLHttpRequest` hooks to PlaybackInfo, play-state report, and direct-stream URLs, so unrelated page requests pass straight through to the native implementation.
- Reworked the Client Settings dialog into Player, Playback, and Application tabs so it no longer grows into one long scroll when a backend's options expand, and the backend-dependent options stay confined to the Player tab. Added a scroll-edge fade and chevron hint that appears when a section overflows the window, so there is still a visual cue that more settings exist below the fold even when scrollbars are hidden app-wide (the `--hide-scrollbars` renderer flag otherwise suppresses the dialog's own scrollbar). The tab strip is keyboard navigable with arrow keys.

### Fixed

- Fixed the Linux and macOS release builds failing to compile because the `warnings = "deny"` lint flagged the Windows-only MPC-HC segment helpers and mpv auto-download phases as dead code on those platforms.
- Fixed every native bridge message (player commands, playback context, play-state reports) being delivered twice because `sendBridgeRequest` fired both a `fetch` and an `<img>` request as a fallback pair; it now sends one and only falls back to the image when `fetch` is unavailable. This was duplicating each play/pause/seek/volume command — and the duplicate seeks compounded MPC-HC's synchronous seek stalls.
- Fixed the external player (mpv or MPC-HC) sometimes being left running after MediaFlick exits — for example after switching player backends at runtime — by binding each spawned player to a Windows job object the OS terminates when the app process ends.
- Hardened the auto-updater to download installers only over HTTPS from GitHub-owned hosts and into a unique per-run directory, preventing redirect-to-untrusted-host and predictable-temp-path attacks.
- Restricted the native `mediaflick-desktop://` bridge to pages from our own local UI or the configured Jellyfin origin, so unrelated page content can no longer drive mpv, settings, or app exit.
- Restricted Jellyfin playback-state reporting to `http(s)` targets and percent-encoded the media-segments item id, closing SSRF and path-injection vectors from page-supplied stream URLs.
- Restricted the configured server URL and externally opened links to `http`/`https` (links also allow `mailto`), rejecting `file:`, `data:`, `about:`, and other schemes.
- Pinned the Windows command-processor shim to the system `cmd.exe` resolved from `SystemRoot` instead of an attacker-settable `COMSPEC` override.
- Surfaced mpv IPC command rejections in the log instead of silently treating every command as successful.
- Fixed an auto-skipped intro/credits segment being consumed even when its seek failed, so the skip can be retried after the mpv session recovers.
- Escaped U+2028/U+2029 in data injected into the Jellyfin page, preventing server-derived playback fields from breaking the injected script.
- Fixed native mpv forward seeks not accepting an active skip-intro/credits prompt when mpv reports the seek event before the `seeking` property.
- Fixed the in-app mpv download deleting a working install before the new archive is validated; the build is now extracted to a staging directory, checked for `mpv.exe`, and swapped into place with the previous install kept until the swap succeeds.
- Fixed segment chapter markers overwriting a file's embedded chapters when a duration or media-segment update raced ahead of mpv's `chapter-list` event; marker injection now waits until the file's own chapters have been captured.
- Fixed Linux and macOS update notifications by linking the updater dialog to the GitHub latest release page instead of offering unsupported automatic installation.
- Fixed Linux and macOS first launch by auto-detecting a system `mpv` executable and using generic mpv executable wording in app UI.
- Fixed Linux AppImage startup aborts with `close symbol missing` by preloading bundled CEF and stripping that preload from spawned mpv processes.
- Fixed the mpv window staying at full-screen size after leaving fullscreen when playback starts fullscreen, by constraining the windowed size with `--autofit=70%`.
- Added a Jellyfin Web integration check that logs a clear console error and shows a dismissible banner when the bridge cannot install its required hooks (for example, after an incompatible Jellyfin Web update), instead of silently failing to drive mpv.
- Required a per-session token on `mediaflick-desktop://` requests originating from the Jellyfin page, so in-origin scripts (such as a rogue Jellyfin plugin or injected content) can no longer forge bridge actions like app exit or playback control.
- Fixed mpv commands silently failing after a half-open IPC connection by detecting a dead command-writer and restarting the mpv session, instead of waiting for the event stream to also disconnect.
## [0.1.4] - 2026-06-19

### Added

- Added a `just test` recipe for running the Rust test suite.

### Changed

- Moved mpv episode transition handling into a dedicated playback transition module.
- Changed mpv lifecycle management to warm a hidden idle IPC process when an executable is configured and to reuse it until the configured mpv path changes or the app exits.
- Changed external mpv raise handling to rely on mpv's own `--focus-on=all` support on Linux/macOS plus a temporary IPC `ontop` pulse instead of Win32 window activation.
- Updated the Rust `cef` crate to v149 ([#10](https://github.com/phob/MediaFlick-Desktop/pull/10) by [@renovate](https://github.com/apps/renovate)).

### Fixed

- Fixed next-episode handoff snapshots reusing the previous episode's final playback position before the new mpv file finished loading.
- Fixed late Jellyfin play-session context not being merged into active mpv playback reports after an external-player handoff.
- Fixed the external-player backdrop remaining above Jellyfin Web after stopping playback from mpv during an auto-started next episode.
- Fixed stale mpv EOF/mark-watched stop events from ending the newly started next episode by correlating WebUI stop handling with playback IDs and Jellyfin item/session identifiers.
- Fixed mpv session supervision so the configured idle IPC process is polled, restarted after process or IPC loss, reconnected once before media handoff commands fail, and cancelled cleanly during app shutdown.
- Fixed cold and slow mpv startup being treated as unavailable too quickly by extending IPC/media readiness waits, logging when mpv exits before creating its IPC pipe, and keeping watched-next handoffs on the existing mpv IPC session while ignoring stale browser stop commands.
- Fixed automatic next-episode playback after mpv reaches EOF by keeping the warm mpv handoff protected and emitting Jellyfin Web's stopped player event with ended stop details.
- Fixed mpv `q`/window-close handling to stop only the current file, keep the warm mpv process alive, and restart the idle process if it exits unexpectedly while the app is running.
- Fixed app shutdown so the controller waits for the warm external `mpv.exe` process to quit or be killed before the app exits.
- Fixed Jellyfin Web playstate synchronization after mpv-driven `q`, `w`, and EOF stops by preserving final player state until Jellyfin handles the stopped event.
- Fixed the external-player backdrop/white-background layering by keeping the synthetic player backdrop above Jellyfin's page background while placing the video OSD above it.
## [0.1.3] - 2026-06-17

### Added

- Added a Client Settings dialog for mpv path browsing, log level, default fullscreen behavior, close behavior, scrollbar visibility, and the mark-watched-next input binding.
- Added Windows auto-update checks with an in-app update toast, download progress, quiet installer launch, and automatic restart into the updated version.
- Added Linux AppImage and macOS DMG packaging scripts and release artifacts to the draft release workflow.

### Changed

- Reduced About and Client Settings dialog copy to keep app-owned surfaces terse.
- Redesigned the About dialog with MediaFlick brand treatment, clearer product copy, metadata grouping, and improved keyboard focus behavior.
- Redesigned the Client Settings dialog with grouped controls, Jellyfin-compatible dark styling, stronger focus states, and clearer save/error feedback.
- Changed draft release automation to build all required platform artifacts before committing and tagging a release.
- Updated draft release workflow actions to `actions/cache@v5` and `actions/checkout@v6` ([#2](https://github.com/phob/mediaflick-desktop/pull/2), [#3](https://github.com/phob/mediaflick-desktop/pull/3), [#5](https://github.com/phob/mediaflick-desktop/pull/5), [#6](https://github.com/phob/mediaflick-desktop/pull/6) by [@renovate](https://github.com/apps/renovate)).
- Updated draft release workflow runners and artifact actions to Ubuntu 24.04, `actions/upload-artifact@v7`, and `actions/download-artifact@v8` ([#7](https://github.com/phob/mediaflick-desktop/pull/7), [#8](https://github.com/phob/mediaflick-desktop/pull/8) by [@renovate](https://github.com/apps/renovate)).
- Updated README rationale and streamlined usage documentation.

### Fixed

- Fixed Client Settings labels sitting above their controls after terse copy removal.
- Fixed packaged macOS CEF startup by resolving bundle resource and framework paths from the app bundle layout.
- Fixed non-Windows CEF compilation by matching platform keyboard event types and normalizing CEF enum IDs.
- Fixed Linux and macOS release builds by compiling the hidden command processor shim only on Windows and making packaging scripts executable.
## [0.1.2] - 2026-06-14

### Added

- Added an About dialog showing the app version, git version, and creator.
- Added WebUI fullscreen toggling from the context menu and F11.

### Changed

- Restyled the About dialog to use a compact dark panel.
- Replaced Jellyfin-logo-based app artwork with original MediaFlick Desktop gradient icon artwork across the app, installer, Linux, macOS, setup screens, and README.
- Updated Windows installer dialogs to show the MediaFlick Desktop logo artwork.
- Rebranded the app, package metadata, documentation, release workflow, and Windows artifacts to MediaFlick Desktop.
- Opened new-window and off-server Jellyfin Web links in the system default browser instead of CEF.

### Fixed

- Fixed a duplicate separator in the Jellyfin Web context menu.

### Removed

- Removed Print and View Source from the Jellyfin Web context menu.
## [0.1.1] - 2026-06-14

### Added

- Added the initial Jellyfin-MPV desktop app that embeds Jellyfin Web in a CEF window while routing direct-play media to an external mpv player.
- Added first-run setup for the Jellyfin server URL and mpv executable path, including a native browse action for selecting `mpv.exe` and persisted settings in `%APPDATA%\jellyfin-mpv\config.json`.
- Added command-line options for launching with a Jellyfin server URL and mpv path.
- Added the JavaScript/Rust Jellyfin bridge that intercepts Jellyfin Web playback, resolves stream playback info, launches mpv, and reports Jellyfin playstate updates.
- Added an external mpv IPC controller with command/event pipes, playback progress observation, pause/seek/stop support, and fullscreen mpv launch behavior.
- Added native Jellyfin Web player-control integration so play/pause, seeking, and playback state can control and reflect external mpv playback.
- Added bidirectional playback-state synchronization from mpv back into Jellyfin Web, including progress, pause state, stop/end handling, and saved resume position updates.
- Added bridge logging and synthetic media-readiness events so intercepted browser playback remains visible and debuggable.
- Added rotating app log files with configurable `--log-level`/`--log-file` options and redacted playback diagnostics.
- Added configurable mpv input bindings in `%APPDATA%\jellyfin-mpv\input.json`, including the default `w` binding to mark the current item watched and start the next queued item.
- Added an **Exit application** action to the Jellyfin Web user menu for cleanly closing the desktop app and external mpv controller.
- Added persistent Jellyfin Web window sizing between launches.
- Added platform application resources, including Windows icons/resources, a macOS app icon and `Info.plist` template, and Linux desktop/metainfo/icon files.
- Added build recipes for debug, release, non-debug run, Windows distribution staging, and Windows installer creation.
- Added Windows release packaging that stages the app with CEF runtime files, locales, and an optional bundled mpv tree.
- Added an Inno Setup installer definition and packaging script for creating `JellyfinMPV-Setup-<version>.exe`.
- Added changelog-driven draft release automation that promotes `CHANGELOG.md` `[Unreleased]` entries into the requested version and creates a draft GitHub release from those notes.
- Added automatic Windows installer and zip artifact builds to the draft release workflow.
- Added Renovate configuration for automated dependency update proposals.
- Added project changelog rules and a `/cl` prompt for auditing unreleased entries before release.
- Added playback regression guard documentation covering the known-good startup/resume behavior.
- Added user-facing README documentation for installation, first launch, usage, mpv configuration, command-line options, local builds, and release packaging.

### Changed

- Reduced playback log noise by keeping frequent mpv position updates (`time-pos`/`playback-time`) out of default debug logs.
- Reorganized the Rust and bridge sources into `app`, `cef`, `jellyfin`, `mpv`, `ui`, and `windows` modules.
- Updated the app to use bundled/default app icons and set the Windows window icon.
- Expanded the README from developer build notes into end-user installation and packaging documentation.

### Fixed

- Fixed resume/startup behavior by waiting for mpv `file-loaded` before seeking to Jellyfin resume positions.
- Fixed mpv handoff URLs by stripping browser-only fragments before sending `loadfile` commands while preserving Jellyfin resume seeks.
- Fixed transient mpv `playback-abort` snapshots so pending loads are not failed before mpv reports `end-file`.
- Fixed Jellyfin Web playback state getting out of sync when mpv stops or reaches the end of an item.
- Fixed packaged CEF startup by wiring subprocess, resource, locale, and Windows GPU runtime settings.
- Fixed watched-state and next-item flow by adding explicit mpv stop handling and a watched-next binding path.
- Fixed watched-next handling to close the current mpv process and let Jellyfin Web's normal autoplay flow decide whether to start the next episode.
- Fixed unwanted Windows console windows from helper script launches by hiding spawned script consoles.
- Fixed app shutdown so the external mpv controller is closed when exiting from the Jellyfin Web UI.
