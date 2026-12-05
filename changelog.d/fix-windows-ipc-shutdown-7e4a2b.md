### Fixed

- Shutting down or disconnecting mpv IPC on Windows now cancels pending pipe reads with `CancelIoEx` instead of hanging or leaking worker threads.
- Resetting a playstate outbox account's retry backoff on wake now updates `next_retry_at` before signaling the worker so pending reports retry immediately.
