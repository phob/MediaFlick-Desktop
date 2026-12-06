### Breaking Changes

- Linux AppImage releases now build on Ubuntu 26.04 (`glibc 2.43`) instead of Ubuntu 24.04 (`glibc 2.39`), raising the minimum supported Linux host baseline (`glibc >= 2.43`, `libwayland-client >= 1.23`), so older distributions such as Ubuntu 24.04, Debian 12, Debian 13 (`glibc 2.41`), Fedora 43 (`glibc 2.42`), Linux Mint 22, and Pop!_OS 24.04 are no longer supported by the AppImage.

### Changed

- Updated bundled `libmpv` builds on Linux and Windows to `mpv v0.42.0` and `libplacebo v7.387.0` (keeping `FFmpeg n8.0.1` and `-Dlibcurl=disabled`), building unpatched on Ubuntu 26.04 against system Vulkan 1.4, Wayland 1.24, and `wayland-protocols` 1.47 with zero MediaFlick source patches. Verified end to end on Linux across `gpu-next` `x11vk`/`x11egl`, `playback`, `segments`, Fedora-layout `bwrap` HTTPS CA bundle isolation, and live Wayland (`gpu-next` `waylandvk` + `dmabuf` + `vaapi` playback); Windows cross-compiled `libmpv-2.dll` is statically verified with native Windows runtime verification still pending.
- Built-in `libmpv` players now verify Jellyfin HTTPS stream certificates (`tls-verify=yes`; previously unverified because neither `mpv 0.41.0` nor bundled `mpv 0.42.0` with `-Dlibcurl=disabled` and `FFmpeg n8.0.1` / `libavformat` 62 verified stream certificates by default): Linux probes `SSL_CERT_FILE` then standard distribution CA bundle paths (`tls-ca-file`) across Debian/Ubuntu, Fedora/Bazzite/Nobara (on Fedora 44+ bases), openSUSE, Arch, and Alpine; Windows validates against the Windows certificate store via FFmpeg's Schannel backend with chain revocation checking (`SCH_CRED_REVOCATION_CHECK_CHAIN`, without ignore-offline/ignore-no-revocation flags; native Windows runtime verification pending on `pho-pc`); and the shared `tls-verify=yes` setting also applies to macOS built-in `libmpv` (`src/players/mod.rs`, untested alpha).

### Fixed

- Filtered invalid `wp_viewport` dimensions and non-video surface viewports in the Linux Wayland bridge so players calling `wp_viewport.set_destination(0, 0)` before initial configure no longer disconnect the app window with a compositor protocol error.
- Prevented stale pre-seek `playback-restart` events during delayed startup resume seeks from marking startup seeks as native user skips inside an **Ask me** skip segment.
- Seeded initial `chapter-list` state from `mpv` on file load when missing — deferred until after playback start and immediate external subtitle loading — so media files with zero embedded chapters still receive Jellyfin segment chapter markers.
