import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api, type AskTitle, type DiscoveryTitle, type SeerrMediaType, type SeerrRequest } from "./api"
import { useCompanionCapabilities } from "./companion"
import { useT } from "./i18n"
import { reportError } from "./mutation-failure"
import { optionalIdQuery, queryKeys } from "./query-client"

const RECOMMENDATIONS = "seerr-discovery-v6"
const NO_PROMPTS: string[] = []
const kept = { staleTime: Infinity, gcTime: 30 * 60_000, retry: false } as const

type TitleKey = Pick<DiscoveryTitle, "mediaType" | "tmdbId">
type TitleLists = { titles: DiscoveryTitle[] } | { rows: { titles: DiscoveryTitle[] }[] }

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

export function useClaudeStatus(enabled = true) {
  return useQuery({
    queryKey: queryKeys.discoveryClaude,
    queryFn: api.discovery.claude,
    enabled,
    staleTime: Infinity,
    retry: false,
  })
}

export function useAskAvailable() {
  const recommendations = useRecommendationsAvailable()
  const claude = useClaudeStatus(recommendations)
  return recommendations && claude.data?.configured === true
}

export function useConversation() {
  const client = useQueryClient()
  const { data: prompts } = useQuery({
    queryKey: queryKeys.discoveryConversation,
    queryFn: () => NO_PROMPTS,
    initialData: NO_PROMPTS,
    staleTime: Infinity,
    gcTime: Infinity,
  })
  const setPrompts = (next: string[]) => client.setQueryData(queryKeys.discoveryConversation, next)
  return [prompts, setPrompts] as const
}

const named = (title: AskTitle) => (title.year ? `${title.title} (${title.year})` : title.title)

export function useAsk(prompts: string[]) {
  const client = useQueryClient()
  return useQuery({
    ...kept,
    queryKey: queryKeys.discoveryAsk(prompts),
    queryFn: () => {
      const before = client.getQueryData<{ titles: AskTitle[] }>(queryKeys.discoveryAsk(prompts.slice(0, -1)))
      return api.discovery.ask(prompts, before?.titles.slice(0, 100).map(named) ?? [])
    },
    enabled: prompts.length > 0,
  })
}

const sameTitle = (left: TitleKey, right: TitleKey) => left.mediaType === right.mediaType && left.tmdbId === right.tmdbId

function updateTitles(client: QueryClient, update: (titles: DiscoveryTitle[]) => DiscoveryTitle[]) {
  client.setQueriesData<TitleLists>({ queryKey: queryKeys.discoveryLists() }, (lists) => {
    if (!lists) return lists
    return "rows" in lists
      ? { ...lists, rows: lists.rows.map((row) => ({ ...row, titles: update(row.titles) })) }
      : { ...lists, titles: update(lists.titles) }
  })
}

export function markDiscoveryRequested(client: QueryClient, created: SeerrRequest) {
  const { mediaType, tmdbId, is4k, mediaStatus } = created
  if (!tmdbId) return
  updateTitles(client, (titles) => titles.map((title) => {
    if (!sameTitle(title, { mediaType, tmdbId })) return title
    return is4k ? { ...title, status4k: mediaStatus } : { ...title, status: mediaStatus }
  }))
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
    const before = client.getQueriesData({ queryKey: queryKeys.discoveryLists() })
    const restore = () => {
      for (const [key, lists] of before) client.setQueryData(key, lists)
    }
    updateTitles(client, (titles) => titles.filter((candidate) => !sameTitle(candidate, title)))
    save.mutate({ title, dismissed: true }, {
      onError: restore,
      onSuccess: () => {
        toast(t("discover.dismissed", { title: title.title }), {
          action: {
            label: t("settings.collections.undo"),
            onClick: () => save.mutate({ title, dismissed: false }, { onSuccess: restore }),
          },
        })
      },
    })
  }
}
