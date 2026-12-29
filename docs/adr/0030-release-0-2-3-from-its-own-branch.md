# 0030. 0.2.3 is released from its own branch, not from main

Status: Accepted (2026-12-29). Approved by the operator. Amends the single release branch of [0016](0016-release-packaging-and-verification-harness.md).

## Context

0.2.3 brings the What's new dialog to people before 0.3.0, so that they see the
0.3.0 highlights before they install it. `main` already holds the 0.3.0 work, and
the release workflows accept only `main`.

## Decision

`release/0.2.3` starts at the tag `v0.2.2`. On that branch alone, `release.yml`
also runs for pushes to `release/0.2.3` and `draft-release.yml` also builds from it.
Versions, checks, the prerelease step and the Latest step stay the same. `main`
keeps releasing only from `main`, and its `release.toml` moves from 0.2.2 to its own
next version.

## Rejected alternatives

- Reverting `main` to 0.2.2 for the release: it would stop all other work.
- Accepting any `release/**` branch: nobody plans a second one, and every such
  branch would be able to publish.
- Building and publishing by hand: it skips the checks and the smoke tests.

## Consequences

- `library.db` stays at schema 25 in 0.2.3, so a 0.2.3 profile upgrades to `main`
  exactly as a 0.2.2 profile does.
- The branches do not check each other's `release.toml`. 0.2.3 has to become Latest
  before 0.3.0 does.
- `main` does not learn of 0.2.3 by itself: its changelog section is copied over.
