# Changelog and Releases

Detailed changelog and release procedure moved out of `AGENTS.md` (read on demand).

## Changelog fragments

- Every code, behavior, packaging, build, release-automation, or user-facing documentation change needs a Markdown fragment under `changelog.d/`, committed with the change (enforced by `scripts/ci/check_changelog_fragment.py`; only the `no-changelog` PR label waives it).
- Write or refresh the fragment last, from the end-to-end evidence. Use a descriptive filename with a random suffix (e.g., `fix-playback-resume-a7c92e.md`); no PR number or shared index.
- Use concise, user-facing entries under `###` headings: `Breaking Changes`, `Added`, `Changed`, `Fixed`, or `Removed`.
- Keep `CHANGELOG.md` `[Unreleased]` as the baseline; regular PRs add fragments instead of editing `CHANGELOG.md`.

## Cutting a release

1. Consolidate merged fragments into `CHANGELOG.md` `[Unreleased]` in a release-notes PR, preserving relevant baseline entries, merging overlaps, removing superseded notes, and deleting consumed fragments. Draft the release's `### Highlights` there ([below](#release-highlights)). `scripts/prepare-release.py` refuses a Desktop release while any `changelog.d/*.md` fragment remains.
2. Run `python3 scripts/prepare-release.py --version <version> --notes-out <file>` and commit `CHANGELOG.md`, `Cargo.toml`, `Cargo.lock`, and `release.toml`. Never edit already-released sections unless explicitly requested.
3. Between releases (while `release.toml` is unchanged), `Cargo.toml` and `Cargo.lock` may either match `release.toml` or hold a newer `<next>-dev` version (such as `0.3.0-dev`, which sorts after `0.2.3` and before `0.3.0-rc.1` / `0.3.0`). Both files must always stay in sync; cutting or promoting a release still requires `Cargo.toml == Cargo.lock == release.toml` with a valid `X.Y.Z` or `X.Y.Z-rc.N` version.
4. Release candidates (`X.Y.Z-rc.N`) stay on `prerelease` with only entries since the prior candidate; the final `--version X.Y.Z` folds all `[X.Y.Z-rc.N]` sections into `[X.Y.Z]`. Open candidate or release PRs only when asked.
5. Merging a `release.toml` change IS the release:
   - Moving `release.toml` to a new version on `prerelease` builds, tags, and publishes a GitHub prerelease (not offered to updater or `flick.media`).
   - A later PR changing only `channel` to `"latest"` promotes the prerelease to Latest without rebuilding.
   - `scripts/prepare-release.py --transition` enforces valid SemVer transitions, empty `changelog.d/`, and frozen `library.db` fixtures.
6. A Desktop release needs its Companion published first: `prepare-release.py` refuses one while `companion/features.json` holds a feature of a Companion that is not in `website/public/companion/manifest.json`.
7. Before either release, real apps run against real Companions ([ADR 0034](adr/0034-companion-answers-stay-readable.md)). The `CI` check of a Desktop release pull request runs the `desktop` side (`prerelease -> latest` promotions skip it), and **Companion Release** runs the `companion` side before it drafts. Run it earlier with `just companion-compatibility` or the **Companion compatibility** workflow.
8. Workflows: `.github/workflows/release.yml` (driven by `release.toml`), `.github/workflows/draft-release.yml` (manual retry or `test_draft`), `.github/workflows/plugin-release.yml` (Companion releases). Do not duplicate or bypass them.

## Release highlights

The highlights are what people read in the app before they install an update, and
once after it. Every installed copy since 0.2.3 reads them from the published
release notes, so the place and format below never change
([ADR 0029](adr/0029-release-highlights-are-a-fixed-section.md)).

1. After consolidating the fragments into `[Unreleased]`, the agent preparing the
   release writes `### Highlights` above the other subsections, from the entries
   below it. The operator approves them by merging the release PR. No workflow
   calls a model.
2. Run `python3 scripts/prepare-release.py --version <version> --notes-out <file>`.
   It refuses a release whose highlights are missing, empty or not readable by
   the app, and so do the release PR's checks and the release workflow. A
   published release that only becomes Latest, an ordinary PR and a test draft
   need none.
3. A release candidate is a release too: it needs its own highlights or the marker.
   The final version takes the highlights in `[Unreleased]` when there are any, and
   otherwise those of all its candidates, with the newest wording of each. Reduce
   them to seven when there are more.

```markdown
### Highlights

- **AI Discovery.** Describe what you feel like watching and get matching movies and series.
- **End time.** See when a movie or episode would end before you press Play.
```

What to write:

- At most seven, most important first. Seven is a ceiling: stop when nothing
  else qualifies.
- Something qualifies when people can do what they could not do before, when a
  limitation they hit in normal use is gone, or when a common task takes clearly
  less time. Judge the outcome, not the size of the change. A new setting or one
  more edge case is not enough.
- A fix gets its own line only when people lost work or could not finish a main
  task. Skip internal work, tests, documentation and dependency updates.
- A short name as people see it in the app, then one sentence of at most 20 words
  that says what they can do or what now works. No protocol or implementation
  details, PR numbers, hype or em dashes.
- Plain text only: a name of up to 60 characters, a sentence of up to 240, and no
  Markdown, links or HTML inside either.

For a release that has nothing to highlight, write the marker instead of
entries. It is a decision for the release PR, never a default, and the app does
not show it:

```markdown
### Highlights

<!-- no highlights -->
```

`fixtures/release-notes/highlights.json` holds the examples both the check and
the app are tested against. Add a case there before changing either.

## After 0.2.3

0.2.3 was released from its own branch
([ADR 0030](adr/0030-release-0-2-3-from-its-own-branch.md)), so `release.toml` on
`main` stays at 0.2.2 until the next release PR, while `Cargo.toml` and
`Cargo.lock` hold `0.3.0-dev` so development builds on `main` never look older
than `0.2.3`.
