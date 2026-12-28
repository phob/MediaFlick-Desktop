// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

export type AiModel = {
  id: string,
  label: string,
  supportsWebSearch: boolean,
};

export type AiSource = {
  title: string,
  url: string,
};

export type ProviderKind =
  | "anthropic"
  | "openai"
  | "openrouter"
  | "gemini"
  | "custom";
