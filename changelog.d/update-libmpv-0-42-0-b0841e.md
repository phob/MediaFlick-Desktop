### Changed

- Updated bundled `libmpv` builds on Linux and Windows to `mpv v0.42.0` and `libplacebo v7.387.0` (keeping `FFmpeg n8.0.1` and `-Dlibcurl=disabled`), bundled with build-time `Vulkan-Headers` 1.4.345, `wayland-protocols` 1.47, and host `wayland-scanner` 1.23.1 while preserving Ubuntu 24.04 Wayland 1.22 runtime ABI compatibility on Linux. Verified end to end on Linux across `gpu-next` `x11vk`/`x11egl`, Fedora-layout `bwrap` HTTPS CA bundle isolation (`playback`), live Wayland (`gpu-next` `waylandvk` + `dmabuf` + `vaapi` playback), and `segments`; Windows cross-compiled `libmpv-2.dll` is statically verified with native Windows runtime verification still pending.

### Fixed

- Explicitly enabled `tls-verify=yes` on Linux (since upstream `mpv 0.42.0` disables `tls-verify` by default unless built with `libcurl` or `libavformat >= 63`, and MediaFlick bundles FFmpeg `n8.0.1` with `libavformat` 62) and probed `SSL_CERT_FILE` followed by standard Linux distribution CA bundle paths for `tls-ca-file` so bundled `libgnutls` verifies HTTPS streams on Fedora/Bazzite/Nobara, openSUSE, Arch, and Alpine as well as Debian/Ubuntu.
- Filtered invalid `wp_viewport` dimensions and non-video surface viewports in the Linux Wayland bridge so players calling `wp_viewport.set_destination(0, 0)` before initial configure no longer disconnect the app window with a compositor protocol error.
- Prevented stale pre-seek `playback-restart` events during delayed startup resume seeks from marking startup seeks as native user skips inside an **Ask me** skip segment.
- Seeded initial `chapter-list` state from `mpv` on file load when missing — deferred until after playback start and immediate external subtitle loading — so media files with zero embedded chapters still receive Jellyfin segment chapter markers.
