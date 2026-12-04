import { createContext, useContext } from "react"
import { useQuery } from "@tanstack/react-query"
import type { ItemSummary, ViewingSettings } from "./api"
import { defaultTranslator, type Translator } from "./i18n/translate.ts"
import { accountKey, useStatus } from "./session-queries"
import { viewingQueryOptions } from "./settings-queries"

export const DEFAULT_VIEWING: ViewingSettings = {
  spoilerProtection: false, nextEpisode: "auto", countdownSeconds: 10, episodeLimit: 0,
  audioLanguages: [], subtitleLanguages: [], preferOriginalAudio: false, subtitleMode: "server",
  resumeRewindSeconds: 0, textScale: 100, posterSize: 168, previewDelayMs: 550,
  startupDestination: "home", rememberFilters: true, hideWatched: false,
  playbackEpisodeOrder: "sequential", seriesNextUpOrder: "unwatched",
}

export function useViewing() {
  const { data: status } = useStatus()
  return useQuery({ ...viewingQueryOptions(accountKey(status)), enabled: Boolean(status?.authenticated) })
}

export function concealEpisode<T extends ItemSummary>(item: T, i18n: Translator = defaultTranslator): T {
  return {
    ...item,
    name: i18n.t("common.unwatchedEpisode"),
    originalTitle: null,
    overview: null,
    primaryImageTag: null,
    thumbImageTag: null,
    backdropImageTag: null,
    logoImageTag: null,
  }
}

export const ViewingContext = createContext<ViewingSettings | null>(DEFAULT_VIEWING)

export function useUnwatchedSpoilerProtection() {
  return useContext(ViewingContext)?.spoilerProtection !== false
}

export function useSpoilerProtection(item: ItemSummary | undefined) {
  const protecting = useUnwatchedSpoilerProtection()
  return Boolean(item?.kind === "Episode" && !item.played && protecting)
}
