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
  checked: boolean,
  info: CompanionInfo | null,
  error: string | null,
  supportedApi: SupportedApi,
  serverTooOld: ServerTooOld | null,
};

export type SupportedApi = {
  min: number,
  max: number,
};
