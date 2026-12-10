### Changed

- Local app requests (library browsing, status, settings, player controls, and cached artwork) now run on a dedicated async lane in the embedded browser scheme handler so bursts of remote metadata or uncached artwork fetches no longer stall local navigation or playback controls.
- Collection provider artwork now uses the local artwork cache with single-flight request deduplication, a bounded in-memory artwork cache, and background disk persistence and pruning so repeat loads avoid redundant network traffic and cache-pruning pauses.
- Shared HTTP keep-alive pools, concurrent session read locking, and parallel Jellyfin metadata fetches reduce connection churn and round-trip latency across library grids, item detail pages, trailers, Jellyfin collections, books, and background library sync.
