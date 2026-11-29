### Fixed

- On GNOME under native Wayland, the MediaFlick window now has a 38 px title bar in the app's dark theme with Minimize, Maximize/Restore and Close (Close follows the app's close setting). It can be dragged to move the window, double-clicked to maximize or restore, right-clicked for the window menu, and the window resizes from its top, sides and bottom. The title bar hides in fullscreen and comes back afterwards, and the saved window size stays the full window size.
- On Wayland desktops that provide their own window title bars, MediaFlick keeps that title bar and does not draw a second one.
- GNOME now matches the native Wayland window to MediaFlick's installed launcher and icon.
