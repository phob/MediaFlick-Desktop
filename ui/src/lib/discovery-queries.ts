import { useEffect, useSyncExternalStore } from "react"
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import {
  api,
  type AskTitle,
  type DiscoveriesList,
  type DiscoveryDetail,
  type DiscoveryProgressEvent,
  type DiscoveryScope,
  type DiscoveryTitle,
  type SeerrMediaType,
  type SeerrRequest,
} from "./api"
import { useCompanionCapabilities } from "./companion"
import { useT } from "./i18n"
import { reportError } from "./mutation-failure"
import { optionalIdQuery, queryKeys } from "./query-client"
import { readShellEvent } from "./shell-events"

const RECOMMENDATIONS = "seerr-discovery-v6"

type TitleKey = Pick<DiscoveryTitle, "mediaType" | "tmdbId">
type TitleLists = { titles: DiscoveryTitle[] } | { rows: { titles: DiscoveryTitle[] }[] }

interface DiscoveryDraft {
  prompt: string
  seedTitle: string | null
  scope: DiscoveryScope
}

const EMPTY_DRAFT: DiscoveryDraft = { prompt: "", seedTitle: null, scope: "all" }
let currentDraft: DiscoveryDraft = EMPTY_DRAFT
const draftListeners = new Set<() => void>()

function setCurrentDraft(next: Partial<DiscoveryDraft>) {
  currentDraft = { ...currentDraft, ...next }
  for (const listener of draftListeners) listener()
}

function subscribeDraft(listener: () => void) {
  draftListeners.add(listener)
  return () => {
    draftListeners.delete(listener)
  }
}

export function useRecommendationsAvailable() {
  return useCompanionCapabilities().has(RECOMMENDATIONS)
}

export function useForYou(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.discoveryLists("for-you"),
    queryFn: ({ signal }) => api.discovery.forYou(signal),
    enabled,
    staleTime: 30 * 60_000,
    retry: false,
  })
}

export function useRelatedTitles(mediaType: SeerrMediaType, tmdbId: number | null) {
  return useQuery({
    ...optionalIdQuery(
      tmdbId,
      queryKeys.discoveryLists("related", mediaType, tmdbId ?? 0),
      (id, { signal }) => api.discovery.related(mediaType, id, signal),
      useRecommendationsAvailable(),
    ),
    staleTime: 30 * 60_000,
    retry: false,
  })
}

export function useAiSettings(enabled = true) {
  return useQuery({
    queryKey: queryKeys.aiSettings,
    queryFn: api.ai.settings,
    enabled,
    staleTime: Infinity,
    retry: false,
  })
}

export function useAskAvailable() {
  const recommendations = useRecommendationsAvailable()
  const ai = useAiSettings(recommendations)
  return recommendations && ai.data?.configured === true
}

export function useTastePreview(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.discoveryTastePreview,
    queryFn: ({ signal }) => api.discovery.tastePreview(signal),
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  })
}

export function useDiscoveries(enabled = true) {
  return useQuery({
    queryKey: queryKeys.discoveries,
    queryFn: ({ signal }) => api.discovery.list(signal),
    enabled,
    staleTime: 30_000,
    retry: false,
  })
}

export function useDiscoveryDetail(id: string | undefined) {
  return useQuery({
    ...optionalIdQuery(
      id,
      queryKeys.discoveryDetail(id ?? ""),
      (discoveryId, { signal }) => api.discovery.get(discoveryId, signal),
    ),
    staleTime: 30_000,
    retry: false,
  })
}

export function useDiscoveryDraft() {
  const data = useSyncExternalStore(subscribeDraft, () => currentDraft, () => EMPTY_DRAFT)
  return [data, setCurrentDraft] as const
}

const sameTitle = (left: TitleKey, right: TitleKey) =>
  left.mediaType === right.mediaType && left.tmdbId === right.tmdbId

function isTerminalPhase(phase: DiscoveryProgressEvent["phase"]) {
  return phase === "completed" || phase === "cancelled" || phase === "failed"
}

