# 0023. Linux AppImage builds unpatched libmpv 0.42.0 on Ubuntu 26.04 (glibc 2.43)

Status: Accepted (2026-12-06). Decided in #508. Supersedes
[0006](0006-linux-libmpv-runtime-baseline.md).

## Context

`mpv v0.42.0` and `libplacebo v7.387.0` raise their Linux build-time floor above
what Ubuntu 24.04 ships natively (`libwayland-dev` 1.22.0, `wayland-protocols`
1.34, and older Vulkan headers). Carrying build-time `Vulkan-Headers`,
`wayland-scanner`, `wayland-protocols`, and `mpv-wayland-compat.patch` shims
on Ubuntu 24.04 added recipe complexity and diverged from upstream `mpv` and
`libplacebo`.

Meanwhile, [ADR 0006](0006-linux-libmpv-runtime-baseline.md)'s runtime
boundaries (keeping Vulkan, OpenGL, VA-API, and NVDEC GPU playback while leaving
libc, GPU drivers, the Vulkan loader, Wayland client, audio daemons, and
optional NVIDIA `libcuda`/`libnvcuvid` on the host) and GPL/LGPL licensing
split remain the right architecture for Linux AppImages.

## Decision

Move the Linux AppImage and bundled `libmpv` release runner and supported host
baseline from `ubuntu-24.04` (`glibc 2.39`) to `ubuntu-26.04` (`glibc 2.43`,
which Renovate leaves pinned via `.github/renovate.json`, with `ubuntu-26.04`
configured in `.github/actionlint.yaml` until `actionlint` includes it as a
built-in label). Build `mpv v0.42.0`, `libplacebo v7.387.0`, and `FFmpeg n8.0.1`
unpatched with zero MediaFlick source patches against Ubuntu 26.04's native
Vulkan 1.4 (`libvulkan-dev` `1.4.341`), Wayland 1.24 (`libwayland-dev` /
`wayland-scanner` `1.24.0`), and `wayland-protocols` `1.47` packages, keeping all
ADR 0006 GPU paths, `-Dlibcurl=disabled`, and host-driver boundaries. Keep
`build-libmpv-windows` on `ubuntu-24.04` for its independent MinGW cross-build.

## Rejected alternatives

- Keeping the `ubuntu-24.04` baseline with bundled `Vulkan-Headers`, pinned
  `wayland` / `wayland-protocols`, and `mpv-wayland-compat.patch`: superseded by
  operator decision so MediaFlick ships unpatched upstream `mpv` and
  `libplacebo` and avoids carrying custom Wayland compatibility patches.
- Switching `build-linux` to unpinned `ubuntu-latest`: hides accidental glibc
  and host-library floor jumps whenever GitHub rotates runner images.
- Dropping Vulkan or Wayland features from `libmpv`: rejected for the same
  reason as ADR 0006, because Linux playback requires Vulkan/Wayland `gpu-next`
  and hardware decoding.

## Consequences

- Minimum supported Linux host baseline for AppImage releases moves up from
  Ubuntu 24.04 (`glibc 2.39`, `libwayland-client` 1.22) to Ubuntu 26.04
  (`glibc >= 2.43`, `libwayland-client >= 1.23`), dropping compatibility with
  older distributions such as Ubuntu 24.04, Debian 12, Debian 13
  (`glibc 2.41`), Fedora 43 (`glibc 2.42`), Linux Mint 22, and Pop!_OS 24.04
  (Fedora/Bazzite/Nobara hosts require Fedora 44+ bases for the AppImage,
  where MediaFlick's Fedora CA-bundle lookup applies).
- The `build-linux` cache key moves to `libmpv-linux-x86_64-ubuntu-26.04-...`
  (invalidating old Ubuntu 24.04 caches), and corresponding-source archives
  (`mediaflick-libmpv-linux-<arch>-sources.tar.zst`) now record Ubuntu 26.04
  source packages with `MediaFlick source patches: none`.
- The pinned `.github/actionlint.yaml` entry for `ubuntu-26.04` can be removed
  once upstream `actionlint` adds `ubuntu-26.04` to its built-in runner labels.
