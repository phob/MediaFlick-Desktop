import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { api, type LivingArrival } from "./api"
import { useCompanionCapabilities } from "./companion"
import { livingPollInterval } from "./living-library"
import { optionalIdQuery, queryKeys } from "./query-client"

const LIVING_LIBRARY_CAPABILITY = "living-library-v1"
const SERIES_STATUSES_CAPABILITY = "living-series-statuses-v1"

export const MAX_LANDED_IDS = 100

function useLivingLibraryEnabled() {
  return useCompanionCapabilities().has(LIVING_LIBRARY_CAPABILITY)
}

export function useLivingArrivals() {
  const enabled = useLivingLibraryEnabled()
  const query = useQuery({
    queryKey: queryKeys.livingArrivals,
    queryFn: ({ signal }) => api.living.arrivals(signal),
    enabled,
    staleTime: 5_000,
    refetchInterval: (query) => livingPollInterval(query.state.data ? query.state.data.items : []),
    refetchIntervalInBackground: true,
    retry: false,
  })
  return { data: enabled ? query.data : undefined }
}

export function useLivingArrivalsWhere(match: (arrival: LivingArrival) => boolean) {
  const arrivals = useLivingArrivals()
  return arrivals.data?.available ? arrivals.data.items.filter(match) : []
}

export function useLivingSeries(tvdbId: number | null, tmdbId: number | null) {
  const enabled = useLivingLibraryEnabled()
  const query = useQuery({
    queryKey: queryKeys.livingSeries(tvdbId, tmdbId),
    queryFn: ({ signal }) => api.living.series(tvdbId, tmdbId, signal),
    enabled: enabled && Boolean(tvdbId || tmdbId),
    staleTime: 30_000,
    refetchInterval: 45_000,
    retry: false,
  })
  return { data: enabled ? query.data : undefined }
}

export function useSonarrSeries(itemId: string) {
  const enabled = useCompanionCapabilities().has(SERIES_STATUSES_CAPABILITY)
  const query = useQuery({
    queryKey: queryKeys.livingSeriesStatuses,
    queryFn: ({ signal }) => api.living.seriesStatuses(signal),
    select: ({ items }) => {
      const entry = items.find((candidate) => candidate.libraryItemId === itemId)
      if (!entry) return null
      const airing = Date.parse(entry.nextAiringUtc ?? "")
      return { status: entry.status, nextAiringUtc: airing > Date.now() ? entry.nextAiringUtc : null, nextSeason: entry.nextSeason }
    },
    enabled,
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
    retry: false,
  })
  return enabled ? query.data : undefined
}

function useLivingMovie(tmdbId: number | null) {
  const enabled = useLivingLibraryEnabled()
  const query = useQuery({
    ...optionalIdQuery(tmdbId, queryKeys.livingMovie(tmdbId ?? 0), (id, { signal }) => api.living.movie(id, signal), enabled),
    staleTime: 30_000,
    retry: false,
  })
  return { data: enabled ? query.data : undefined }
}

export function useLivingTitle(mediaType: "movie" | "tv" | undefined, tmdbId: number | null) {
  const key = mediaType && tmdbId ? `${mediaType}:${tmdbId}` : null
  const arrivals = useLivingArrivalsWhere((arrival) =>
    key !== null && arrival.tmdbId === tmdbId && (arrival.kind === "movie") === (mediaType === "movie"))
  const movie = useLivingMovie(mediaType === "movie" ? tmdbId : null)
  const [transferSeenFor, setTransferSeenFor] = useState<string | null>(null)
  const pending = arrivals.filter((arrival) => !arrival.libraryItemId)
  if (pending.length && key !== null && transferSeenFor !== key) setTransferSeenFor(key)
  const libraryItemId = mediaType === "movie"
    ? arrivals.find((arrival) => arrival.libraryItemId)?.libraryItemId ?? movie.data?.libraryItemId ?? null
    : null
  return {
    arrivals: pending,
    upgrades: arrivals.filter((arrival) => arrival.libraryItemId),
    libraryItemId,
    landed: key !== null && transferSeenFor === key && pending.length === 0 && libraryItemId !== null,
  }
}

export type LivingTitle = ReturnType<typeof useLivingTitle>
