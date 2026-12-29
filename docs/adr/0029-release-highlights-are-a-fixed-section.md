# 0029. Release highlights are a fixed section of the release notes that installed copies read

Status: Accepted (2026-12-29). Approved by the operator with the What's new dialog of 0.2.3.

## Context

People see what a release brings before they install it. The app that shows this
is the old one, so every 0.2.3 copy reads the notes of releases that do not exist
yet. Release notes run to thousands of words and come over the network.

## Decision

- The highlights are the `### Highlights` section of the version's `CHANGELOG.md`
  section, which becomes the GitHub release body unchanged. Each is one line,
  `- **Name.** Sentence.`, in plain text, at most seven. `<!-- no highlights -->`
  as the only line marks a release without any.
- The app reads that section as untrusted text, keeps only lines of that form and
  renders them as text. Without readable highlights the dialog still offers the
  update.
- `prepare-release.py` refuses to publish a version whose section is missing,
  empty or unreadable. It and the app are tested against the same cases in
  `fixtures/release-notes/highlights.json`.
- An agent drafts the highlights in the release PR and the operator approves them
  with the merge.

## Rejected alternatives

- A separate release asset or a JSON file: a second artifact to publish, and one
  that can disagree with the notes.
- Showing or summarizing the full notes: too long for a dialog, and rendering
  their Markdown would mean rendering network content.
- Writing the highlights with a model in CI: nobody would have approved the text.

## Consequences

- The heading, the line form and the limits cannot change while 0.2.3 copies are
  in use: they would show no highlights. A richer format needs its own section
  beside this one.
- Editing a published release's notes on GitHub changes what people see before
  they update.
