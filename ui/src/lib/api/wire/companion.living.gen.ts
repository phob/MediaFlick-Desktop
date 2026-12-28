// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

export type LivingArrival = {
  id: string,
  kind: LivingArrivalKind,
  title: string,
  seriesTitle: string | null,
  seasonNumber: number | null,
  episodeNumber: number | null,
  tmdbId: number | null,
  tvdbId: number | null,
  status: LivingArrivalStatus,
  progress: number,
  etaSeconds: number | null,
  quality: string | null,
  statusHint: LivingStatusHint | null,
  posterPath: string | null,
  libraryItemId: string | null,
  seriesLibraryItemId: string | null,
};

export type LivingArrivalKind =
  | "movie"
  | "episode";

export type LivingArrivalStatus =
  | "downloading"
  | "importing"
  | "stalled"
  | "queued"
  | "warning";

export type LivingArrivalsResponse = {
  available: boolean,
  items: Array<LivingArrival>,
  refreshedAt: string | null,
  sources: { [key in string]: LivingSourceStatus },
};

export type LivingEpisode = {
  seasonNumber: number,
  episodeNumber: number,
  title: string | null,
  overview: string | null,
  airDate: string | null,
  airDateUtc: string | null,
  monitored: boolean,
  hasFile: boolean,
  state: LivingEpisodeState,
  arrival: LivingArrival | null,
};

export type LivingEpisodeState =
  | "available"
  | "downloading"
  | "importing"
  | "stalled"
  | "queued"
  | "upcoming"
  | "missing"
  | "unmonitored";

export type LivingLanded = {
  id: string,
  libraryItemId: string,
  seriesLibraryItemId: string | null,
};

export type LivingLandedResponse = {
  items: Array<LivingLanded>,
};

export type LivingMovieResponse = {
  tracked: boolean,
  tmdbId: number | null,
  monitored: boolean,
  hasFile: boolean,
  releaseStatus: string | null,
  inCinemas: string | null,
  digitalRelease: string | null,
  physicalRelease: string | null,
  arrival: LivingArrival | null,
  refreshedAt: string | null,
  libraryItemId: string | null,
};

export type LivingNextSeason = {
  seasonNumber: number,
  airDateUtc: string | null,
  monitored: boolean,
};

export type LivingSeason = {
  seasonNumber: number,
  monitored: boolean,
  episodeCount: number,
  availableCount: number,
  downloadingCount: number,
  missingCount: number,
  upcomingCount: number,
  nextAirDateUtc: string | null,
  episodes: Array<LivingEpisode>,
};

export type LivingSeriesResponse = {
  tracked: boolean,
  tmdbId: number | null,
  tvdbId: number | null,
  seriesStatus: string | null,
  nextAiringUtc: string | null,
  seasons: Array<LivingSeason>,
  refreshedAt: string | null,
};

export type LivingSeriesStatus = {
  libraryItemId: string,
  status: string,
  nextAiringUtc: string | null,
  nextSeason: LivingNextSeason | null,
};

export type LivingSeriesStatusesResponse = {
  items: Array<LivingSeriesStatus>,
};

export type LivingSourceStatus = {
  enabled: boolean,
  available: boolean,
  stale: boolean,
  refreshedAt: string | null,
  error: string | null,
  truncated: boolean,
};

export type LivingStatusHint =
  | "Waiting for import"
  | "Import needs review"
  | "Download stalled"
  | "Download failed";
