# 0021. The native Wayland host draws its own title bar when the compositor does not

Status: Accepted (2026-11-29). Decided in PR #472.

## Context

[0018](0018-native-wayland-zero-copy-composition.md) made the Linux window on Wayland a host-owned `xdg_toplevel` with `video`, `ui` and `popup` subsurfaces, and asked for server-side decorations through `zxdg_decoration_manager_v1`. GNOME/Mutter does not offer that global, so on GNOME the window had no title bar, no window buttons, no way to move it and no top-edge resize. Mutter expects every Wayland client to decorate itself.

The title bar has to drive `xdg_toplevel.move`, `resize` and `show_window_menu`, which need the serial of the `wl_pointer` event that started them. Those events reach the host thread, not CEF.

Pango and Cairo are on every desktop that runs GNOME, but MediaFlick does not link them. Ubuntu 24.04 ships Pango 1.52 and Cairo 1.18 without `DF_1_NODELETE`; when their last `dlopen` handle is closed they are unloaded, and GLib/Pango thread-exit cleanup then jumps into unmapped code. This crashed CI on Ubuntu 24.04; newer Pango sets `NODELETE` and hid it.

## Decision

- The host stacks a `titlebar` subsurface between `video` and `ui` and moves `video` and `ui` down by 38 logical pixels while it is shown. It is shown only while the compositor has not configured `ServerSide` decorations and the window is not fullscreen; the decoration mode and fullscreen state are applied on each `xdg_surface.configure`, so mode changes at runtime and leaving fullscreen bring it back.
- The window geometry, the saved window bounds and `ConfigureWindow` stay the outer window size. CEF's view and the player helper's `xdg_toplevel.configure` get the content rectangle below the title bar.
- The host renders the title bar itself into `wl_shm` buffers at physical resolution behind a `wp_viewport`, in the app's palette, and handles its pointer input (buttons, move, double-click maximize, window menu, edge resize) without forwarding it to CEF. Close goes through the same `CloseRequested` path as the compositor's close, so the app's close setting applies.
- Title text uses the system Pango/Cairo through `dlopen`, loaded once per process into a static and opened with `RTLD_LAZY | RTLD_LOCAL | RTLD_NODELETE` so no handle drop can unload them. Without Pango/Cairo the host draws the text with a built-in bitmap font.
- The toplevel's app ID is `APP_DESKTOP_ID`, so the compositor matches the window to the installed desktop entry and icon.

## Rejected alternatives

- libdecor or a GTK header bar: adds a runtime dependency (libdecor plugins or GTK) inside the CEF process, draws its own themed frame instead of the app palette, and would need its own surface tree around the `video` and `ui` subsurfaces.
- A title bar drawn by the React UI in CEF: move, resize and window-menu requests need the host's `wl_pointer` serial, so every drag would round-trip through CEF; the title bar would also disappear during the CEF software-paint fallback and while the UI is not yet painted.
- Falling back to the X11/XWayland path on GNOME to get Mutter's decorations: gives up the zero-copy composition [0018](0018-native-wayland-zero-copy-composition.md) chose.
- Linking Pango/Cairo at build time: adds a hard runtime dependency to every Linux build for text that has a bitmap fallback.
- Keeping `dlopen` handles per renderer and closing them on drop: unloads Pango/Cairo releases without `NODELETE` while GLib still holds thread-exit callbacks into them.

## Consequences

- KDE, Sway and other compositors that answer `ServerSide` keep their own title bar; the client-side bar is detached there. This is covered by the mock-compositor protocol tests, not by a live run on those desktops.
- Pango, Cairo and GObject stay mapped for the rest of the process once the title bar first draws text.
- The CEF content is 38 pixels shorter than the window while the bar is shown; anything that sizes CEF or the helper from the window must use the content rectangle.
