// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

import type { ReleaseHighlights } from "./maintenance.highlights.gen.ts"

export type UpdateFailure =
  | "download"
  | "installer";

export type UpdateProgress =
  | { "state": "none" }
  | { "state": "ready" }
  | { "state": "downloading", downloaded: number, total: number | null }
  | { "state": "installing" }
  | { "state": "failed", reason: UpdateFailure };

export type UpdateStatus = {
  version: string,
  installs: boolean,
  releases: Array<ReleaseHighlights>,
  progress: UpdateProgress,
};
