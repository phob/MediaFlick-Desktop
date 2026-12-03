import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useEffectEvent, useRef } from "react"
import { useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { api, type LivingArrival, type LivingLanded } from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import { MAX_LANDED_IDS } from "@/lib/living-queries"
import {
  arrivalAnnouncements,
  chunked,
  detectCompletedArrivals,
  type ArrivalWatch,
  type CompletedArrival,
} from "@/lib/living-library"
import { useLivingArrivals } from "@/lib/living-queries"
import { usePlay } from "@/lib/playback-queries"
import { invalidateMediaSurfaces, invalidateSeerrSurfaces } from "@/lib/query-client"
import { accountKey, useStatus } from "@/lib/session-queries"
import { readShellEvent } from "@/lib/shell-events"

const LIBRARY_EVENTS = new Set(["library-changed", "catalog-changed", "live-changed"])

export function ArrivalsWatcher() {
  const i18n = useI18n()
  const arrivals = useLivingArrivals()
  const { data: status } = useStatus()
  const account = accountKey(status)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const play = usePlay()
  const watching = useRef(new Map<string, ArrivalWatch>())
  const queue = useRef(Promise.resolve())
  const latest = useRef<readonly LivingArrival[]>([])
  const epoch = useRef(0)
  const announce = useEffectEvent((completed: readonly CompletedArrival[]) => {
    for (const { libraryItemId, seriesLibraryItemId } of completed) {
      invalidateMediaSurfaces(queryClient, libraryItemId, seriesLibraryItemId)
    }
    if (completed.length) invalidateSeerrSurfaces(queryClient)
    for (const { message, playId, openId } of arrivalAnnouncements(completed, i18n)) {
      toast.success(message, {
        duration: 15_000,
        action: playId ? { label: i18n.t("common.play"), onClick: () => play.mutate({ id: playId, resume: false }) } : undefined,
        cancel: { label: i18n.t("common.open"), onClick: () => void navigate(`/item/${encodeURIComponent(openId)}`) },
      })
    }
  })

  useEffect(() => {
    epoch.current += 1
    watching.current = new Map()
    latest.current = []
  }, [account])

  useEffect(() => {
    const reconcile = () => {
      queue.current = queue.current.then(async () => {
        const started = epoch.current
        const current = latest.current
        const present = new Set(current.map((arrival) => arrival.id))
        const vanished = [...watching.current.keys()].filter((id) => !present.has(id))
        const landed = new Map<string, LivingLanded>()
        for (const batch of chunked(vanished, MAX_LANDED_IDS)) {
          const answer = await api.living.landed(batch).catch(() => null)
          if (epoch.current !== started) return
          if (answer) for (const item of answer.items) landed.set(item.id, item)
        }
        const result = detectCompletedArrivals(watching.current, current, landed, Date.now())
        watching.current = result.watching
        announce(result.completed)
      }).catch(() => undefined)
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
