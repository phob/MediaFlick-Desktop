### Changed

- Faster application startup by overlapping Linux built-in player helper warmup, desktop identity registration, and player version detection with browser initialization instead of blocking window creation or initial data loading.
- Split the embedded desktop interface into route-level chunks loaded on demand, with a smaller initial entry bundle, content-hashed immutable cache headers on UI assets, and a vector app icon while keeping upgrades immediately fresh.
- Reduced startup overhead when loading saved settings and opening Home while preserving settings recovery and Player settings version reporting.
