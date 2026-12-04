### Added

- Configurable **Playback episode order** (`Next in order` or `Next unwatched`, default `Next in order`) and **Series Next Up order** (`Next unwatched (Jellyfin default)` or `Next in order`, default `Next unwatched (Jellyfin default)`) under **Settings → Viewing**, saved per account in `accounts.json` and following the Save, Discard, and Restore defaults workflow. Compatibility with older releases: both fields are omitted from `accounts.json` when left at their defaults so MediaFlick `0.2.0` continues to read and save `accounts.json` unchanged; if non-default values are saved, `0.2.0`'s strict `ViewingSettings` parser rejects the unknown fields until reset to defaults.
- Secondary **Next in order: SxEy** button on series detail pages whenever the sequential next (or in-progress rewatch) episode differs from the primary Next Up target, respecting Spoiler protection so unwatched episode titles never leak in button text, `aria-label`, or tooltips.

### Changed

- Series Next Up resolution now falls back to the sequential episode after the most recently played regular episode on fully-watched series when Jellyfin's Next Up list is empty, keeps Season 0 Specials isolated from regular seasons (while still supporting specials-only series), and mirrors local mark-watched timestamps immediately so Series Next Up updates without waiting for a server push.
- Continuous playback, track skips, and OS media controls now honor **Playback episode order**, skipping watched episodes ahead in `Next unwatched` mode while falling back sequentially when all remaining episodes are already watched and never wrapping past a series finale.
