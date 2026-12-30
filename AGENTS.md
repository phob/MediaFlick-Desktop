# MediaFlick Desktop

Desktop-only Jellyfin client (Windows, macOS, Linux). Read on demand: `README.md` (product), `BUILDING.md` (toolchains/packaging), `plugin/README.md` (Companion), `docs/adr/` (architecture decisions—read before changing players, video composition, mpv control/resume, Companion boundary, durable formats, or Linux libmpv; update ADRs when reversing a decision), `docs/releasing.md` (changelog & releases).

## Product & target invariants

- **macOS is an untested alpha** (GitHub arm64 VM without GPU, external mpv, software video). Never claim a macOS path works without real-Mac evidence; otherwise report macOS runtime verification as outstanding.
- **Segment skip:** `Never` still shows the Skip button (only disables auto-skip); `Don't show` hides that segment type.
- **Linux playback** targets Vulkan rendering and NVDEC hardware decoding.
- **Minimum Jellyfin versions:** Desktop `10.11.0` (`src/jellyfin/version.rs`), Companion `12.0.0` (`src/companion/mod.rs`).

## Architecture & boundaries

- `src/` owns the native app, CEF shell, persistence, Jellyfin client, playback policy, and player adapters. Keep policy in domain modules (e.g. `src/playback/segments.rs`) and protocol details in adapters.
- `ui/` owns the embedded React interface and talks only to `src/shell/cef/api/` (never Jellyfin or provider services directly). Settings shelves must use `SettingsSaveBar`, `SettingsDraftGuard`, and draft hooks (Save, Reset, Discard—no immediate save).
- **Keep `ui/src/locales/en.json` stable; volunteers translate it.** Change existing English text only when it is wrong or the feature changes, never to polish wording.
- **When the meaning of an English text changes, give it a new key and remove the old one.** Reusing the key keeps showing the outdated translation; a new key falls back to English until it is translated. Fixes that keep the meaning, such as typos, keep their key.
- `plugin/` (Jellyfin Companion) owns admin credentials and fixed-origin calls to Seerr, Sonarr, Radarr, MDBList, and TMDB. Never expose service URLs, API keys, bearer tokens, or a generic proxy to Desktop.
- **Companion features live in `companion/features.json`** (`just companion-features` regenerates the code). A released feature never changes its meaning or its entry: a changed one gets a new id, and the Companion keeps serving the old one ([ADR 0031](docs/adr/0031-one-companion-feature-list.md)).
- **Companion answers only grow.** Installed apps read them, so a released answer may gain a field but never loses, renames or redefines one; those marked `exact` in `companion/requests.json` gain none. A new route or feature adds its request there ([ADR 0033](docs/adr/0033-companion-answers-stay-readable.md)).
- **Oldest supported Companion: `minimum` in the same file.** Never raise it unless the operator asks. That is one change with its row in [ADR 0032](docs/adr/0032-oldest-supported-companion.md); an older Companion has all features off, and the app says it is too old.
- Carry contract changes across every affected boundary in the same PR (Rust `wire_types!`, `just wire-types`, UI callers/tests, Companion models/fixtures). Shared media features must cover both Movies and Series.
- In Rust, release lock guards before networking, callbacks, logging, sleeps, or unrelated work. Do not edit generated outputs (`build/`, `dist/`, `ui/dist/`, `plugin/bin/`, `plugin/obj/`).
- `build.rs` embeds the UI bundle; pass `MEDIAFLICK_DESKTOP_SKIP_UI_BUILD=1` only when a current bundle exists and integrated bundle verification isn't needed.

## Playback invariants (built-in libmpv & external mpv)

Preserve these known-good resume rules unless real Jellyfin session logs justify changing them (exercise both runtimes when shared behavior changes; keep tokens in auth headers and sanitized logs):

- Keep one persistent mpv IPC command writer during playback; never clone event-pipe writes or reopen a Windows pipe per command.
- Apply resume after `file-loaded` (never mpv `loadfile` `start` or URL `#t=`).
- Hold reported Jellyfin position until the delayed startup seek reaches its target range; never send startup `pause=false` to compensate for load timing.

## Persistence & compatibility

- `library.db` shipped at schema 23 in 0.2.0 and must never destroy user data: bump `SCHEMA_VERSION`, append expand-only steps to `MIGRATIONS` (`src/library/db/migrate.rs`), never edit/reorder/remove shipped steps, and never rename/drop/tighten columns older releases use. Table rebuilds or data drops/rewrites (including caches) require operator approval in a dedicated PR stating user cost.
- Newer code must accept rows written by older releases (defaulted/stale columns, triggers for derived columns, server+user keys on new account-scoped tables). Migrations run in one transaction with `foreign_key_check` + `quick_check`; on failure leave `library.db` untouched and keep services down (never recreate). Prove against `fixtures/library-db/released/` and `just upgrade-e2e-0-2-0`.
- User intent files (`settings.json`, `accounts.json`, `collections.json`, `playback-preferences.json`, `reader.json`, posters) must carry over from 0.1.6+ via atomic save/backup/account-isolation paths (`upgrade-0-1-6` / `upgrade-0-2-0`). Add JSON fields with `#[serde(default)]` without bumping `version`; bump `version` only when an existing field changes shape/meaning, and note older-release impact in the changelog.
- `custom-art/` is exclusively for `collections.json` `customPosterId` files (0.2.0 sweeps unknown files after 7 days); put new upload kinds in their own directory.
- Reject unsupported newer durable formats untouched; never remove input validation, request bounds, fixed-host checks, path containment, cancellation, or secret redaction.

## Verification & PR rules

All static, lint, wire-type, comment/file-size/clone/UI ratchet, fixture, and release checks are enforced by the commands below (`just check-pr` runs all PR checks on Linux/macOS). Do not relax lint/ratchet/analyzer settings or weaken/skip failing tests unless asked.

| Affected area | Local checks |
| --- | --- |
| Rust / Cargo | `just rust-quality`, `just test` |
| UI | `pnpm --dir ui lint`, `pnpm --dir ui knip`, `pnpm --dir ui test`, `pnpm --dir ui build`, `python3 scripts/ci/check_ui_ratchet.py origin/main` |
| Companion features | `python3 scripts/ci/companion_features.py check origin/main` |
| Companion | `just plugin-test`, `just companion-answers`, `just plugin` (run `just plugin-deploy` as final step for deployable changes) |
| Verify feature map | `python3 scripts/ci/check_feature_map.py` |
| Any edits | `git diff --check` |

- Run the `verify-mediaflick` drives matching the changed behavior (see `.claude/skills/verify-mediaflick/features/README.md`); new drives/checks need a recorded negative control (`just verify <drive> --negative-control NAME`).
- Bug fixes start with a failing reproducing test. Isolated tests are only for pure domain logic with independent expected values (never mirroring implementation).
- Changes to `src/`, `ui/src/`, or `plugin/` need a `changelog.d/` fragment (see `docs/releasing.md`). One request = one PR unless asked to split.
