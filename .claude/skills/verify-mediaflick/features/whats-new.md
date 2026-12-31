# Update notice and What's new

At startup MediaFlick asks GitHub for its Latest release. An installed copy on Windows, one with the installer's `unins000.exe` next to the app, downloads a newer one in the background, checks its size and SHA-256 and keeps the installer until that update is installed or a newer one replaces it. Then the notice `Update available` appears in the bottom right corner, and stays hidden while a player is active. `Install` opens `What's new in MediaFlick <version>` with the release's highlights, and those of every release skipped since the running version under its number. Only `Install and restart` there starts the installer. Linux, macOS and the portable Windows version download nothing: the notice says `Update`, and the dialog's last button is `Open download page`. A release without readable highlights shows `MediaFlick <version> is available` with the same buttons. A failed download shows `Update failed` with `Try again`.

After an update the same dialog opens once after sign-in with `Got it`, from the changelog built into the app, for the releases whose highlights were not seen before. `whats_new_version` in `settings.json` holds the newest version seen: opening the update dialog, closing this one, or a fresh install records it.

## Sub-features

- `update-notice`: the notice in its states ready, downloading, installing and failed, `Dismiss update notification`, and `Later`, which hides it until the next start. In Settings the save bar moves up above it.
- `update-dialog`: highlights, skipped releases, no highlights, `Full release notes`, the confirmation.
- `after-update`: the one-time dialog.

## How to get to it (user POV)

- Start an app older than GitHub's Latest release and press `Install` or `Update` on the notice.
- Start an updated app and sign in.

## Driving it with ctx (just verify)

The release feed is the real GitHub API unless the app is built with `MEDIAFLICK_DESKTOP_UPDATE_TEST_ORIGIN`, which no release build sets. It names the origin of a local feed (`scripts/release-feed.mjs`) and also lets the app download and run an installer on Linux, as a shell script. On Windows the drive compiles a small `.exe` that records its arguments and puts an empty `unins000.exe` next to the staged app while it plays an installed copy.

- **Update.** `MEDIAFLICK_DESKTOP_UPDATE_TEST_ORIGIN=http://127.0.0.1:47391 just verify update-dialog`. With `--account SERVER` it also plays a film and checks the notice hides. *Proven by `update-dialog` (`01-update-available`, `02-highlights`, `03-no-highlights`, `04-download-failed`, `05-downloading`, `06-download-page`, `07-save-bar-and-notice`, `dialog.json`).*
- **After an update.** `just verify whats-new --seed .claude/skills/verify-mediaflick/seeds/before-highlights` in a checkout whose `CHANGELOG.md` holds highlights for the version in `Cargo.toml`, as a release PR does. Without the seed it is a fresh install and shows nothing. *Proven by `whats-new` (`01-whats-new`, `02-home`, `03-next-start`).*

## Gotchas

- Not driven: the real Windows installer, and the restart after it.
- A drive that starts an updated profile calls `ctx.signedInHome()` instead of waiting for the sidebar: it closes this dialog first when there is one.
- Never press `Full release notes` or `Open download page`: they open the user's default browser on the visible desktop.
