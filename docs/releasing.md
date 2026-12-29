# Changelog and Releases

Detailed changelog and release procedure moved out of `AGENTS.md` (read on demand).

## Changelog fragments

- Every code, behavior, packaging, build, release-automation, or user-facing documentation change needs a Markdown fragment under `changelog.d/`, committed with the change (enforced by `scripts/ci/check_changelog_fragment.py`; only the `no-changelog` PR label waives it).
- Write or refresh the fragment last, from the end-to-end evidence. Use a descriptive filename with a random suffix (e.g., `fix-playback-resume-a7c92e.md`); no PR number or shared index.
- Use concise, user-facing entries under `###` headings: `Breaking Changes`, `Added`, `Changed`, `Fixed`, or `Removed`.
- Keep `CHANGELOG.md` `[Unreleased]` as the baseline; regular PRs add fragments instead of editing `CHANGELOG.md`.

## Cutting a release

1. Consolidate merged fragments into `CHANGELOG.md` `[Unreleased]` in a release-notes PR, preserving relevant baseline entries, merging overlaps, removing superseded notes, and deleting consumed fragments.
2. Run `python3 scripts/prepare-release.py --version <version> --notes-out <file>` and commit `CHANGELOG.md`, `Cargo.toml`, `Cargo.lock`, and `release.toml`. Never edit already-released sections unless explicitly requested.
3. Release candidates (`X.Y.Z-rc.N`) stay on `prerelease` with only entries since the prior candidate; the final `--version X.Y.Z` folds all `[X.Y.Z-rc.N]` sections into `[X.Y.Z]`. Open candidate or release PRs only when asked.
4. Merging a `release.toml` change IS the release:
   - Moving `release.toml` to a new version on `prerelease` builds, tags, and publishes a GitHub prerelease (not offered to updater or `flick.media`).
   - A later PR changing only `channel` to `"latest"` promotes the prerelease to Latest without rebuilding.
   - `scripts/prepare-release.py --transition` enforces valid SemVer transitions and frozen `library.db` fixtures.
5. Workflows: `.github/workflows/release.yml` (driven by `release.toml`), `.github/workflows/draft-release.yml` (manual retry or `test_draft`), `.github/workflows/plugin-release.yml` (Companion releases). Do not duplicate or bypass them.