function applyProgressToDetail(
  detail: DiscoveryDetail,
  event: DiscoveryProgressEvent,
): { next: DiscoveryDetail; gap: boolean; ignored: boolean } {
  if (!detail.activeRun) {
    return { next: detail, gap: false, ignored: true }
  }
  if (detail.activeRun.runId !== event.runId || event.sequence <= detail.activeRun.sequence) {
    return { next: detail, gap: false, ignored: true }
  }
  const prevSeq = detail.activeRun.sequence
  const gap = event.sequence > prevSeq + 1
  const droppedSet = new Set(event.dropped.map(([mediaType, tmdbId]) => `${mediaType}:${tmdbId}`))
  const existingKeys = new Set<string>()
  const merged: AskTitle[] = []
  for (const item of detail.discovery.titles) {
    const key = `${item.mediaType}:${item.tmdbId}`
    if (!droppedSet.has(key) && !existingKeys.has(key)) {
      existingKeys.add(key)
      merged.push(item)
    }
  }
  for (const added of event.additions) {
    const key = `${added.mediaType}:${added.tmdbId}`
    if (!existingKeys.has(key)) {
      existingKeys.add(key)
      merged.push(added)
    }
  }
  const sourceUrls = new Set(detail.discovery.sources.map((source) => source.url))
  const sources = [...detail.discovery.sources]
  for (const source of event.sources) {
    if (!sourceUrls.has(source.url)) {
      sourceUrls.add(source.url)
      sources.push(source)
    }
  }
  const activeRun = isTerminalPhase(event.phase)
    ? null
    : {
        discoveryId: event.discoveryId,
        runId: event.runId,
        sequence: event.sequence,
        phase: event.phase,
        statusQuery: event.statusQuery,
        checked: event.checked,
        confirmed: event.confirmed,
        error: event.error,
        webSearchNote: event.webSearchNote,
      }
  return {
    gap,
    ignored: false,
    next: {
      ...detail,
      activeRun,
      discovery: {
        ...detail.discovery,
        name: event.name ?? detail.discovery.name,
        brief: event.brief ?? detail.discovery.brief,
        webSearchNote: event.webSearchNote ?? detail.discovery.webSearchNote,
        titles: merged,
        sources,
      },
    },
  }
}

export function useDiscoveryProgressBridge() {
  const client = useQueryClient()
  useEffect(() => {
    const seenSequence = new Map<string, number>()
    const finishedRuns = new Set<string>()
    const receive = (raw: Event) => {
      const detail = readShellEvent(raw)
      if (detail?.type !== "discovery-progress") return
      const event = detail.payload
      if (finishedRuns.has(event.runId)) return
      const lastSeq = seenSequence.get(event.runId) ?? 0
      if (event.sequence <= lastSeq) return
      seenSequence.set(event.runId, event.sequence)
      const terminal = isTerminalPhase(event.phase)
      if (terminal) {
        finishedRuns.add(event.runId)
        if (finishedRuns.size > 64) {
          const oldest = finishedRuns.values().next().value
          if (oldest) finishedRuns.delete(oldest)
        }
      }

      let hadGap = false
      let detailIgnored = false
      client.setQueryData<DiscoveryDetail>(queryKeys.discoveryDetail(event.discoveryId), (current) => {
        if (!current) return current
        const applied = applyProgressToDetail(current, event)
        hadGap = applied.gap
        detailIgnored = applied.ignored
        return applied.next
      })

      let listIgnored = false
      client.setQueryData<DiscoveriesList>(queryKeys.discoveries, (current) => {
        if (!current) return current
        if (
          current.activeRun
          && (
            (current.activeRun.runId === event.runId && event.sequence <= current.activeRun.sequence)
            || (current.activeRun.discoveryId === event.discoveryId && current.activeRun.runId !== event.runId)
          )
        ) {
          listIgnored = true
          return current
        }
        const items = current.items.map((item) => {
          if (item.id !== event.discoveryId) return item
          const art = [...item.artworkPaths]
          for (const added of event.additions) {
            const path = added.backdropPath ?? added.posterPath
            if (path && !art.includes(path) && art.length < 4) art.push(path)
          }
          return {
            ...item,
            name: event.name ?? item.name,
            titleCount: event.confirmed,
            artworkPaths: art,
          }
        })
        return {
          items,
          activeRun: terminal
            ? current.activeRun?.runId === event.runId
              ? null
              : current.activeRun
            : {
                discoveryId: event.discoveryId,
                runId: event.runId,
                sequence: event.sequence,
                phase: event.phase,
                statusQuery: event.statusQuery,
                checked: event.checked,
                confirmed: event.confirmed,
                error: event.error,
                webSearchNote: event.webSearchNote,
              },
        }
      })

      if (detailIgnored && listIgnored) return

      if (hadGap || terminal) {
        void client.invalidateQueries({ queryKey: queryKeys.discoveryDetail(event.discoveryId) })
        if (terminal) {
          void client.invalidateQueries({ queryKey: queryKeys.discoveries, exact: true })
          if (event.error) toast.error(event.error)
        }
      }
    }
    window.addEventListener("mediaflick-desktop-shell", receive)
    return () => window.removeEventListener("mediaflick-desktop-shell", receive)
  }, [client])
}

