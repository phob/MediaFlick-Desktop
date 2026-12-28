// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

import type { TitleActivity, TitleMedia, TitleStatus } from "./discovery.gen.ts"

export type AskTitle = {
  reason: string,
  fit: number,
  mediaType: TitleMedia,
  tmdbId: number,
  title: string,
  originalTitle: string | null,
  year: number | null,
  overview: string | null,
  posterPath: string | null,
  backdropPath: string | null,
  voteAverage: number | null,
  voteCount: number | null,
  status: TitleStatus,
  status4k: TitleStatus,
  activity: TitleActivity | null,
  activity4k: TitleActivity | null,
  libraryItemId: string | null,
  played: boolean,
};

export type DiscoveryScope =
  | "all"
  | "library";
