# 0032. Desktop supports Companions from a fixed minimum version up

Status: Accepted (2026-12-30). Approved by the operator. Extends
[0012](0012-companion-providers-seerr-and-letterboxd.md) and
[0031](0031-one-companion-feature-list.md).

## Context

Servers update the Companion on their own schedule, so a Desktop release meets
old ones for years. Supporting all of them forever means testing against all of
them. Dropping one without saying so looks like a broken app.

## Decision

`minimum` in `companion/features.json` is the oldest Companion Desktop works with.

| Oldest Companion | From Desktop |
| --- | --- |
| 0.2.3 | 0.3.0 |

- Only the operator raises it. One pull request changes `minimum` and adds a row
  to this table; `companion_features.py check` compares the two.
- An older Companion counts as incompatible: all its features are off, every
  signed-in account sees that it is too old, and the library and playback keep
  working, because they need no Companion.
- Companion settings show every listed feature as available, or with the one
  thing it needs: a newer Companion, a service, or a less limited account. Rust
  works that out from the list (`src/companion/status.rs`), and any other place
  that asks for a newer Companion takes the version from there.
- A Companion that offers names the app does not know asks for a newer MediaFlick.
  The names decide, not the version: a newer Companion without new features needs
  nothing.
- Everyone sees that a new Companion is out, also those who cannot install it.
  Rust reads the published `https://flick.media/companion/manifest.json` when
  settings are open, and counts only versions the server's Jellyfin can install.
  When that fails, the page says neither that there is an update nor that the
  Companion is up to date.

## Rejected alternatives

- Raising the minimum with every Desktop release: servers would lose features
  without a reason.
- Letting an older Companion run untested: it breaks later, with no message.
- Asking the Companion whether an update exists: released ones cannot answer.

## Consequences

- Servers on Companion 0.2.2 lose Discover, ratings, the release calendar and
  provider collections until they update.
- Opening settings with a Companion installed contacts flick.media, at most once
  an hour. The request carries only the app's name and version.
