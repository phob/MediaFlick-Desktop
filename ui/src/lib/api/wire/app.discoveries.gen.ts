// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

import type { AskTitle } from "./discovery.ask.gen.ts"
import type { DiscoveryBrief } from "./discovery.brief.gen.ts"
import type { AiSource } from "./integrations.ai.gen.ts"

export type DiscoveryProgressEvent = {
  discoveryId: string,
  runId: string,
  sequence: number,
  phase: DiscoveryRunPhase,
  name: string | null,
  brief: DiscoveryBrief | null,
  statusQuery: string | null,
  checked: number,
  confirmed: number,
  additions: Array<AskTitle>,
  dropped: Array<[string, number]>,
  sources: Array<AiSource>,
  webSearchNote: string | null,
  error: string | null,
};

export type DiscoveryRunPhase =
  | "planning"
  | "researching"
  | "deepening"
  | "verifying"
  | "completed"
  | "cancelled"
  | "failed";

export type DiscoveryRunSnapshot = {
  discoveryId: string,
  runId: string,
  sequence: number,
  phase: DiscoveryRunPhase,
  statusQuery: string | null,
  checked: number,
  confirmed: number,
  error: string | null,
  webSearchNote: string | null,
};
