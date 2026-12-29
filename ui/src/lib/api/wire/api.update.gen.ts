// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

import type { UpdateStatus } from "./maintenance.updates.gen.ts"

export type ApiUpdateRoutes = {
  "GET /api/update": { params: null, body: null, kind: "json", response: UpdateStatus },
  "POST /api/update/install": { params: null, body: null, kind: "json", response: UpdateStatus },
  "POST /api/update/retry": { params: null, body: null, kind: "json", response: UpdateStatus },
};
