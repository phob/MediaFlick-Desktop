# Building MediaFlick Desktop

Building is mainly intended for developers and advanced users.

## Requirements

- Rust toolchain
- `just`
- CMake and Ninja, required by `cef-dll-sys`
- Shared CEF and Cargo build caches. By default, `just` places `CEF_PATH` and `CARGO_TARGET_DIR` under `%LOCALAPPDATA%/MediaFlick/cache` on Windows and `$XDG_CACHE_HOME/mediaflick` or `~/.cache/mediaflick` elsewhere (`cef` and `cargo-target`), so multiple checkouts and worktrees reuse one copy instead of duplicating builds on disk. Set `CEF_PATH=...` or `CARGO_TARGET_DIR=...` to override them. `just` recipes that build or test with Cargo take turns through a `.mediaflick-cargo-lock` file in `CARGO_TARGET_DIR`, so concurrent worktrees queue instead of overwriting each other's binaries. `just build` (and `just prune-cef`) automatically prunes stale CEF versions, legacy layout folders, and already-extracted archives from `CEF_PATH`.
- Node and pnpm for the embedded React UI.
- The .NET 10 SDK selected by `global.json` for the optional server-side
  Companion plugin, which targets and tests on `net10.0` for Jellyfin 12.

## Build a local debug app

```sh
just build
```

`just build` and `just release` stage the app with the CEF runtime and its
locales in `build/` (`scripts/stage-app.mjs`):

```text
build/mediaflick-desktop.exe
```

Run it with:

```sh
just run --url http://localhost:8096
```

On Linux, the app registers a fallback desktop entry and icon in the user data
directory (`$XDG_DATA_HOME`, or `~/.local/share`) before opening its window.
This gives direct launches and `just run` the MediaFlick name and icon in the
dock. The fallback does not appear in the application menu and preserves
user-installed or system-installed entries with the same desktop ID.

## Build and test the Companion plugin

The plugin has a separate toolchain and is not part of `cargo build`:

```sh
just plugin-test
just plugin
```

The publish output is written to `plugin/bin/Release/publish`. Maintainers with
access to the configured Tailscale development host can install it and restart
Jellyfin with `just plugin-deploy`.

## Release a version

Merging a PR is what releases a version. `release.toml` at the repository root
names the version `main` is at and the channel it is published on, and a merged
change to it is the release:

0. **Prove the update from the current Latest.** Run the upgrade proofs from
   the Latest release (`0.2.3`, Windows or Linux) and, on Linux, from `0.2.0`
   and `0.1.6`:

   ```sh
   just upgrade-e2e-0-2-3
   just upgrade-e2e-0-2-0 --account https://jellyfin.example.com --profile <a profile 0.2.0 left>
   just linux-appimage && just upgrade-e2e --account https://jellyfin.example.com
   ```

   All must pass. Put each `report.json`'s scenario list in the release PR.
   Once a later version is Latest, add an `upgrade-<version>` proof for it the
   same way. `fixtures/library-db/README.md` says how to make the 0.2.0 profile.
1. **Release PR: publish a prerelease.** After consolidating the fragments, run:

   ```sh
   mkdir -p build
   python3 scripts/prepare-release.py --version 0.2.0 --notes-out build/release-notes.md
   ```

   Commit its changes to `CHANGELOG.md`, `Cargo.toml`, `Cargo.lock`, and
   `release.toml`, which now names `0.2.0` on the `prerelease` channel. A
   `library.db` schema counts as released with its first prerelease, so if
   `SCHEMA_VERSION` (`src/library/db/migrate.rs`) has no
   `fixtures/library-db/released/schema-<N>.sql` yet, freeze it in this PR as
   `fixtures/library-db/README.md` says: `--transition` and `--check` refuse a
   release without it. When the
   PR merges, the **Release** workflow runs **Build Release**: it builds every
   package, then tags the merged commit and publishes a GitHub prerelease with
   the changelog section as its notes. The in-app updater and flick.media follow
   GitHub's Latest release, so they do not offer a prerelease.
2. **Latest PR: make it Latest.** Change only `channel` to `"latest"` in
   `release.toml` and merge. The **Release** workflow marks the published
   prerelease as Latest without rebuilding it. It fails if that version has no
   published prerelease.

