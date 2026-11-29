### Changed

- The MediaFlick Companion is now version `0.2.3.0`, so the Companion release ships the Living Library API (`living-library-v1`, unrestricted accounts only) and the typed administrator configuration that `0.2.2.0` lacked. Jellyfin 12.0, 12.2 and 12.4 install it from the catalog, load it after a restart and report `0.2.3`.
- `library.db` schema 25 is frozen in `fixtures/library-db/released/`, so every later build is tested to open a 0.2.2 database at the structure of a fresh install.
