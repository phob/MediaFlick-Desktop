// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

import type { DiscoveryTitle } from "./discovery.gen.ts"

export type ForYouReason =
  | "picked"
  | "liked"
  | "watched";

export type ForYouRow = {
  reason: ForYouReason,
  because: string | null,
  titles: Array<DiscoveryTitle>,
};
