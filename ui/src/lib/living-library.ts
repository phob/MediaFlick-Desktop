import type {
  ItemSummary,
  LivingArrival,
  LivingEpisode,
  LivingEpisodeState,
  LivingLanded,
  LivingSeason,
  LivingSeriesResponse,
  SeerrSeason,
} from "./api"
import { defaultTranslator, type Translator } from "./i18n/translate.ts"
import { seerrMediaType, titleKindOfArrival } from "./kinds.ts"

export type SeasonRailEntry =
  | { kind: "owned"; key: string; seasonNumber: number | null; season: ItemSummary; living: LivingSeason | null }
  | { kind: "ghost"; key: string; seasonNumber: number; name: string; living: LivingSeason | null; seerr: SeerrSeason | null }

export type EpisodeEntry =
  | { kind: "owned"; key: string; episode: ItemSummary; upgrade: LivingArrival | null }
  | { kind: "ghost"; key: string; episode: LivingEpisode }

export type BingeGuardAlert =
  | { kind: "downloading-next"; remaining: number; seasonNumber: number; episodeNumber: number; progress: number | null; etaSeconds: number | null }
  | { kind: "arriving-next"; remaining: number; seasonNumber: number; episodeNumber: number }
  | { kind: "upcoming-next"; remaining: number; seasonNumber: number; episodeNumber: number; airDateUtc: string | null }
  | { kind: "missing-next"; remaining: number; seasonNumber: number; episodeNumber: number }
  | { kind: "request-next-season"; remaining: number; seasonNumber: number }

export interface BingeGuardInput {
  seasonNumber: number | null
  episodes: readonly ItemSummary[]
  nextUp: ItemSummary | null
  ownedSeasonNumbers: readonly number[]
  living: LivingSeriesResponse | null | undefined
  seerrSeasons: readonly SeerrSeason[] | null | undefined
}

export interface ArrivalWatch {
  arrival: LivingArrival
  lastSeen: number
}

export interface CompletedArrival {
  arrival: LivingArrival
  libraryItemId: string
  seriesLibraryItemId: string | null
}

const ACTIVE_STATES: ReadonlySet<LivingEpisodeState> = new Set(["downloading", "importing", "stalled", "queued"])
const MOVING_ARRIVALS: ReadonlySet<LivingArrival["status"]> = new Set(["downloading", "importing", "queued"])
const WATCH_LIFETIME_MS = 30 * 60_000
const LAST = Number.MAX_SAFE_INTEGER

const ghostSeasonKey = (seasonNumber: number) => `ghost-season-${seasonNumber}`

export const isActiveEpisodeState = (state: LivingEpisodeState) => ACTIVE_STATES.has(state)

function railPosition(seasonNumber: number | null) {
  if (seasonNumber === 0) return LAST
  return seasonNumber ?? LAST - 1
}

function byNumber<T>(entries: readonly T[], number: (entry: T) => number | null) {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => railPosition(number(left.entry)) - railPosition(number(right.entry)) || left.index - right.index)
    .map(({ entry }) => entry)
}

export function mergeSeasonsWithLiving(
  owned: readonly ItemSummary[],
  living: readonly LivingSeason[] | null | undefined,
  seerr: readonly SeerrSeason[] | null | undefined,
  i18n: Translator = defaultTranslator,
): SeasonRailEntry[] {
  const livingByNumber = new Map((living ?? []).map((season) => [season.seasonNumber, season]))
  const seerrByNumber = new Map((seerr ?? []).map((season) => [season.seasonNumber, season]))
  const ownedNumbers = new Set(owned.map((season) => season.indexNumber).filter((number) => number !== null))
  const entries: SeasonRailEntry[] = owned.map((season) => ({
    kind: "owned",
    key: season.id,
    seasonNumber: season.indexNumber,
    season,
    living: season.indexNumber === null ? null : livingByNumber.get(season.indexNumber) ?? null,
  }))
  const ghostNumbers = new Set([...livingByNumber.keys(), ...seerrByNumber.keys()])
  for (const seasonNumber of ghostNumbers) {
    if (seasonNumber <= 0 || ownedNumbers.has(seasonNumber)) continue
    const seerrSeason = seerrByNumber.get(seasonNumber) ?? null
    entries.push({
      kind: "ghost",
      key: ghostSeasonKey(seasonNumber),
      seasonNumber,
      name: seerrSeason?.name?.trim() || i18n.t("living.seasonNumber", { number: seasonNumber }),
      living: livingByNumber.get(seasonNumber) ?? null,
      seerr: seerrSeason,
    })
  }
  return byNumber(entries, (entry) => entry.seasonNumber)
}

function ownedEpisodeNumbers(episode: ItemSummary) {
  const first = episode.indexNumber
  if (first === null) return []
  const last = Math.max(first, episode.indexNumberEnd ?? first)
  return Array.from({ length: Math.min(last - first, 50) + 1 }, (_, offset) => first + offset)
}

