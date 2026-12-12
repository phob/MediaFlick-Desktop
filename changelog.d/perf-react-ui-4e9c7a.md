### Changed

- Home now mounts above-the-fold shelves first and reveals below-the-fold shelves atomically as you scroll or in idle frames while lazy-loading off-screen artwork, keeping already-revealed shelves and keyboard focus intact when shelves update.
- Technical badges, ratings, and card navigation updates during scrolling now update only the affected cards instead of re-rendering every visible card on the page.
- Library browsing now prefetches adjacent pages while scrolling, resets page offsets cleanly on sort or filter changes, loads filter menu options when you interact with the Filters menu, and virtualizes Jellyfin collection grids.
- Library sync updates keep directly updated item details fresh while preserving cached parent series details, and item detail, search, calendar, and collection views skip unnecessary children and Seerr status requests.
