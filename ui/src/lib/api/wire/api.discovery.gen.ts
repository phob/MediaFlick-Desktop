// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

import type { DiscoveryRunSnapshot } from "./app.discoveries.gen.ts"
import type { DiscoveryTitle, TitleMedia } from "./discovery.gen.ts"
import type { DiscoveryScope } from "./discovery.ask.gen.ts"
import type { ForYouRow } from "./discovery.taste.gen.ts"
import type { DiscoverySummary, SavedDiscovery } from "./preferences.discoveries.gen.ts"

export type DiscoveriesList = {
  items: Array<DiscoverySummary>,
  activeRun: DiscoveryRunSnapshot | null,
};

export type DiscoveryDeleted = {
  deleted: boolean,
};

export type DiscoveryDetail = {
  discovery: SavedDiscovery,
  canUndo: boolean,
  activeRun: DiscoveryRunSnapshot | null,
};

export type DiscoveryStopped = {
  stopped: boolean,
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

export type RefineDiscoveryBody = {
  change: string,
  webSearch: boolean | null,
};

export type RelatedTitles = {
  titles: Array<DiscoveryTitle>,
};

export type StartDiscoveryBody = {
  prompt: string,
  scope: DiscoveryScope,
  webSearch: boolean | null,
  useTaste: boolean,
  seedTitle: string | null,
};

export type TastePreview = {
  items: Array<TastePreviewItem>,
};

export type TastePreviewItem = {
  title: string,
  year: number | null,
  mediaType: TitleMedia,
};

export type UpdateDiscoveryBody = {
  saved: boolean | null,
  name: string | null,
};

export type ApiDiscoveryRoutes = {
  "GET /api/discovery/for-you": { params: null, body: null, kind: "json", response: ForYou },
  "GET /api/discovery/related/{mediaType}/{tmdbId}": { params: { mediaType: string | number, tmdbId: string | number }, body: null, kind: "json", response: RelatedTitles },
  "GET /api/discovery/taste-preview": { params: null, body: null, kind: "json", response: TastePreview },
  "GET /api/discovery/discoveries": { params: null, body: null, kind: "json", response: DiscoveriesList },
  "POST /api/discovery/discoveries": { params: null, body: StartDiscoveryBody, kind: "json", response: DiscoveryDetail },
  "GET /api/discovery/discoveries/{id}": { params: { id: string | number }, body: null, kind: "json", response: DiscoveryDetail },
  "PATCH /api/discovery/discoveries/{id}": { params: { id: string | number }, body: UpdateDiscoveryBody, kind: "json", response: DiscoveryDetail },
  "DELETE /api/discovery/discoveries/{id}": { params: { id: string | number }, body: null, kind: "json", response: DiscoveryDeleted },
  "POST /api/discovery/discoveries/{id}/refine": { params: { id: string | number }, body: RefineDiscoveryBody, kind: "json", response: DiscoveryDetail },
  "POST /api/discovery/discoveries/{id}/deepen": { params: { id: string | number }, body: null, kind: "json", response: DiscoveryDetail },
  "POST /api/discovery/discoveries/{id}/undo": { params: { id: string | number }, body: null, kind: "json", response: DiscoveryDetail },
  "POST /api/discovery/discoveries/{id}/stop": { params: { id: string | number }, body: null, kind: "json", response: DiscoveryStopped },
  "PUT /api/discovery/dismissed": { params: null, body: DismissBody, kind: "json", response: DismissSaved },
};