To test a version before it ships, publish release candidates first. Each
candidate is a release PR as in step 1, with `--version 0.2.3-rc.1`, then
`0.2.3-rc.2` after the next fixes, and so on. Every candidate is its own
immutable `v0.2.3-rc.N` tag and GitHub prerelease, and its changelog section
lists only what `[Unreleased]` gained since the previous candidate, so a
candidate needs at least one new entry. A candidate never becomes Latest.
Once the last candidate holds, a release PR with `--version 0.2.3` folds every
`[0.2.3-rc.N]` section, oldest first, and any new `[Unreleased]` entries into
one `[0.2.3]` section, merging matching `###` subsections and removing the
candidate sections. It works even when nothing changed after the last
candidate. That PR builds and publishes `v0.2.3` as a prerelease from the final
commit, and the Latest PR in step 2 then promotes it. The in-app updater ranks
versions by SemVer, so a computer running `0.2.3-rc.N` is offered `0.2.3` once
it is Latest, and never an older release.

The PR checks run `prepare-release.py --transition origin/main` on the merged
result. `release.toml` must name the version in `Cargo.toml`, versions only move
forward by SemVer precedence (`0.2.2` < `0.2.3-rc.1` < `0.2.3-rc.2` < `0.2.3`),
a new version, candidate or final, starts on the `prerelease` channel with its
changelog section and its frozen `library.db` schema, only a final `X.Y.Z`
version already published as a prerelease becomes Latest, and a Latest version
cannot become a prerelease again. A merge that leaves `release.toml` unchanged
releases nothing.

