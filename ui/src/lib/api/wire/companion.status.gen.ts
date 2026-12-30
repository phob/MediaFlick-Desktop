// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

import type { CompanionFeature } from "./companion.features.gen.ts"
import type { ServerTooOld } from "./jellyfin.version.gen.ts"

export type CompanionInfo = {
  pluginVersion: string,
  apiVersion: number,
  capabilities: Array<CompanionFeature>,
  services: { [key in string]: boolean },
  livingLibraryRestricted: boolean,
};

export type CompanionStatus = {
  available: boolean,
  compatible: boolean,
  tooOld: boolean,
  newerThanApp: boolean,
  checked: boolean,
  info: CompanionInfo | null,
  features: Array<FeatureStatus>,
  error: string | null,
  supportedApi: SupportedApi,
  serverTooOld: ServerTooOld | null,
};

export type CompanionUpdate =
  | { "state": "unknown" }
  | { "state": "current" }
  | { "state": "available", version: string };

export type FeatureState =
  | { "kind": "available" }
  | { "kind": "needsCompanion", version: string }
  | { "kind": "needsService", services: Array<Array<string>> }
  | { "kind": "notForAccount" };

export type FeatureStatus = {
  feature: CompanionFeature,
  state: FeatureState,
};

export type SupportedApi = {
  min: number,
  max: number,
};
