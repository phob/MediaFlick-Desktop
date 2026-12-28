// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

import type { LivingArrivalsResponse, LivingLandedResponse, LivingMovieResponse, LivingSeriesResponse, LivingSeriesStatusesResponse } from "./companion.living.gen.ts"

export type ApiLivingRoutes = {
  "GET /api/living/arrivals": { params: null, body: null, kind: "json", response: LivingArrivalsResponse },
  "GET /api/living/landed": { params: null, body: null, kind: "json", response: LivingLandedResponse },
  "GET /api/living/series": { params: null, body: null, kind: "json", response: LivingSeriesResponse },
  "GET /api/living/series-statuses": { params: null, body: null, kind: "json", response: LivingSeriesStatusesResponse },
  "GET /api/living/movie": { params: null, body: null, kind: "json", response: LivingMovieResponse },
};
