# 0031. Desktop and the Companion share one list of features

Status: Accepted (2026-12-30). Approved by the operator. Extends
[0012](0012-companion-providers-seerr-and-letterboxd.md).

## Context

The Companion tells Desktop what it offers by name in `GET /MediaFlick/info`.
One server update reaches every Desktop version its users have installed, and one
Desktop release meets every Companion version still in use. The names were
strings typed by hand in the plugin, in Rust and in the UI, and had drifted:
Desktop asked for one no released Companion ever advertised, and builds of `main`
called themselves 0.2.3 while offering features 0.2.3 does not have. A missing
name also could not tell an old Companion from a service that is not set up.

## Decision

- `companion/features.json` is the only list. An entry has a permanent `id`, the
  Companion version `since` which it exists and the services it `needs`.
  `just companion-features` generates the Rust, C# and TypeScript types from it.
  All three sides take the type and not a string, so an unlisted name does not
  compile, and the Companion computes what it advertises from the list.
- Every route Desktop can call names its feature with `[Provides]`. A plugin test
  fails for one that does not.
- `companion/released/` holds what each released Companion really advertised, for
  every combination of services and for a limited account, recorded from the
  published package by `scripts/e2e/record-companion.py`. A recording never
  changes. The list must reproduce all of them, and the current plugin must still
  advertise everything in them.
- A released feature never changes its meaning, on the wire or in the list. A
  changed one gets a new entry with a new id, and the Companion keeps serving the
  old one for the Desktop versions that ask for it.
- One exception, for security: `src/companion/status.rs` withholds `calendar` from
  a limited account (`livingLibraryRestricted`), although its entry has no
  `perAccount` and the Companion still advertises it. Companion 0.2.3 sends such
  an account every release on the server, so Desktop must not ask. Changing the
  entry would contradict what 0.2.3 is recorded to advertise
  ([0020](0020-living-library-redacted-queue-projection.md)).
- `plugin/Directory.Build.props` names the next Companion version as soon as
  `main` holds a feature the released ones do not. Unreleased entries carry
  exactly that version.
- A Desktop release fails while the list holds a feature of a Companion that is
  not in `website/public/companion/manifest.json`.

## Rejected alternatives

- Rust as the source, as for the wire types: the Companion would depend on
  generated output of the app it has to outlive.
- A check that searches the sources for loose strings: `seerr` and `calendar` are
  also ordinary words, and a compiler cannot be forgotten.
- Comparing the list with the previous commit instead of recordings: it cannot
  say what a released package really does.

## Consequences

- Desktop drops names it does not know when it reads the answer, so a newer
  Companion can add features freely.
- The generated code is committed. `companion_features.py check` fails when it is
  out of date.
- Publishing a Companion adds its recordings to the manifest pull request, also of
  what it answers ([0034](0034-companion-answers-stay-readable.md)).
- The two early collection features are advertised even without their services.
  `alwaysAdvertised` records that; new features do not use it.
