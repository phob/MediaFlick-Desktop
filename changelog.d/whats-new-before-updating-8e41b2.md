### Added

- **See what's new before you update.** When a newer MediaFlick is available, **Install** opens a dialog with its highlights, and those of any release you skipped. Nothing is installed until you press **Install and restart**. On Linux and macOS, and in the portable Windows version, the dialog opens the download page. A link leads to the full release notes, and a release without highlights can still be installed.
- After an update, MediaFlick shows the new highlights once, unless you already saw them before updating. A fresh install shows nothing. `settings.json` gains a `whats_new_version` field; 0.2.0 to 0.2.2 open the file as usual and drop the field the next time they save.

### Changed

- On Windows, updates of an installed MediaFlick now download in the background. The notice appears when the update is ready to install and waits while something is playing. A finished download is checked against the release's checksum and kept, so choosing **Later** does not download it again.
- A release is published only when its notes hold the highlights the app shows, or say explicitly that it has none.

### Fixed

- The portable Windows version no longer downloads and runs the installer, which left a second, installed copy next to the portable one.
- Downloading an update, or external mpv from the Player settings on Windows, no longer fails when it takes longer than 30 seconds.
