### Fixed

- On Linux Wayland desktops that leave window decorations to the app, such as GNOME, the MediaFlick window now has its own title bar in the app's dark theme: Minimize, Maximize/Restore and Close buttons (Close follows the app's close setting), drag to move, double-click to maximize or restore, right-click for the window menu, and resizing from the top, sides and bottom. It stays sharp at fractional scales and dims when the window loses focus. Desktops that draw their own title bars (KDE, Sway, Hyprland) and fullscreen playback keep the whole window for the app, and the saved window size is still the full window size, so it does not shrink between launches.
- GNOME now matches the native Wayland window to MediaFlick's installed launcher and icon.
