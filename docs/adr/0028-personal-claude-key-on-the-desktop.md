# 0028. Personal AI provider credentials stay in Desktop, which calls providers directly

Status: Accepted (2026-12-27). Narrows [0004](0004-companion-trust-boundary.md).

## Context

Discover lets a viewer describe a mood, era, setting, or feeling in free text ("cozy 80s sci-fi in space or underwater") and build a curated, saved discovery of up to 100 matching movies and series. [0004](0004-companion-trust-boundary.md) keeps server-owned provider keys in the Companion, because those keys grant administrator access or spend one administrator's quota for every user. Personal AI API keys (Anthropic, OpenAI, OpenRouter, Google Gemini, or a user's own OpenAI-compatible/Ollama server) belong to one person who pays for their own usage and open nothing on the Jellyfin server.

## Decision

- AI provider credentials and model selections live per-account in Desktop (`discovery.json`, version 1). `claudeKey` remains the authoritative Anthropic credential field for backward compatibility, with new defaulted fields for `activeProvider` and per-provider settings (`providers`). Unknown provider kinds are preserved on round-trip. Saving or removing any credential rewrites the `.bak` copy so old keys are scrubbed from disk.
- Named providers (`anthropic`, `openai`, `openrouter`, `gemini`) use fixed HTTPS origins, no redirects, bounded responses, and redacted error logging. Custom endpoints require HTTPS except for loopback and private-network addresses, reject embedded credentials, queries, and fragments, and clear draft keys when the URL changes. Stored keys are never returned to the UI.
- Direct Google Gemini omits native Google Search Grounding in 0.3.0 because Google's Gemini API Terms forbid modifying grounded results or mixing other content into them; users who want Gemini with web search can select Gemini models via OpenRouter (which routes web search through Exa for `google/*` models).
- Discovery runs execute on a dedicated background thread outside the CEF interactive worker pool, streaming newline-delimited JSON across three stages (fast Recall, parallel native Web Research when enabled and supported, and Catalog Deepening through Seerr's `related_titles`), confirming picks through a continuous 8-worker Seerr pool, enforcing the brief's year/media constraints against Seerr metadata, and pushing batched `ShellEvent::DiscoveryProgress` updates to the UI.
- Saved and recent discoveries live in a separate `discoveries.json` file (per-account, cleaned up on account deletion) addressed by opaque IDs (`/discover/d/:id`), so reopening a discovery never triggers a paid request and library ownership/watched status is rejoined locally.
- Watch history and dismissals stay local by default. Enabling **My taste** sends only an inspectable shortlist of up to 40 favorite and rewatched title names and years to the Recall stage only (never to web search, and never sending playback timestamps, play counts, account details, or linked Letterboxd profiles).
- Results default to a vote-weighted TMDB rating sort (using optional `voteCount` added to Companion's `SeerrResultResponse`) while displaying the standard TMDB score.

## Consequences

- Credentials are stored with the same local profile protection as the Jellyfin session in `library.db` (mode `0600` on Linux and macOS).
- `For you`, `More like this`, and themes work without any AI configuration; only the `Ask` tab and its bridges require an AI provider.
- [0004](0004-companion-trust-boundary.md) continues to govern all server-owned services in the Companion.
