import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { api, ApiError, type ItemRatings } from "./api"
import { useCardBatches } from "./card-batches"
import { createKeyedStore } from "./id-store"
import { RatingsContext } from "./rating-context"
import { queryKeys } from "./query-client"
import { useRatingsStatus } from "./integration-queries"
import { useSettings } from "./settings-queries"
import { readShellEvent } from "./shell-events"

const CACHE_RECHECK_SECONDS = 6 * 60 * 60
const NO_SOURCES: string[] = []

interface RatingsConfiguration {
  available: boolean
  selected: string[]
}

export function RatingsProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const settings = useSettings()
  const status = useRatingsStatus()
  const [store] = useState(() => createKeyedStore<ItemRatings>())
  const generation = useRef(0)
  const config = useRef<RatingsConfiguration>({ available: false, selected: [] })
  const statusRef = useRef(status.data)
  useEffect(() => {
    statusRef.current = status.data
  }, [status.data])

  const { active, pending, inFlight, batches, schedule, register } = useCardBatches({
    enabled: () => config.current.available && config.current.selected.length > 0,
    wanted: (id) => {
      const cached = store.get(id)
      return !cached
        || cached.stale
        || Date.now() / 1000 - cached.fetchedAt >= CACHE_RECHECK_SECONDS
    },
    load: async (ids, signal) => {
      const currentGeneration = generation.current
      try {
        const response = await api.ratings.batch(ids, signal)
        if (signal.aborted || currentGeneration !== generation.current) return
        if (response.items.length > 0) {
          store.setMany(response.items.map((item) => [item.id, item] as const))
        }
        const currentStatus = statusRef.current
        if (
          response.available !== currentStatus?.available
          || response.effectiveOrigin !== currentStatus?.effectiveOrigin
          || response.retryAt !== null
          || response.diagnostic !== null
        ) {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.ratingsStatus,
            refetchType: "active",
          })
        }
      } catch (error) {
        if (error instanceof ApiError && error.accountChanged) {
          for (const id of ids) if (active.has(id)) pending.add(id)
        }
      }
    },
  })

  const selected = useMemo(
    () => settings.data?.appearance.ratingSources ?? NO_SOURCES,
    [settings.data?.appearance.ratingSources],
  )
  const available = Boolean(status.data?.selectionEnabled)
  const origin = status.data?.effectiveOrigin ?? "none"
  const configurationKey = `${available}:${origin}:${selected.join(",")}`

  useEffect(() => {
    config.current = { available, selected }
    generation.current += 1
    batches.forEach((batch) => batch.controller.abort())
    batches.clear()
    inFlight.clear()
    store.clear()
    if (available && selected.length > 0) {
      active.forEach((_count, id) => pending.add(id))
      schedule()
    }
  }, [configurationKey, available, selected, active, batches, inFlight, pending, schedule, store])

  useEffect(() => {
    const receive = (event: Event) => {
      const detail = readShellEvent(event)
      if (detail?.type !== "library-changed" && detail?.type !== "catalog-changed") return
      for (const id of detail.payload.itemIds) {
        if (active.has(id)) pending.add(id)
      }
      schedule()
    }
    window.addEventListener("mediaflick-desktop-shell", receive)
    return () => window.removeEventListener("mediaflick-desktop-shell", receive)
  }, [active, pending, schedule])

  const definitions = useMemo(
    () => new Map((status.data?.sources ?? []).map((source) => [source.id, source])),
    [status.data?.sources],
  )
  const value = useMemo(
    () => ({ get: store.get, subscribe: store.subscribe, selected, definitions, register }),
    [store, selected, definitions, register],
  )

  return <RatingsContext.Provider value={value}>{children}</RatingsContext.Provider>
}