export function mergeEpisodesWithLiving(
  owned: readonly ItemSummary[],
  living: LivingSeason | null | undefined,
): EpisodeEntry[] {
  const livingByNumber = new Map((living?.episodes ?? []).map((episode) => [episode.episodeNumber, episode]))
  const ownedNumbers = new Set(owned.flatMap(ownedEpisodeNumbers))
  const entries: EpisodeEntry[] = owned.map((episode) => ({
    kind: "owned",
    key: episode.id,
    episode,
    upgrade: ownedEpisodeNumbers(episode).map((number) => livingByNumber.get(number)?.arrival).find(Boolean) ?? null,
  }))
  for (const episode of livingByNumber.values()) {
    if (ownedNumbers.has(episode.episodeNumber)) continue
    entries.push({ kind: "ghost", key: `ghost-${episode.seasonNumber}-${episode.episodeNumber}`, episode })
  }
  return byNumber(entries, (entry) => (entry.kind === "owned" ? entry.episode.indexNumber : entry.episode.episodeNumber))
}

function nextAlert(
  episode: LivingEpisode,
  remaining: number,
  seerrSeason: SeerrSeason | undefined,
): BingeGuardAlert {
  const { seasonNumber, episodeNumber } = episode
  if (episode.state === "available") return { kind: "arriving-next", remaining, seasonNumber, episodeNumber }
  if (isActiveEpisodeState(episode.state)) {
    return {
      kind: "downloading-next",
      remaining,
      seasonNumber,
      episodeNumber,
      progress: episode.arrival?.progress ?? null,
      etaSeconds: episode.arrival?.etaSeconds ?? null,
    }
  }
  if (episode.state === "upcoming") {
    return { kind: "upcoming-next", remaining, seasonNumber, episodeNumber, airDateUtc: episode.airDateUtc }
  }
  if (episode.state === "unmonitored" && seerrSeason?.status === "unknown") {
    return { kind: "request-next-season", remaining, seasonNumber }
  }
  return { kind: "missing-next", remaining, seasonNumber, episodeNumber }
}

function firstEpisode(season: LivingSeason | undefined, after: number) {
  return season?.episodes
    .filter((episode) => episode.episodeNumber > after)
    .sort((left, right) => left.episodeNumber - right.episodeNumber)[0]
}

export function evaluateBingeGuard({
  seasonNumber,
  episodes,
  nextUp,
  ownedSeasonNumbers,
  living,
  seerrSeasons,
}: BingeGuardInput): BingeGuardAlert | null {
  if (!seasonNumber || seasonNumber <= 0 || !living?.tracked || !episodes.length) return null
  if (nextUp && nextUp.parentIndexNumber !== seasonNumber) return null
  if (!nextUp && (episodes.some((episode) => !episode.played) || Math.max(...ownedSeasonNumbers) !== seasonNumber)) {
    return null
  }
  const from = nextUp?.indexNumber ?? LAST
  const remaining = episodes.filter((episode) => !episode.played && (episode.indexNumber ?? LAST) >= from).length
  if (remaining > 2) return null

  const lastOwned = Math.max(0, ...episodes.flatMap(ownedEpisodeNumbers))
  const seasons = new Map(living.seasons.map((season) => [season.seasonNumber, season]))
  const seerrByNumber = new Map((seerrSeasons ?? []).map((season) => [season.seasonNumber, season]))
  const inSeason = firstEpisode(seasons.get(seasonNumber), lastOwned)
  if (inSeason) return nextAlert(inSeason, remaining, seerrByNumber.get(seasonNumber))

  const following = seasonNumber + 1
  if (ownedSeasonNumbers.includes(following)) return null
  const seerrNext = seerrByNumber.get(following)
  const nextEpisode = firstEpisode(seasons.get(following), 0)
  if (nextEpisode && nextEpisode.state !== "unmonitored") return nextAlert(nextEpisode, remaining, seerrNext)
  if (seerrNext?.status === "unknown") return { kind: "request-next-season", remaining, seasonNumber: following }
  return nextEpisode ? nextAlert(nextEpisode, remaining, seerrNext) : null
}

export function detectCompletedArrivals(
  watching: ReadonlyMap<string, ArrivalWatch>,
  current: readonly LivingArrival[],
  landed: ReadonlyMap<string, LivingLanded>,
  now: number,
): { completed: CompletedArrival[]; watching: Map<string, ArrivalWatch> } {
  const completed: CompletedArrival[] = []
  const next = new Map<string, ArrivalWatch>()
  const present = new Set<string>()
  for (const arrival of current) {
    present.add(arrival.id)
    const watched = watching.get(arrival.id)
    if (!arrival.libraryItemId) {
      next.set(arrival.id, { arrival, lastSeen: now })
    } else if (watched) {
      completed.push({ arrival, libraryItemId: arrival.libraryItemId, seriesLibraryItemId: arrival.seriesLibraryItemId })
    }
  }
  for (const [id, watched] of watching) {
    if (present.has(id)) continue
    const resolved = landed.get(id)
    if (resolved) {
      completed.push({ arrival: watched.arrival, libraryItemId: resolved.libraryItemId, seriesLibraryItemId: resolved.seriesLibraryItemId })
    } else if (now - watched.lastSeen <= WATCH_LIFETIME_MS) {
      next.set(id, watched)
    }
  }
  return { completed, watching: next }
}

