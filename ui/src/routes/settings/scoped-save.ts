import type { QueryClient } from "@tanstack/react-query"
import { useMemo } from "react"
import { useSourceDraft } from "@/hooks/use-source-draft"
import {
  api,
  playerSettingsWrite,
  viewingSettingsWrite,
  type ApplicationSettingsWrite,
  type ClientSettings,
  type PlayerComfort,
  type PlayerSettings,
  type Status,
  type ViewingSettings,
} from "@/lib/api"
import { sameJson } from "@/lib/json"
import { queryKeys } from "@/lib/query-client"
import { accountKey, useStatus } from "@/lib/session-queries"
import { useSettings } from "@/lib/settings-queries"
import { useViewing } from "@/lib/viewing"

export type PlaybackViewingSlice = Pick<
  ViewingSettings,
  | "resumeRewindSeconds"
  | "nextEpisode"
  | "countdownSeconds"
  | "episodeLimit"
  | "playbackEpisodeOrder"
  | "seriesNextUpOrder"
  | "spoilerProtection"
>

export type AudioSubtitleViewingSlice = Pick<
  ViewingSettings,
  "audioLanguages" | "preferOriginalAudio" | "subtitleLanguages" | "subtitleMode"
>

export type AppearanceViewingSlice = Pick<
  ViewingSettings,
  "textScale" | "posterSize" | "previewDelayMs"
>

export type GeneralViewingSlice = Pick<
  ViewingSettings,
  "startupDestination" | "rememberFilters" | "hideWatched"
>

export type SubtitleComfortSlice = Pick<
  PlayerComfort,
  "subtitleSize" | "subtitleOutline" | "subtitleBackground" | "subtitlePosition"
>

export type PlayerControlComfortSlice = Pick<
  PlayerComfort,
  | "seekBackSeconds"
  | "seekForwardSeconds"
  | "pauseKey"
  | "muteKey"
  | "fullscreenKey"
  | "seekBackKey"
  | "seekForwardKey"
  | "stopKey"
  | "subtitlesKey"
  | "seekBackThirtyKey"
  | "seekForwardThirtyKey"
>

export type PlayerControlsSlice = Pick<
  PlayerSettings,
  "playerBackend" | "mpvPath" | "markWatchedNext" | "sdrToHdr"
> & {
  comfort: PlayerControlComfortSlice
}

export type GeneralApplicationSlice = Pick<
  ApplicationSettingsWrite,
  "language" | "closeBehavior" | "logLevel"
>

export function pickPlaybackViewing(source: ViewingSettings): PlaybackViewingSlice {
  return {
    resumeRewindSeconds: source.resumeRewindSeconds,
    nextEpisode: source.nextEpisode,
    countdownSeconds: source.countdownSeconds,
    episodeLimit: source.episodeLimit,
    playbackEpisodeOrder: source.playbackEpisodeOrder,
    seriesNextUpOrder: source.seriesNextUpOrder,
    spoilerProtection: source.spoilerProtection,
  }
}

export function pickAudioSubtitleViewing(source: ViewingSettings): AudioSubtitleViewingSlice {
  return {
    audioLanguages: source.audioLanguages,
    preferOriginalAudio: source.preferOriginalAudio,
    subtitleLanguages: source.subtitleLanguages,
    subtitleMode: source.subtitleMode,
  }
}

export function pickAppearanceViewing(source: ViewingSettings): AppearanceViewingSlice {
  return {
    textScale: source.textScale,
    posterSize: source.posterSize,
    previewDelayMs: source.previewDelayMs,
  }
}

export function pickGeneralViewing(source: ViewingSettings): GeneralViewingSlice {
  return {
    startupDestination: source.startupDestination,
    rememberFilters: source.rememberFilters,
    hideWatched: source.hideWatched,
  }
}

export function pickSubtitleComfort(source: PlayerComfort): SubtitleComfortSlice {
  return {
    subtitleSize: source.subtitleSize,
    subtitleOutline: source.subtitleOutline,
    subtitleBackground: source.subtitleBackground,
    subtitlePosition: source.subtitlePosition,
  }
}

function pickPlayerControlComfort(source: PlayerComfort): PlayerControlComfortSlice {
  return {
    seekBackSeconds: source.seekBackSeconds,
    seekForwardSeconds: source.seekForwardSeconds,
    pauseKey: source.pauseKey,
    muteKey: source.muteKey,
    fullscreenKey: source.fullscreenKey,
    seekBackKey: source.seekBackKey,
    seekForwardKey: source.seekForwardKey,
    stopKey: source.stopKey,
    subtitlesKey: source.subtitlesKey,
    seekBackThirtyKey: source.seekBackThirtyKey,
    seekForwardThirtyKey: source.seekForwardThirtyKey,
  }
}

export function pickPlayerControls(
  source: Pick<PlayerSettings, "playerBackend" | "mpvPath" | "markWatchedNext" | "sdrToHdr" | "comfort">,
): PlayerControlsSlice {
  return {
    playerBackend: source.playerBackend,
    mpvPath: source.mpvPath,
    markWatchedNext: source.markWatchedNext,
    sdrToHdr: source.sdrToHdr,
    comfort: pickPlayerControlComfort(source.comfort),
  }
}

