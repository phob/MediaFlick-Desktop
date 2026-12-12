### Fixed

- Prevented playback state flushes from returning early when a failed playback-stop save restores earlier session updates ahead of another pending session's updates, ensuring all queued playback progress is persisted before flushing completes.
