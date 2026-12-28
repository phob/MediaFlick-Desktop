import type { LivingSeriesResponse, SeerrMediaDetail } from "./api"
import { localDate } from "./local-date.ts"

export type SeriesLifecycle = "continuing" | "ended" | "cancelled" | "upcoming"

export interface NextAiring {
  seasonNumber?: number
  episodeNumber?: number
  airDate: string
  hasTime: boolean
}

const SEERR_STATUSES = new Map<string, SeriesLifecycle>([
  ["returning series", "continuing"],
  ["in production", "continuing"],
  ["planned", "upcoming"],
  ["pilot", "upcoming"],
  ["ended", "ended"],
  ["canceled", "cancelled"],
  ["cancelled", "cancelled"],
])

const SONARR_STATUSES = new Map<string, SeriesLifecycle>([
  ["continuing", "continuing"],
  ["ended", "ended"],
  ["upcoming", "upcoming"],
])

const JELLYFIN_STATUSES = new Map<string, SeriesLifecycle>([
  ["continuing", "continuing"],
  ["ended", "ended"],
  ["unreleased", "upcoming"],
])

function lookUp(statuses: ReadonlyMap<string, SeriesLifecycle>, value: string | null | undefined) {
  return statuses.get(value?.trim().toLowerCase() ?? "") ?? null
}

export function resolveSeriesLifecycle({ seerr, seerrPending, sonarr, jellyfin }: {
  seerr: string | null | undefined
  seerrPending: boolean
  sonarr: string | null | undefined
  jellyfin: string | null | undefined
}): SeriesLifecycle | null {
  const fromSeerr = lookUp(SEERR_STATUSES, seerr)
  const known = lookUp(SONARR_STATUSES, sonarr) ?? fromSeerr ?? lookUp(JELLYFIN_STATUSES, jellyfin)
  if (known !== "ended") return known
  if (fromSeerr === "cancelled") return "cancelled"
  return seerrPending && !fromSeerr ? null : "ended"
}

export function seerrSeriesContinues(productionStatus: string | null | undefined) {
  const lifecycle = lookUp(SEERR_STATUSES, productionStatus)
  return lifecycle === "continuing" || lifecycle === "upcoming"
}

function nextSonarrAiring(living: LivingSeriesResponse, now: Date): NextAiring | null {
  let next: NextAiring | null = null
  let nextTime = Infinity
  for (const season of living.seasons) {
    if (season.seasonNumber <= 0) continue
    for (const { seasonNumber, episodeNumber, airDateUtc } of season.episodes) {
      if (!airDateUtc) continue
      const time = Date.parse(airDateUtc)
      if (time > now.getTime() && time < nextTime) {
        next = { seasonNumber, episodeNumber, airDate: airDateUtc, hasTime: true }
        nextTime = time
      }
    }
  }
  return next
}

function parseCalendarDate(value: string | null | undefined) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? "")
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null
  }
  return { iso: match[0], date }
}

function sonarrAlreadyAired(
  living: LivingSeriesResponse,
  episode: NonNullable<SeerrMediaDetail["nextEpisode"]>,
  now: Date,
) {
  if (episode.seasonNumber == null || episode.episodeNumber == null) return false
  for (const season of living.seasons) {
    if (season.seasonNumber !== episode.seasonNumber) continue
    for (const candidate of season.episodes) {
      if (candidate.episodeNumber !== episode.episodeNumber) continue
      if (candidate.hasFile) return true
      if (candidate.airDateUtc && Date.parse(candidate.airDateUtc) <= now.getTime()) return true
    }
  }
  return false
}

function nextSeerrAiring(episode: NonNullable<SeerrMediaDetail["nextEpisode"]>, now: Date): NextAiring | null {
  const parsed = parseCalendarDate(episode.airDate)
  if (!parsed || parsed.iso < localDate(now)) return null
  return {
    seasonNumber: episode.seasonNumber ?? undefined,
    episodeNumber: episode.episodeNumber ?? undefined,
    airDate: parsed.iso,
    hasTime: false,
  }
}

export function resolveNextAiring(
  living: LivingSeriesResponse | null | undefined,
  seerrEpisode: SeerrMediaDetail["nextEpisode"] | undefined,
  now: Date,
): NextAiring | null {
  const fromSonarr = living ? nextSonarrAiring(living, now) : null
  if (fromSonarr) return fromSonarr
  if (!seerrEpisode) return null
  if (living && sonarrAlreadyAired(living, seerrEpisode, now)) return null
  return nextSeerrAiring(seerrEpisode, now)
}

export function airingDate({ airDate, hasTime }: NextAiring) {
  return new Date(hasTime ? airDate : `${airDate}T00:00:00`)
}

export function nextAiringDeadline(airing: NextAiring | null): number | null {
  if (!airing) return null
  if (airing.hasTime) {
    const time = Date.parse(airing.airDate)
    return Number.isNaN(time) ? null : time
  }
  const parsed = parseCalendarDate(airing.airDate)
  if (!parsed) return null
  const { date } = parsed
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime()
}
