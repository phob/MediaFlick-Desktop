# Installing the MediaFlick Companion

Settings → MediaFlick Companion shows an `Install` row with a `Companion install guide` link to `https://flick.media/companion/` whenever a server of Jellyfin 12.0.0 or newer has no Companion. An administrator reads `The guide shows how to add it to Jellyfin.`, everyone else `Your administrator can add it with this guide.` An older server reads `MediaFlick Companion needs Jellyfin 12.0.0 or newer.` and shows no guide, since the Companion cannot be installed there.

## Sub-features

- `companion-install-row`: the `Install` row, with wording for administrators and for everyone else.

## How to get to it (user POV)

- Settings → `Settings navigation` → Integrations → `MediaFlick Companion`, on a server without the Companion.

## Driving it with ctx (just verify)

Preconditions: a server without the Companion. The demo server's `demo` is a non-administrator; an administrator needs your own server, read from `MEDIAFLICK_VERIFY_COMPANION_SERVER`, `_USER` and `_PASSWORD`.

- **Install row.** `{ role: "link", name: "Companion install guide" }` on the Companion page (read its `href`), with the wording for the account. *Proven by `companion-install` (`01-companion-settings`) for a non-administrator; the administrator wording needs your own server.*
- **After a 0.1.6 update.** `--seed .claude/skills/verify-mediaflick/seeds/upgrade-0-1-6`: signing in opens Home with no dialog, a relaunch starts signed in with none either, and `config.json` is unchanged. *Proven by `companion-install` (`02-after-relaunch`).*

## Gotchas

- Never press `Companion install guide`: it opens the user's default browser on the visible desktop.
- A relaunched session reads the administrator flag from Jellyfin a moment after start, so the Companion page's administrator wording can follow its first paint.
