import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useEffectEvent, useRef } from "react"
import { useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { api, type LivingArrival, type LivingLanded } from "@/lib/api"
import { arrivalTitle, detectCompletedArrivals, type ArrivalWatch, type CompletedArrival } from "@/lib/living-library"
import { useLivingArrivals } from "@/lib/living-queries"
import { usePlay } from "@/lib/playback-queries"
import { invalidateMediaSurfaces, invalidateSeerrSurfaces } from "@/lib/query-client"
import { accountKey, useStatus } from "@/lib/session-queries"
import { readShellEvent } from "@/lib/shell-events"

const LIBRARY_EVENTS = new Set(["library-changed", "catalog-changed", "live-changed"])

export function ArrivalsWatcher() {
  const arrivals = useLivingArrivals()
  const { data: status } = useStatus()
  const account = accountKey(status)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const play = usePlay()
  const watching = useRef(new Map<string, ArrivalWatch>())
  const queue = useRef(Promise.resolve())
  const latest = useRef<readonly LivingArrival[]>([])
  const announce = useEffectEvent(({ arrival, libraryItemId, seriesLibraryItemId }: CompletedArrival) => {
    invalidateMediaSurfaces(queryClient, libraryItemId, seriesLibraryItemId)
    invalidateSeerrSurfaces(queryClient)
    toast.success(`${arrivalTitle(arrival)} is ready to play`, {
      action: { label: "Play", onClick: () => play.mutate({ id: libraryItemId, resume: false }) },
      cancel: { label: "Open", onClick: () => void navigate(`/item/${encodeURIComponent(libraryItemId)}`) },
    })
  })

  useEffect(() => {
    watching.current = new Map()
    latest.current = []
  }, [account])

  useEffect(() => {
    const reconcile = () => {
      queue.current = queue.current.then(async () => {
        const current = latest.current
        const present = new Set(current.map((arrival) => arrival.id))
        const vanished = [...watching.current.keys()].filter((id) => !present.has(id))
        const landed = new Map<string, LivingLanded>()
        if (vanished.length) {
          const answer = await api.living.landed(vanished).catch(() => null)
          if (answer) for (const item of answer.items) landed.set(item.id, item)
        }
        const result = detectCompletedArrivals(watching.current, current, landed, Date.now())
        watching.current = result.watching
        for (const completed of result.completed) announce(completed)
      })
    }
    const receive = (event: Event) => {
      const type = readShellEvent(event)?.type
      if (type && LIBRARY_EVENTS.has(type) && watching.current.size) reconcile()
    }
    if (arrivals.data?.available) {
      latest.current = arrivals.data.items
      reconcile()
    }
    window.addEventListener("mediaflick-desktop-shell", receive)
    return () => window.removeEventListener("mediaflick-desktop-shell", receive)
  }, [arrivals.data])

  return null
}
