// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

export type BriefMedia =
  | "any"
  | "movie"
  | "tv";

export type DiscoveryBrief = {
  name: string,
  yearFrom: number | null,
  yearTo: number | null,
  media: BriefMedia,
  flavor: string,
};
