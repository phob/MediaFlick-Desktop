### Changed

- Large libraries browse, filter, and load faster: **In progress** filters, ascending **Release date**, **Community rating**, **Runtime**, and **Date added** sorts, **Date played** movie browsing, Home random picks, collection ownership matching, and franchise lookups now use indexed SQLite query plans instead of scanning the full catalog, and library sync and concurrent reads share a larger SQLite connection and statement cache.
- `library.db` moves to schema 26 by adding four partial indexes only; existing databases upgrade in place without losing data, and going back to MediaFlick 0.2.0 keeps working.
