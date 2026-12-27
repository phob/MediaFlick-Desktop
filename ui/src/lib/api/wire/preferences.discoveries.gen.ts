// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

import type { AskTitle, DiscoveryScope } from "./discovery.ask.gen.ts"
import type { DiscoveryBrief } from "./discovery.brief.gen.ts"
import type { AiSource } from "./integrations.ai.gen.ts"

export type DiscoverySummary = {
  id: string,
  name: string,
  prompt: string,
  scope: DiscoveryScope,
  titleCount: number,
  saved: boolean,
  artworkPaths: Array<string>,
  updatedAt: number,
};

export type SavedDiscovery = {
  id: string,
  name: string,
  prompts: Array<string>,
  scope: DiscoveryScope,
  usedWebSearch: boolean,
  usedTaste: boolean,
  webSearchNote: string | null,
  seedTitle: string | null,
  brief: DiscoveryBrief | null,
  titles: Array<AskTitle>,
  sources: Array<AiSource>,
  saved: boolean,
  createdAt: number,
  updatedAt: number,
};
