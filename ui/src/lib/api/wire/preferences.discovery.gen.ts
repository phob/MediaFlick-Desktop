// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

import type { ProviderKind } from "./integrations.ai.gen.ts"

export type AiProviderStatus = {
  kind: ProviderKind,
  configured: boolean,
  hasKey: boolean,
  model: string,
  baseUrl: string | null,
  webSearch: boolean,
  supportsWebSearch: boolean,
};

export type AiSettingsView = {
  configured: boolean,
  activeProvider: ProviderKind | null,
  providers: Array<AiProviderStatus>,
};