export function formatEta(seconds: number | null | undefined, i18n: Translator = defaultTranslator) {
  if (seconds == null || seconds < 0) return null
  if (seconds < 60) return i18n.t("living.etaLessThanMinute")
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return i18n.t("format.runtimeMinutes", { minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return minutes % 60
      ? i18n.t("format.runtimeHoursMinutes", { hours, minutes: minutes % 60 })
      : i18n.t("living.etaHours", { hours })
  }
  const days = Math.floor(hours / 24)
  return hours % 24
    ? i18n.t("living.etaDaysHours", { days, hours: hours % 24 })
    : i18n.t("living.etaDays", { days })
}

export function arrivalSummary(arrival: LivingArrival, i18n: Translator = defaultTranslator) {
  switch (arrival.status) {
    case "downloading": {
      const eta = formatEta(arrival.etaSeconds, i18n)
      const percent = Math.round(arrival.progress * 100)
      return eta
        ? i18n.t("living.statusDownloadingWithEta", { percent, eta })
        : i18n.t("living.statusDownloading", { percent })
    }
    case "importing":
      return i18n.t("living.ghost.state.importing")
    case "stalled":
      return arrival.statusHint ?? i18n.t("living.ghost.state.stalled")
    case "queued":
      return i18n.t("living.ghost.state.queued")
    case "warning":
      return arrival.statusHint ?? i18n.t("living.statusWarning")
    default:
      return arrival.status satisfies never
  }
}

export function livingPollInterval(arrivals: readonly LivingArrival[]) {
  return arrivals.some((arrival) => MOVING_ARRIVALS.has(arrival.status)) ? 12_000 : 45_000
}

export function arrivalPath(arrival: LivingArrival, discover: boolean) {
  if (arrival.libraryItemId) return `/item/${encodeURIComponent(arrival.libraryItemId)}`
  if (arrival.kind === "episode" && arrival.seriesLibraryItemId) return `/item/${encodeURIComponent(arrival.seriesLibraryItemId)}`
  if (!discover || !arrival.tmdbId) return null
  return `/discover/${seerrMediaType(titleKindOfArrival(arrival.kind))}/${arrival.tmdbId}`
}

export function arrivalTitle(arrival: LivingArrival, i18n: Translator = defaultTranslator) {
  if (arrival.kind === "movie") return arrival.title
  const code = arrival.seasonNumber != null && arrival.episodeNumber != null
    ? `S${arrival.seasonNumber}E${arrival.episodeNumber}`
    : null
  return [arrival.seriesTitle, code].filter(Boolean).join(" ") || i18n.t("living.episodeFallback")
}

export const arrivalNeedsAttention = (arrival: LivingArrival) =>
  arrival.status === "stalled" || arrival.status === "warning"


export function chunked<T>(values: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, (index + 1) * size))
}

export interface ArrivalAnnouncement {
  message: string
  playId: string | null
  openId: string
}

export function arrivalAnnouncements(
  completed: readonly CompletedArrival[],
  i18n: Translator = defaultTranslator,
): ArrivalAnnouncement[] {
  const bySeries = new Map<string, CompletedArrival[]>()
  for (const entry of completed) {
    if (entry.arrival.kind !== "episode" || !entry.seriesLibraryItemId) continue
    bySeries.set(entry.seriesLibraryItemId, [...(bySeries.get(entry.seriesLibraryItemId) ?? []), entry])
  }
  const announced = new Set<string>()
  const announcements: ArrivalAnnouncement[] = []
  for (const entry of completed) {
    const seriesId = entry.arrival.kind === "episode" ? entry.seriesLibraryItemId : null
    const group = seriesId ? bySeries.get(seriesId) : undefined
    if (seriesId && group && group.length > 1) {
      if (announced.has(seriesId)) continue
      announced.add(seriesId)
      const title = entry.arrival.seriesTitle ?? i18n.t("living.thisSeries")
      announcements.push({
        message: i18n.tPlural("living.episodesReady", group.length, { title }),
        playId: null,
        openId: seriesId,
      })
      continue
    }
    announcements.push({
      message: i18n.t("living.titleReady", { title: arrivalTitle(entry.arrival, i18n) }),
      playId: entry.libraryItemId,
      openId: entry.libraryItemId,
    })
  }
  return announcements
}
