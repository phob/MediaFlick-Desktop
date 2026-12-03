### Changed

- **Remember library filters** now defaults to enabled for new accounts, so each library automatically keeps its own sort order and active filters when switching tabs, visiting Home, or relaunching MediaFlick. Existing `accounts.json` files that explicitly set `rememberFilters: false` (including 0.2.0 profiles) preserve that preference untouched.
- Empty filtered library views now show an inline **Clear filters** button alongside the empty message, and the per-library **Filters** menu includes a subtle status link to **Settings → Viewing**.

### Fixed

- Switching rapidly between libraries no longer flashes stale filters while filter changes are being saved.
- Browser Back after reopening a remembered library and adding another filter now cleanly undoes the added filter while keeping the previously remembered filters.
- Viewing, editing, or clearing an explicit deep-linked filter (such as a Genre, Studio, or Tag chip on a detail page, or a Home library shelf's **All** link) no longer overwrites a library's saved default filters.
- Signing out, switching accounts, or using **Delete local account data** now clears in-memory Viewing and per-library browsing caches so stale filters never carry over into a new session.
- Opening a bare library route immediately after sign-in now waits for Viewing and remembered browsing preferences to settle before fetching items, avoiding an unfiltered grid flash.