export function pickGeneralApplication(source: ApplicationSettingsWrite): GeneralApplicationSlice {
  return {
    language: source.language,
    closeBehavior: source.closeBehavior,
    logLevel: source.logLevel,
  }
}

export function ensureAccountUnchanged(
  cache: QueryClient,
  expectedAccount: string,
  message: string,
) {
  if (accountKey(cache.getQueryData<Status>(queryKeys.status)) !== expectedAccount) {
    throw new Error(message)
  }
}

export type ScopedPlayerPatch = Partial<Omit<PlayerSettings, "comfort" | "playerConfigured" | "mpvVersion">> & {
  comfort?: Partial<PlayerComfort>
}

export async function patchScopedPlayer(
  cache: QueryClient,
  fallback: ClientSettings,
  patch: ScopedPlayerPatch,
): Promise<ClientSettings> {
  const latest = cache.getQueryData<ClientSettings>(queryKeys.settings) ?? fallback
  const nextComfort: PlayerComfort = patch.comfort
    ? { ...latest.client.player.comfort, ...patch.comfort }
    : latest.client.player.comfort
  const nextPlayer: PlayerSettings = {
    ...latest.client.player,
    ...patch,
    comfort: nextComfort,
  }
  const saved = await api.settingsPatch.player(playerSettingsWrite(nextPlayer))
  cache.setQueryData(queryKeys.settings, saved)
  return saved
}

export async function patchScopedApplication(
  cache: QueryClient,
  fallback: ClientSettings,
  patch: Partial<ApplicationSettingsWrite>,
): Promise<ClientSettings> {
  const latest = cache.getQueryData<ClientSettings>(queryKeys.settings) ?? fallback
  const nextApplication: ApplicationSettingsWrite = {
    ...latest.client.application,
    ...patch,
  }
  const saved = await api.settingsPatch.application(nextApplication)
  cache.setQueryData(queryKeys.settings, saved)
  return saved
}

export function useScopedSettingsContext<Slice>(pick: (viewing: ViewingSettings) => Slice) {
  const statusQuery = useStatus()
  const status = statusQuery.data
  const signedIn = Boolean(status?.authenticated)
  const account = accountKey(status)
  const settingsQuery = useSettings()
  const viewingQuery = useViewing()
  const viewingSource = useMemo(
    () => (viewingQuery.data ? pick(viewingQuery.data) : undefined),
    [viewingQuery.data, pick],
  )
  const [viewingDraft, setViewingDraft, , acceptViewing] = useSourceDraft(viewingSource, account)
  return {
    statusQuery,
    status,
    signedIn,
    account,
    settingsQuery,
    settings: settingsQuery.data,
    viewingQuery,
    viewingSource,
    viewingDraft,
    setViewingDraft,
    acceptViewing,
  }
}

function applyChangedViewing(
  current: ViewingSettings,
  patch: Partial<ViewingSettings>,
  baseline?: Partial<ViewingSettings>,
): ViewingSettings {
  if (!baseline) return { ...current, ...patch }
  const pick = <Key extends keyof ViewingSettings>(key: Key): ViewingSettings[Key] => {
    const patchValue = patch[key]
    return patchValue !== undefined && !sameJson(patchValue, baseline[key])
      ? patchValue
      : current[key]
  }
  return {
    spoilerProtection: pick("spoilerProtection"),
    nextEpisode: pick("nextEpisode"),
    countdownSeconds: pick("countdownSeconds"),
    episodeLimit: pick("episodeLimit"),
    audioLanguages: pick("audioLanguages"),
    subtitleLanguages: pick("subtitleLanguages"),
    preferOriginalAudio: pick("preferOriginalAudio"),
    subtitleMode: pick("subtitleMode"),
    resumeRewindSeconds: pick("resumeRewindSeconds"),
    textScale: pick("textScale"),
    posterSize: pick("posterSize"),
    previewDelayMs: pick("previewDelayMs"),
    startupDestination: pick("startupDestination"),
    rememberFilters: pick("rememberFilters"),
    hideWatched: pick("hideWatched"),
    playbackEpisodeOrder: pick("playbackEpisodeOrder"),
    seriesNextUpOrder: pick("seriesNextUpOrder"),
  }
}

export async function patchScopedViewing<Slice extends Partial<ViewingSettings>>(
  cache: QueryClient,
  account: string,
  accountChangedMessage: string,
  patch: Slice,
  baseline?: Slice,
): Promise<ViewingSettings> {
  ensureAccountUnchanged(cache, account, accountChangedMessage)
  const current = await api.viewing()
  ensureAccountUnchanged(cache, account, accountChangedMessage)
  const next = applyChangedViewing(current, patch, baseline)
  const saved = await api.saveViewing(viewingSettingsWrite(next, current))
  ensureAccountUnchanged(cache, account, accountChangedMessage)
  cache.setQueryData(queryKeys.viewing(account), saved)
  return saved
}
