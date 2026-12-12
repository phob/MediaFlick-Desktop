### Changed

- Made in-playback controls (pause, resume, seek, and volume) update the player bar immediately without waiting for the progress update interval or issuing redundant player-state refetches.
- Sped up audiobook playback startup and cold player launch by avoiding duplicate server item fetches, pipelining player startup commands, and cutting unnecessary player status traffic.
- Reduced Linux X11 built-in player overlay overhead by sharing frame memory with dirty-region updates on a dedicated presentation thread.
- Offloaded background playstate start and progress writes off the player control loop while keeping stop reports durably persisted before returning.
