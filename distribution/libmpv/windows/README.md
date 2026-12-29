# MediaFlick Windows libmpv build

MediaFlick ships a dedicated 64-bit `libmpv-2.dll` on Windows. It is loaded at
runtime, so users can still select their own external mpv and the app
can report a missing or incompatible bundled library without failing to start.

The build is based on a pinned `mpv-winbuild-cmake` revision plus the adjacent
patch. It produces libmpv without the mpv command-line player, JavaScript,
Vulkan, optical-disc, archive, Rubber Band, or external encoding libraries. It
includes Lua and VapourSynth support for SVP compatibility. VapourSynth itself
is not bundled, so an installed SVP or VapourSynth runtime must provide
`VSScript.dll` and its plugin dependencies. MediaFlick's mpv patch loads that DLL through `LoadLibraryExW` with
`LOAD_LIBRARY_SEARCH_USER_DIRS` (honoring `AddDllDirectory` and `VSSCRIPT_PATH`)
only when the VapourSynth filter starts, which keeps ordinary libmpv
playback working when VapourSynth is not installed. The build disables libcurl
and keeps FFmpeg network playback, Windows Schannel TLS (with MediaFlick enabling
shared `tls-verify=yes` on the built-in player—which also applies to macOS
built-in `libmpv` via `configure_libmpv_options` in `src/players/mpv/runtime.rs`, untested alpha—so Schannel verifies
HTTPS stream certificates against the Windows certificate store using FFmpeg's
`SCH_CRED_REVOCATION_CHECK_CHAIN` without ignore-offline or ignore-no-revocation
flags), D3D11/D3D11VA, OpenGL, libass subtitle rendering, ICC color management,
and common software decoders. The baseline is x86-64 rather than x86-64-v3.

The Direct3D 11 renderer requires libplacebo's own shader compiler even with
Vulkan disabled. The build orders shaderc before libplacebo and explicitly
enables it, so a clean build cannot silently omit shader compilation.

mpv 0.42.0, libplacebo 7.387.0, and FFmpeg 8.0.1 are pinned in the patch.
GPL-only mpv and FFmpeg features are disabled. Every build records the exact
revisions of transitive source repositories, license notices, a DLL checksum,
and a corresponding source archive.

## Build on Linux or WSL

Install the dependencies listed by `mpv-winbuild-cmake`. On Ubuntu those are the
packages in [`ubuntu-packages.txt`](ubuntu-packages.txt). Then run:

```sh
bash distribution/libmpv/windows/build.sh
```

The first build creates its own MinGW-w64/GCC toolchain and can take a while.
The reusable work tree defaults to the user cache at
`$XDG_CACHE_HOME/mediaflick/libmpv-windows-x64` or
`~/.cache/mediaflick/libmpv-windows-x64`; override it with
`MEDIAFLICK_LIBMPV_WORK_DIR`. Runtime and source-compliance artifacts are
written to `build/libmpv-windows-x64` unless an output directory is passed as
the first argument.

## The stored build that releases use

The **Windows libmpv** workflow builds this recipe once, when a change to it
reaches `main`, and stores the DLL, notices and corresponding sources in a
GitHub prerelease named `libmpv-windows-x64-<recipe hash>`. The hash covers
`build.sh`, both patches, `THIRD-PARTY-NOTICES.md` and `ubuntu-packages.txt`.
**Build Release** downloads that build and refuses it unless the workflow signed
its checksums on `main`, every file matches them, and the recipe is the one
being released. If no build is stored for the recipe, as on a branch that
changes it, the release builds libmpv itself. Do not delete the prerelease of the
current recipe; if it is lost, run **Windows libmpv** on `main` to store a new one.

The patches pin mpv, libplacebo, and FFmpeg, but not every library below them.
A stored build keeps the revisions in its `SOURCE-REVISIONS.txt` until the
recipe changes. To pick up newer ones, such as a security fix, raise
`build_revision` in `build.sh`.

Do not publish the DLL without its license notices, `SOURCE-REVISIONS.txt`, and
the generated corresponding-source archive. This is a release-engineering
requirement, not legal advice.

## Verify the packaged renderer on Windows

```powershell
python distribution/libmpv/windows/smoke-test.py dist/windows/MediaFlickDesktop/libmpv-2.dll
```

This initializes the default `gpu-next` renderer, renders generated local video,
and shuts it down in a separate process with a timeout. It uses no user config,
scripts, server, or media. Add `--warp` to exercise Direct3D's software device,
as the Windows installer workflow does on machines without a hardware GPU.
Checking the app's `--version` alone does not initialize the playback runtime.
