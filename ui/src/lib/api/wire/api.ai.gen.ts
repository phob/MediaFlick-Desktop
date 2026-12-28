// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

import type { AiModel, ProviderKind } from "./integrations.ai.gen.ts"
import type { AiSettingsView } from "./preferences.discovery.gen.ts"

export type AiModelsBody = {
  provider: ProviderKind,
  apiKey: string | null,
  baseUrl: string | null,
};

export type AiModelsResponse = {
  models: Array<AiModel>,
};

export type SaveAiProviderBody = {
  provider: ProviderKind,
  apiKey: string | null,
  clearKey: boolean,
  baseUrl: string | null,
  model: string,
  webSearch: boolean,
};

export type ApiAiRoutes = {
  "GET /api/integrations/ai": { params: null, body: null, kind: "json", response: AiSettingsView },
  "POST /api/integrations/ai/models": { params: null, body: AiModelsBody, kind: "json", response: AiModelsResponse },
  "PUT /api/integrations/ai": { params: null, body: SaveAiProviderBody, kind: "json", response: AiSettingsView },
  "DELETE /api/integrations/ai/{provider}": { params: { provider: string | number }, body: null, kind: "json", response: AiSettingsView },
};
