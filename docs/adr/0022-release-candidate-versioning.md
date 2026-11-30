# 0022. Release candidates are `X.Y.Z-rc.N` prereleases ordered by SemVer, rolled up into the final release's notes

Status: Accepted (2026-11-30). Extends the release state machine in [0016](0016-release-packaging-and-verification-harness.md).

## Context

[0016](0016-release-packaging-and-verification-harness.md) ships every new version first as a published prerelease, built and tagged from the merged release PR, and makes it Latest only through a later PR that changes `release.toml`'s channel alone. A version that needs fixes during its prerelease could only move to the next patch number, so the version users finally got never matched the build that was tested, and `release.toml` accepted only `X.Y.Z`.

Released builds compare versions in the in-app updater (`src/maintenance/updater.rs`). Before this record it dropped everything after `-`, so `0.2.3-rc.1` and `0.2.3` compared equal and a computer running the candidate was never offered its final release. Builds already in users' hands keep that comparison; only builds from this change on rank candidates correctly.

## Decision

- `release.toml` accepts `X.Y.Z` and `X.Y.Z-rc.N` with `N >= 1` and no leading zero. Versions are ordered by SemVer precedence, `(major, minor, patch, final, rc)`, so `0.2.2 < 0.2.3-rc.1 < 0.2.3-rc.2 < 0.2.3`.
- Every step forward, each candidate and the final release alike, is a new version that starts on the `prerelease` channel, so Build Release produces a separate immutable tag and set of packages for each. A candidate never moves to `latest`; only a final `X.Y.Z` already published as a prerelease does, and the Release workflow's Latest job refuses any tag with a `-` as a second guard.
- A candidate's `CHANGELOG.md` section holds only what `[Unreleased]` gained since the previous candidate, so each GitHub prerelease says what is new in it. The final `--version X.Y.Z` folds every `[X.Y.Z-rc.N]` section, oldest first, and any remaining `[Unreleased]` entries into one `[X.Y.Z]` section and removes the candidate sections, so the released history reads as one version.
- The updater follows SemVer 2.0 precedence: a final release outranks its prereleases, prerelease identifiers compare numerically or lexically, and build metadata is ignored.

## Rejected alternatives

- Promoting the last candidate to Latest under its `-rc.N` tag: users would run a version named as a candidate, `keep_desktop_latest.py` treats only `vX.Y.Z` tags as desktop releases, and the updater would have to offer prerelease names.
- Retagging the last candidate's commit as `vX.Y.Z` without a rebuild: the packages report the version they were built with, so the final release would announce itself as a candidate.
- Keeping each candidate's section in the released changelog: the final release would have no section of its own, and its GitHub notes would list only the changes after the last candidate.
- Cumulative notes in every candidate section: each later candidate would repeat the earlier ones, and folding them would duplicate entries.

## Consequences

- The final release's notes are only as good as the candidate sections: the release PR for `X.Y.Z` should read the folded section and combine overlapping entries before it merges.
- macOS packages copy the version into `CFBundleShortVersionString`, which Apple defines as three integers. Test drafts already put a suffix there; whether a real Mac accepts a `-rc.N` build is unverified, and a notarized build would need the numeric core instead.
