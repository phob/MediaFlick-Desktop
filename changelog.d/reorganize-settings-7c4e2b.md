### Changed

- Reorganized Settings by user intent into four groups (`Watching`, `Interface`, `Integrations`, and `App`) across nine tabs (`Playback`, `Audio & Subtitles`, `Player & Controls`, `Appearance`, `Home`, `Collections`, `MediaFlick Companion`, `Letterboxd`, and `General`), retiring the catch-all `Viewing` tab while preserving automatic redirects from legacy `/settings/client/*` and `/settings/viewing` URLs.
- Made `Playback`, `Audio & Subtitles`, `Player & Controls`, `Appearance` (`Show scrollbars`), and `General` accessible before sign-in with inline sign-in notices for account-scoped sections, and scoped `Save`, `Discard`, and `Restore defaults` strictly to each tab's owned settings so sibling tabs are never overwritten.
