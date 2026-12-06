### Changed

- Updated bundled `libmpv` builds on Linux and Windows to `mpv v0.42.0` and `libplacebo v7.387.0` (keeping `FFmpeg n8.0.1` and `-Dlibcurl=disabled`), bundled with build-time `Vulkan-Headers` 1.4.345, `wayland-protocols` 1.47, and host `wayland-scanner` 1.23.1 while preserving Ubuntu 24.04 Wayland 1.22 runtime ABI compatibility on Linux. Verified end to end on Linux (AppImage smoke tests, `gpu-next` `x11vk`/`x11egl` composition, Wayland DMA-BUF/SHM composition, playback, playstate reporting, and segment skipping); Windows cross-compiled `libmpv-2.dll` is statically verified with native Windows runtime verification still pending.

### Fixed

- Filtered invalid `wp_viewport` dimensions and non-video surface viewports in the Linux Wayland bridge so players calling `wp_viewport.set_destination(0, 0)` before initial configure no longer disconnect the app window with a compositor protocol error.
- Prevented stale pre-seek `playback-restart` events during delayed startup resume seeks from marking startup seeks as native user skips inside an **Ask me** skip segment.
- Seeded initial `chapter-list` state from `mpv` on file load when missing so media files with zero embedded chapters still receive Jellyfin segment chapter markers.
