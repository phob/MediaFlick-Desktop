// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

export type TrailerResponse = {
  trailer: TrailerSummary | null,
};

export type TrailerStarted =
  | { "kind": "serverFile", itemId: string }
  | { "kind": "browser", url: string };

export type TrailerSummary = {
  id: string | null,
  name: string,
  embedUrl: string | null,
};
