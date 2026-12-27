# 0028. A user's own Claude key stays in Desktop, which calls Claude directly

Status: Accepted (2026-12-27). Narrows [0004](0004-companion-trust-boundary.md).

## Context

Discover can answer a request in free text ("cozy 80s sci-fi in space or underwater"), which needs a language model. [0004](0004-companion-trust-boundary.md) keeps every provider key in the Companion, because those keys grant administrator access to services the server owner runs, or spend one administrator's quota for everyone. A Claude API key has neither property: it belongs to one person, who pays for their own questions, and it opens nothing on the server.

## Decision

- The key is a per-account setting in Desktop. `src/integrations/claude.rs` sends it only to the fixed origin `https://api.anthropic.com`, follows no redirects, and never logs it. The page can save, replace or remove the key but never read it back.
- Claude gets the typed questions and the titles it suggested before. Watch history stays on the computer; it only filters already-watched titles from the answer, and the remaining results are sorted by rating.
- Every suggestion is looked up through the Companion's Seerr search and must match by title and by year (one year apart at most), so an invented title never reaches the page.
- The key and the titles marked "Not for me" live in `discovery.json`, a new file beside `accounts.json`. 0.2.x refuses to start on an unknown field in `accounts.json` ([0005](0005-expand-only-persistence.md)) but ignores a file it does not know. Saving or removing a key also rewrites the `.bak` copy, so the previous key is gone from disk.
- [0004](0004-companion-trust-boundary.md) still holds for every service the server owner configures.

## Rejected alternatives

- The key in the Companion: the server owner would pay for every user's questions, and could be handed a key that has nothing to do with the server.
- The official Rust SDK: it is async and brings Tokio and a second HTTP stack for two requests, which [0024](0024-async-three-lane-cef-scheme-pool.md) already rejected for the backend.
- Linked Letterboxd profiles as a taste signal: up to 16 can be connected, and they can be friends or critics.
- Play count as a sign of liking a title: Jellyfin counts every start, so a film watched in two sittings counts twice. Only favorites are called liked.
- Keeping the question in the page address: Desktop reopens the last page at startup and would spend money without being asked.

## Consequences

- The key is stored as readable text with the same protection as the Jellyfin session in `library.db`: the user's own profile directory, and mode 0600 on Linux and macOS.
- Recommendations, themes and "Not for me" work without a key; only "Ask Claude" needs one. All of them need a Companion with `seerr-discovery-v6`.
- The model name is fixed in `claude.rs`, so a retired model needs a Desktop release.