The Windows package bundles the libmpv that the **Windows libmpv** workflow
stored for the current recipe ([details](distribution/libmpv/windows/README.md#the-stored-build-that-releases-use)).
The macOS tests run nightly in the **macOS** workflow, not on pull requests or
`main`, and again in the release job that builds the arm64 DMG.

When a platform build fails, nothing is tagged or published. Rerun the failed
jobs, which is also the way out when GitHub had no macOS runner free, or merge
the fix and run **Build Release** in GitHub Actions on `main` with the same
version. A run by hand stops within a minute unless `main` holds that
release and `release.toml` names it as a prerelease.

For a disposable packaged test build, run **Build Release** in GitHub Actions
on the desired branch with a prerelease version such as `0.2.0-test.1` and
`test_draft` enabled. This uses the normal platform builds and smoke tests,
then creates a draft marked as a prerelease. It does not commit a release,
push a version tag, or consume `CHANGELOG.md`, `changelog.d/`, or
`release.toml`. The temporary version patch is applied only to the build jobs.
Keep this test release as a draft; its downloads are accessible to repository
maintainers after signing in.

Use the separate **Companion Release** workflow for server packages; see
[Companion release](plugin/README.md#release).

## Build a release app

```sh
just release
```

## Build a Windows release package

Windows packages require the MediaFlick libmpv build. From Linux or WSL, install
the prerequisites in
[`distribution/libmpv/windows/README.md`](distribution/libmpv/windows/README.md), then
build the runtime and its corresponding-source archive:

```sh
bash distribution/libmpv/windows/build.sh
```

Then stage a Windows release payload with the app, CEF runtime, locales, and
`libmpv-2.dll`:

```powershell
just windows-dist
```

The staged payload is created in:

```text
dist/windows/MediaFlickDesktop/
```

The source archive under `build/libmpv-windows-x64/` must be published beside
the installer and zip. Linux AppImages bundle their own Linux libmpv runtime;
macOS continues to use external system mpv.

## Build the Windows installer

Install Inno Setup 6, then run:

```powershell
$env:ISCC = "C:\path\to\ISCC.exe" # optional if ISCC.exe is on PATH
just windows-installer
```

The installer is created in:

```text
dist/windows/MediaFlickDesktop-Setup-<version>.exe
```

## Build Linux and macOS release packages

Linux AppImages are built on Ubuntu 26.04 (`glibc 2.43`, [ADR 0023](docs/adr/0023-ubuntu-26-04-linux-appimage-baseline.md)) and include a dedicated unpatched libmpv 0.42.0 runtime without DVD, Lua, or
VapourSynth support. For unpackaged Linux developer builds, install mpv 0.41 or
newer with client API major 2, gpu-next, and X11 Vulkan/EGL backends (the runtime
SONAME is `libmpv.so.2`), plus working X11 and Vulkan or EGL/OpenGL drivers, using
your distribution's package manager. MediaFlick
loads it dynamically, so headers and link-time libmpv configuration are not required. Built-in player
is the Linux default; without a usable libmpv, select External mpv in Settings → Player. Wayland sessions compose natively via `waylandvk`/`waylandegl` ([ADR 0018](docs/adr/0018-native-wayland-zero-copy-composition.md)) and fall back to X11/XWayland ([ADR 0002](docs/adr/0002-native-video-composition.md)) when required Wayland protocols are absent or `MEDIAFLICK_FORCE_X11=1` is set.

An opt-in runtime test can load a local video through libmpv and its IPC server:

```sh
CEF_PATH="$(just --evaluate CEF_PATH)" \
CARGO_TARGET_DIR="$(just --evaluate CARGO_TARGET_DIR)" \
MEDIAFLICK_DESKTOP_LIBMPV_PATH=/path/to/libmpv.so.2 \
MEDIAFLICK_DESKTOP_LIBMPV_MEDIA_PATH=/path/to/test-video.mkv \
cargo test configured_library_initializes_its_ipc_server -- --ignored
```

The desktop-registration integration test checks icon/name lookup and launcher
execution through GIO in an isolated user data directory. It needs
`desktop-file-validate` and `/usr/bin/python3` with PyGObject, but no display:
The native gpu-next test checks actual displayed pixels while idle and paused,
including transparency, frame ownership, and resizing from browser raster pixels
to X11 coordinates. Test Vulkan under Xvfb, then force a missing Vulkan driver
to verify the OpenGL fallback:

```sh
CEF_PATH="$(just --evaluate CEF_PATH)" \
CARGO_TARGET_DIR="$(just --evaluate CARGO_TARGET_DIR)" \
cargo test desktop_shell_resolves_and_launches_registered_identity -- --ignored
MEDIAFLICK_DESKTOP_LIBMPV_PATH="$PWD/build/libmpv-linux-x86_64/lib/libmpv.so.2" \
MEDIAFLICK_DESKTOP_EXPECT_GPU_CONTEXT=x11vk \
xvfb-run -a cargo test configured_gpu_next_composes -- --ignored --nocapture

CEF_PATH="$(just --evaluate CEF_PATH)" \
CARGO_TARGET_DIR="$(just --evaluate CARGO_TARGET_DIR)" \
MEDIAFLICK_DESKTOP_LIBMPV_PATH="$PWD/build/libmpv-linux-x86_64/lib/libmpv.so.2" \
MEDIAFLICK_DESKTOP_EXPECT_GPU_CONTEXT=x11egl \
VK_DRIVER_FILES=/nonexistent VK_ICD_FILENAMES=/nonexistent \
xvfb-run -a cargo test configured_gpu_next_composes -- --ignored --nocapture
```

The Linux browser-focus regression test uses an isolated X11 display and does
not require a Jellyfin account or media file. With Xvfb installed:

```sh
CEF_PATH="$(just --evaluate CEF_PATH)" \
CARGO_TARGET_DIR="$(just --evaluate CARGO_TARGET_DIR)" \
xvfb-run -a cargo test internal_focus_transfers_and_grabs_keep_browser_focus -- --ignored
```

Linux AppImage packaging builds the dedicated Linux libmpv runtime first.
Install its build dependencies and enable source repositories as described in
[`distribution/libmpv/linux/README.md`](distribution/libmpv/linux/README.md).
Packaging also requires `appimagetool` or network access so the script can download it:

```sh
just linux-appimage
```

Publish `dist/linux/mediaflick-libmpv-linux-<arch>-sources.tar.zst` beside the
AppImage. To rebuild only libmpv, use `just libmpv`. To package the release
app that `just release` already staged in `build/`, run
`bash distribution/linux/build-appimage.sh`.

macOS DMG packaging creates an ad-hoc signed, unnotarized `.app` bundle. macOS
is an untested alpha; see [README.md](README.md#macos-untested-alpha).

```sh
just macos-dmg
```

Packages are written to `dist/windows/`, `dist/linux/`, or `dist/macos/`.
