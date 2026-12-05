### Fixed

- Closing or reconnecting the mpv player on Windows now cancels pending IPC pipe reads cleanly instead of hanging or leaking background threads.
