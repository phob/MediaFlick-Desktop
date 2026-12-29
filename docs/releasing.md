# Release highlights

The highlights are what people read in the app before they install an update,
and once after it. Every installed copy since 0.2.3 reads them from the
published release notes, so the place and format below never change
([ADR 0029](adr/0029-release-highlights-are-a-fixed-section.md)).

## Draft them in the release PR

1. After consolidating the fragments into `[Unreleased]`, the agent preparing the
   release writes `### Highlights` above the other subsections, from the entries
   below it. The operator approves them by merging the release PR. No workflow
   calls a model.
2. Run `python3 scripts/prepare-release.py --version <version> --notes-out <file>`.
   It refuses a release whose highlights are missing, empty or not readable by
   the app, and so do the release PR's checks and the release workflow. A
   published release that only becomes Latest, an ordinary PR and a test draft
   need none.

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

## Release 0.2.3 from its branch

`main` already holds 0.3.0 work, so 0.2.3 is released from `release/0.2.3`, which
started at the tag `v0.2.2`
([ADR 0030](adr/0030-release-0-2-3-from-its-own-branch.md)). The steps in
[BUILDING.md](../BUILDING.md#release-a-version) apply with that branch in place
of `main`:

1. A release PR against `release/0.2.3` moves `release.toml` to `0.2.3` on the
   `prerelease` channel. Merging it builds, tags and publishes the prerelease.
2. A second PR against `release/0.2.3` changes `channel` to `"latest"`. Merge it
   before 0.3.0 becomes Latest, or 0.2.3 would replace the newer release.
3. Copy the `[0.2.3]` section of `CHANGELOG.md` to `main`. `release.toml` on `main`
   stays at 0.2.2 until its own next release.

If only the tag push is refused (GitHub may not let a workflow tag a commit
whose workflow files differ from `main`), push the tag `v0.2.3` on the built
commit yourself and rerun the failed job. It continues when the tag names the
commit it built.