function updateTitles(client: QueryClient, update: (titles: DiscoveryTitle[]) => DiscoveryTitle[]) {
  client.setQueriesData<TitleLists>({ queryKey: queryKeys.discoveryLists() }, (lists) => {
    if (!lists) return lists
    return "rows" in lists
      ? { ...lists, rows: lists.rows.map((row) => ({ ...row, titles: update(row.titles) })) }
      : { ...lists, titles: update(lists.titles) }
  })
  client.setQueriesData<DiscoveryDetail>(
    {
      predicate: (query) =>
        query.queryKey[0] === "discovery"
        && query.queryKey[1] === "discoveries"
        && query.queryKey.length === 3,
    },
    (detail) => {
      if (!detail) return detail
      return {
        ...detail,
        discovery: {
          ...detail.discovery,
          titles: update(detail.discovery.titles) as AskTitle[],
        },
      }
    },
  )
}

export function markDiscoveryRequested(client: QueryClient, created: SeerrRequest) {
  const { mediaType, tmdbId, is4k, mediaStatus } = created
  if (!tmdbId) return
  updateTitles(client, (titles) =>
    titles.map((title) => {
      if (!sameTitle(title, { mediaType, tmdbId })) return title
      return is4k ? { ...title, status4k: mediaStatus } : { ...title, status: mediaStatus }
    }),
  )
}

export function useDismissTitle() {
  const client = useQueryClient()
  const t = useT()
  const save = useMutation({
    mutationFn: ({ title, dismissed }: { title: TitleKey; dismissed: boolean }) =>
      api.discovery.dismiss(title.mediaType, title.tmdbId, dismissed),
    onError: reportError(client),
  })
  return (title: TitleKey & { title: string }) => {
    const beforeLists = client.getQueriesData({ queryKey: queryKeys.discoveryLists() })
    const beforeDetails = client.getQueriesData({
      predicate: (query) =>
        query.queryKey[0] === "discovery"
        && query.queryKey[1] === "discoveries"
        && query.queryKey.length === 3,
    })
    const restore = () => {
      for (const [key, lists] of beforeLists) client.setQueryData(key, lists)
      for (const [key, detail] of beforeDetails) client.setQueryData(key, detail)
    }
    updateTitles(client, (titles) => titles.filter((candidate) => !sameTitle(candidate, title)))
    save.mutate(
      { title, dismissed: true },
      {
        onError: restore,
        onSuccess: () => {
          void client.invalidateQueries({ queryKey: queryKeys.discoveries, exact: true })
          toast(t("discover.dismissed", { title: title.title }), {
            action: {
              label: t("settings.collections.undo"),
              onClick: () =>
                save.mutate(
                  { title, dismissed: false },
                  {
                    onSuccess: () => {
                      restore()
                      void client.invalidateQueries({ queryKey: queryKeys.discoveries, exact: true })
                    },
                  },
                ),
            },
          })
        },
      },
    )
  }
}
