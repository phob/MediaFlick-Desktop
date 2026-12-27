// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

import type { DiscoveryTitle, TitleMedia } from "./discovery.gen.ts"
import type { AskTitle, Question } from "./discovery.ask.gen.ts"
import type { ForYouRow } from "./discovery.taste.gen.ts"

export type AskAnswer = {
  titles: Array<AskTitle>,
};

export type ClaudeKeyBody = {
  key: string,
};

export type ClaudeStatus = {
  configured: boolean,
};

export type DismissBody = {
  mediaType: TitleMedia,
  tmdbId: number,
  dismissed: boolean,
};

export type DismissSaved = {
  dismissed: boolean,
};

export type ForYou = {
  rows: Array<ForYouRow>,
};

export type RelatedTitles = {
  titles: Array<DiscoveryTitle>,
};

export type ApiDiscoveryRoutes = {
  "GET /api/discovery/for-you": { params: null, body: null, kind: "json", response: ForYou },
  "GET /api/discovery/related/{mediaType}/{tmdbId}": { params: { mediaType: string | number, tmdbId: string | number }, body: null, kind: "json", response: RelatedTitles },
  "POST /api/discovery/ask": { params: null, body: Question, kind: "json", response: AskAnswer },
  "PUT /api/discovery/dismissed": { params: null, body: DismissBody, kind: "json", response: DismissSaved },
  "GET /api/integrations/claude": { params: null, body: null, kind: "json", response: ClaudeStatus },
  "PUT /api/integrations/claude": { params: null, body: ClaudeKeyBody, kind: "json", response: ClaudeStatus },
  "DELETE /api/integrations/claude": { params: null, body: null, kind: "json", response: ClaudeStatus },
};
