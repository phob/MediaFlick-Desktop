# 0034. Released apps and Companions keep understanding each other

Status: Accepted (2026-12-30). Approved by the operator. Extends
[0012](0012-companion-providers-seerr-and-letterboxd.md),
[0031](0031-one-companion-feature-list.md) and
[0032](0032-oldest-supported-companion.md).

## Context

The feature list says what a Companion offers, not what it answers. One server
update reaches apps from every past release, and one app update meets every
Companion since the minimum. Neither can be fixed from the other side: a changed
answer breaks installed apps until each user updates. It already almost did.
Desktop 0.2 refuses collection answers with any field it does not know, so an
addition that looks harmless would have ended provider collections there.

## Decision

- The answer to a released feature may gain fields. It never loses or renames
  one, and an existing field never gets a value installed apps do not know.
  Anything else is a new feature with a new id.
- Collection previews, results, identities and franchises gain no fields either,
  as long as Desktop 0.2 is in use. `companion/requests.json` marks them `exact`.
- Desktop ignores fields it does not know in every Companion answer.
- `companion/requests.json` holds what apps ask, at least one request for each
  feature and each route. A request is never dropped; one only older apps send is
  `retired`.
- `companion/answers/` holds what each published Companion answered to them,
  recorded from the published package. A recording never changes.
- Every pull request that touches a side checks it against those recordings: the
  Companion must still give every recorded answer
  (`record-companion.py --build`), and the app must read all of them from the
  minimum up, ask nothing they do not know, and accept added fields
  (`src/companion/answers.rs`).
- A release runs the real programs (`companion-compatibility.py`): a change of
  `release.toml` needs the app against the oldest supported, the newest published
  and the current Companion and passes only as part of the required `CI` check; a
  Companion draft needs every published app since 0.2.0 to work with it.

## Rejected alternatives

- Hand-written sample answers: they say what we believe, and would have missed
  that 0.2 refuses new fields.
- A second API version for each change: the Companion would serve whole copies of
  its API, where one new feature id is enough.
- The full matrix on every pull request: it takes an app build and a server for each pair,
  and the recordings already find a changed answer in seconds.

## Consequences

- The services behind the Companion are played with fixed answers
  (`scripts/e2e/companion_upstreams.py`). A change on the side of Seerr, Sonarr,
  Radarr, MDBList or TMDB is not found here.
- Each Desktop release adds one pair to the Companion's side. The operator decides
  when an old app no longer counts.
- Jellyfin 12.0 deletes plugin settings when it starts from a data path with an
  underscore. The test servers avoid one.
