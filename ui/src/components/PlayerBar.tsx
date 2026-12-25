import { useI18n, type Translator } from "@/lib/i18n"
import { normalizeShortcut, shortcutFromEvent, shortcutLabel } from "@/lib/player-shortcuts"
import { useSpoilerProtection } from "@/lib/viewing"
import {
  AudioLines,
  Captions,
  ChevronLeft,
  ChevronRight,
  FastForward,
  LoaderCircle,
  Maximize,
  MoreHorizontal,
  Pause,
  Play,
  Rewind,
  Settings,
  Square,
} from "lucide-react"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  STREAMING_QUALITIES,
  TICKS_PER_MS,
  imageUrl,
  qualityLabel,
  type PlayerCommand,
  type PlayerSkipSegment,
  type PlayerState,
  type PlayerTrack,
  type StreamingQualityId,
} from "@/lib/api"
import {
  formatBitrate,
  formatCodec,
  formatFileSize,
  formatResolution,
  formatVideoRange,
} from "@/lib/format"
import { useItem, useMediaInfo } from "@/lib/item-queries"
import {
  useChangePlaybackQuality,
  usePlaybackNeighbors,
  usePlayNeighbor,
  usePatchPlayerState,
  usePendingSeekPosition,
  usePlayerCommand,
  usePlayerState,
  useSeekCommands,
} from "@/lib/playback-queries"
import { useSettings } from "@/lib/settings-queries"
import { SUBTITLES_OFF, TrackMenu, TrackSubmenu, type TrackChoices } from "@/components/player/TrackMenu"
import { TuningMenu, type PlaybackTuning } from "@/components/player/TuningMenu"
import { AudioPlayerBar } from "@/components/player/AudioPlayerBar"
import { VolumeControl } from "@/components/player/VolumeControl"
import { Timeline } from "@/components/player/Timeline"
import { currentChapter, formatClock, trackLabel } from "@/components/player/format"

const TIME_DISPLAY_KEY = "mediaflick.player.time-display"

function savedTimeDisplay() {
  try {
    return window.localStorage.getItem(TIME_DISPLAY_KEY)
  } catch {
    return null
  }
}

function saveTimeDisplay(value: "elapsed" | "remaining") {
  try {
    window.localStorage.setItem(TIME_DISPLAY_KEY, value)
  } catch {
  }
}

function withShortcuts(label: string, fixed: string[], bindings: (string | null | undefined)[] = [], i18n?: Translator) {
  const keys = [...fixed, ...bindings.filter((binding): binding is string => Boolean(binding)).map(shortcutLabel)]
  const unique = keys.filter((key, index) => keys.indexOf(key) === index)
  if (!unique.length) return label
  const joiner = i18n ? i18n.t("player.shortcutJoiner") : " or "
  return i18n
    ? i18n.t("player.withShortcuts", { label, keys: unique.join(joiner) })
    : `${label} (${unique.join(joiner)})`
}

function playMethodLabel(method: string | null | undefined, i18n: Translator) {
  switch (method) {
    case "DirectPlay":
      return i18n.t("player.playMethod.directPlay")
    case "DirectStream":
      return i18n.t("player.playMethod.directStream")
    case "Transcode":
      return i18n.t("player.playMethod.transcoding")
    default:
      return method ?? i18n.t("player.playMethod.unavailable")
  }
}

function segmentLabel(segment: PlayerSkipSegment, i18n: Translator) {
  switch (segment.segmentType) {
    case "intro":
      return i18n.t("player.segment.intro")
    case "outro":
      return i18n.t("player.segment.outro")
    case "recap":
      return i18n.t("player.segment.recap")
    case "commercial":
      return i18n.t("player.segment.commercial")
  }
}

const DEFAULT_TUNING: PlaybackTuning = {
  audioDelay: "0",
  subtitleDelay: "0",
  subtitleScale: "1",
  videoFit: "fit",
  videoAspect: "source",
  toneMapping: "auto",
  deinterlace: false,
}

function isStreamingQuality(value: string): value is StreamingQualityId {
  return STREAMING_QUALITIES.some((quality) => quality.id === value)
}

function ActivePlayerBar({
  player,
  onMenuOpenChange,
}: {
  player: PlayerState
  onMenuOpenChange?: (open: boolean) => void
}) {
  const i18n = useI18n()
  const { t } = i18n
  const command = usePlayerCommand()
  const pendingPositionMs = usePendingSeekPosition(player)
  const { seekTo, seekBy } = useSeekCommands()
  const patchPlayerState = usePatchPlayerState()
  const neighborPlayback = usePlayNeighbor()
  const qualityChange = useChangePlaybackQuality()
  const settings = useSettings()
  const builtIn = settings.data?.client.player.playerBackend === "libmpv"
  const comfort = builtIn
    ? settings.data?.client.player.comfort ?? settings.data?.defaults?.client.player.comfort
    : settings.data?.defaults?.client.player.comfort
  const seekBackSeconds = comfort?.seekBackSeconds ?? 10
  const seekForwardSeconds = comfort?.seekForwardSeconds ?? 30
  const seekBackMs = seekBackSeconds * 1000
  const seekForwardMs = seekForwardSeconds * 1000
  const [scrubMs, setScrubMs] = useState<number | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [showRemaining, setShowRemaining] = useState(
    () => savedTimeDisplay() === "remaining",
  )
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null)
  const [qualityOverride, setQualityOverride] = useState<StreamingQualityId | null>(null)
  const [tuning, setTuning] = useState(() => ({...DEFAULT_TUNING, subtitleScale:String((comfort?.subtitleSize ?? 100) / 100)}))
  const feedbackTimer = useRef<number | undefined>(undefined)
  const itemId = player.itemId ?? undefined
  const { data: item } = useItem(itemId)
  const media = useMediaInfo(itemId)
  const neighbors = usePlaybackNeighbors(itemId, item?.kind === "Episode")
  const hideNextTitle = useSpoilerProtection(neighbors.data?.next ?? undefined)

  useEffect(
    () => () => {
      if (feedbackTimer.current !== undefined) window.clearTimeout(feedbackTimer.current)
    },
    [],
  )

  const duration = player.durationMs ?? 0
  const position = scrubMs ?? pendingPositionMs ?? player.positionMs ?? 0
  const paused = Boolean(player.paused)
  const volume = volumeDraft ?? player.volume ?? 100
  const muted = Boolean(player.mute)
  const chapters = player.chapters ?? []
  const segments = player.skipSegments ?? []
  const chapter = currentChapter(chapters, position)
  const activeSegment = segments.find(
    (segment) =>
      position >= segment.startTicks / TICKS_PER_MS && position < segment.endTicks / TICKS_PER_MS,
  )
  const audioTracks = player.tracks?.filter((track) => track.kind === "audio") ?? []
  const subtitleTracks = player.tracks?.filter((track) => track.kind === "subtitle") ?? []
  const selectedAudio = audioTracks.find((track) => track.selected)
  const selectedSubtitle = subtitleTracks.find((track) => track.selected)
  const episode =
    item?.kind === "Episode" && item.parentIndexNumber != null && item.indexNumber != null
      ? `S${item.parentIndexNumber}E${item.indexNumber}`
      : null
  const title = item?.kind === "Episode" ? (item.seriesName ?? item.name) : (item?.name ?? t("playback.playing"))
  const subtitle = item?.kind === "Episode" ? [episode, item.name].filter(Boolean).join(" · ") : null
  const source =
    media.data?.sources?.find((candidate) => candidate.id === player.mediaSourceId) ??
    media.data?.sources?.[0]
  const video = source?.video[0]
  const selectedQuality =
    qualityOverride ?? settings.data?.client?.playback?.streamingQuality ?? "auto"

  const showAction = (message: string) => {
    setFeedback(message)
    if (feedbackTimer.current !== undefined) window.clearTimeout(feedbackTimer.current)
    feedbackTimer.current = window.setTimeout(() => setFeedback(null), 1400)
  }

  const send = (nextCommand: PlayerCommand, message?: string) => {
    command.mutate(nextCommand)
    if (message) showAction(message)
  }

  const seek = (value: number) => {
    setScrubMs(null)
    seekTo(player, value)
  }

  const relativeSeek = (deltaMs: number) => {
    setScrubMs(null)
    seekBy(player, deltaMs)
    const seconds = Math.abs(deltaMs) / 1000
    showAction(
      deltaMs < 0
        ? t("player.backSeconds", { seconds })
        : t("player.forwardSeconds", { seconds }),
    )
  }

  const togglePause = () => {
    patchPlayerState({ paused: !paused })
    send({ command: paused ? "resume" : "pause" }, paused ? t("playback.playing") : t("player.paused"))
  }

  const toggleMute = () => {
    patchPlayerState({ mute: !muted })
    send(
      { command: "set-mute", mute: !muted },
      muted ? t("player.volumePercent", { percent: Math.round(volume) }) : t("player.muted"),
    )
  }

  const setVolume = (value: number) => {
    setVolumeDraft(null)
    patchPlayerState({ volume: value, mute: false })
    if (muted) command.mutate({ command: "set-mute", mute: false })
    send({ command: "set-volume", volume: value }, t("player.volumePercent", { percent: Math.round(value) }))
  }

  const selectTrack = (kind: PlayerTrack["kind"], id: number | null) => {
    const tracks = player.tracks?.map((track) =>
      track.kind === kind ? { ...track, selected: track.id === id } : track,
    )
    patchPlayerState({ tracks })
    if (kind === "audio" && id != null) {
      send({ command: "set-audio-track", audioTrack: id }, t("player.audioTrackChanged"))
      return
    }
    send(
      { command: "set-subtitle-track", subtitleTrack: id },
      id === null ? t("player.subtitlesOff") : t("player.subtitlesChanged"),
    )
  }

  const tune = (patch: Partial<PlaybackTuning>, nextCommand: PlayerCommand, message: string) => {
    setTuning((current) => ({ ...current, ...patch }))
    send(nextCommand, message)
  }

  const toggleTimeDisplay = () => {
    const next = !showRemaining
    setShowRemaining(next)
    saveTimeDisplay(next ? "remaining" : "elapsed")
  }

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : null
    if (
      target?.isContentEditable ||
      target?.matches("input, textarea, select, [role='slider'], [role='menuitemradio']")
    ) {
      return
    }
    if (event.repeat || event.isComposing || target?.closest("[role=dialog], [role=menu], [role=listbox], [data-shortcut-recorder]")) return
    const binding = shortcutFromEvent(event)
    if (!binding) return
    const matches = (key: string | null | undefined) => Boolean(key) && normalizeShortcut(key ?? "") === binding
    if (binding === "SPACE" && target?.closest("button, a")) return
    if (builtIn && matches(settings.data?.client.player.markWatchedNext)) {
      event.preventDefault()
      send({ command: "mark-watched-next" }, t("player.markedWatched"))
    } else if (binding === "SPACE" || matches(comfort?.pauseKey)) {
      event.preventDefault()
      togglePause()
    } else if (binding === "LEFT" || matches(comfort?.seekBackKey)) {
      event.preventDefault()
      relativeSeek(-seekBackMs)
    } else if (binding === "RIGHT" || matches(comfort?.seekForwardKey)) {
      event.preventDefault()
      relativeSeek(seekForwardMs)
    } else if (matches(comfort?.muteKey)) {
      event.preventDefault()
      toggleMute()
    } else if (matches(comfort?.fullscreenKey)) {
      event.preventDefault()
      send({ command: "toggle-fullscreen" }, t("player.fullscreenToggled"))
    } else if (builtIn && matches(comfort?.stopKey)) {
      event.preventDefault()
      send({ command: "stop" }, t("player.playbackStopped"))
    } else if (builtIn && matches(comfort?.subtitlesKey)) {
      event.preventDefault()
      send({ command: "toggle-subtitles" }, t("player.subtitlesToggled"))
    } else if (builtIn && matches(comfort?.seekBackThirtyKey)) {
      event.preventDefault()
      relativeSeek(-30_000)
    } else if (builtIn && matches(comfort?.seekForwardThirtyKey)) {
      event.preventDefault()
      relativeSeek(30_000)
    }
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKeyDown(event)
    window.addEventListener("keydown", listener)
    return () => window.removeEventListener("keydown", listener)
  }, [])

  const audioChoices: TrackChoices = {
    tracks: audioTracks,
    value: selectedAudio ? String(selectedAudio.id) : "",
    onValueChange: (value) => selectTrack("audio", Number(value)),
  }
  const subtitleChoices: TrackChoices = {
    tracks: subtitleTracks,
    value: selectedSubtitle ? String(selectedSubtitle.id) : SUBTITLES_OFF,
    allowOff: true,
    onValueChange: (value) => selectTrack("subtitle", value === SUBTITLES_OFF ? null : Number(value)),
  }

  const timeText = showRemaining
    ? `-${formatClock(Math.max(0, duration - position))}`
    : `${formatClock(position)} / ${formatClock(duration)}`

  return (
    <footer className="player-bar relative z-20 flex shrink-0 items-center gap-2 border-t border-white/8 bg-card/92 px-3 py-2.5 shadow-[0_-16px_40px_rgba(0,0,0,0.28)] backdrop-blur-xl sm:gap-3 sm:px-4">
      {player.diagnostics?.buffering && (
        <div
          role="status"
          className="pointer-events-none absolute bottom-full left-1/2 mb-8 flex -translate-x-1/2 items-center gap-2 rounded-md border border-edge bg-scrim/82 px-4 py-2 text-sm font-medium text-white shadow-xl"
        >
          <LoaderCircle className="size-4 animate-spin" />
          {t("player.buffering")}
        </div>
      )}
      {feedback && !player.diagnostics?.buffering && (
        <div
          role="status"
          className="pointer-events-none absolute bottom-full left-1/2 mb-8 -translate-x-1/2 rounded-md border border-edge bg-scrim/82 px-4 py-2 text-sm font-medium text-white shadow-xl"
        >
          {feedback}
        </div>
      )}

      {item?.primaryImageTag && (
        <img src={imageUrl(item)} alt="" className="hidden h-12 w-8 shrink-0 rounded object-cover 2xl:block" />
      )}

      <div className="hidden min-w-0 basis-52 xl:block">
        {itemId ? (
          <Link to={`/item/${encodeURIComponent(itemId)}`} className="block truncate font-medium">
            {title}
          </Link>
        ) : (
          <span className="block truncate font-medium">{title}</span>
        )}
        <div className="truncate text-xs text-muted-foreground">
          {[subtitle, chapter?.title].filter(Boolean).join(" · ")}
        </div>
      </div>

      <Button
        variant="ghost"
        size="icon"
        title={neighbors.data?.previous ? t("player.previousEpisodeTitle", { name: neighbors.data.previous.name }) : t("playback.noPreviousEpisode")}
        aria-label={t("player.previousEpisode")}
        disabled={!neighbors.data?.previous || neighborPlayback.isPending}
        onClick={() => itemId && neighborPlayback.mutate({ itemId, direction: "previous" })}
        className="hidden lg:inline-flex"
      >
        <ChevronLeft className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        title={withShortcuts(t("player.backSeconds", { seconds: seekBackSeconds }), ["←"], [comfort?.seekBackKey], i18n)}
        aria-label={t("player.backSeconds", { seconds: seekBackSeconds })}
        onClick={() => relativeSeek(-seekBackMs)}
        className="hidden sm:inline-flex"
      >
        <Rewind className="size-4" />
      </Button>
      <Button
        variant="secondary"
        size="icon"
        title={withShortcuts(paused ? t("common.resume") : t("common.pause"), ["Space"], [comfort?.pauseKey], i18n)}
        aria-label={paused ? t("common.resume") : t("common.pause")}
        onClick={togglePause}
      >
        {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        title={withShortcuts(t("player.forwardSeconds", { seconds: seekForwardSeconds }), ["→"], [comfort?.seekForwardKey], i18n)}
        aria-label={t("player.forwardSeconds", { seconds: seekForwardSeconds })}
        onClick={() => relativeSeek(seekForwardMs)}
        className="hidden sm:inline-flex"
      >
        <FastForward className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        title={neighbors.data?.next ? t("player.nextEpisodeTitle", { name: hideNextTitle ? t("common.unwatchedEpisode") : neighbors.data.next.name }) : t("playback.noNextEpisode")}
        aria-label={t("player.nextEpisode")}
        disabled={!neighbors.data?.next || neighborPlayback.isPending}
        onClick={() => itemId && neighborPlayback.mutate({ itemId, direction: "next" })}
        className="hidden lg:inline-flex"
      >
        <ChevronRight className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        title={withShortcuts(t("common.stop"), [], builtIn ? [comfort?.stopKey] : [], i18n)}
        aria-label={t("common.stop")}
        onClick={() => send({ command: "stop" })}
        className="hidden 2xl:inline-flex"
      >
        <Square className="size-4" />
      </Button>

      <Timeline
        position={position}
        duration={duration}
        chapters={chapters}
        segments={segments}
        bufferedUntil={player.diagnostics?.bufferedUntilMs ?? null}
        trickplay={
          player.itemId && source?.trickplay
            ? {
                itemId: player.itemId,
                mediaSourceId: source.id ?? null,
                info: source.trickplay,
              }
            : null
        }
        onScrub={setScrubMs}
        onSeek={seek}
      />

      {activeSegment && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            seek(activeSegment.endTicks / TICKS_PER_MS)
            showAction(t("player.skippedSegment", { segment: segmentLabel(activeSegment, i18n) }))
          }}
          className="hidden shrink-0 md:inline-flex"
        >
          {t("player.skipSegment", { segment: segmentLabel(activeSegment, i18n) })}
        </Button>
      )}

      <Button
        variant="ghost"
        size="sm"
        className="hidden h-auto shrink-0 px-1 text-xs font-normal tabular-nums text-muted-foreground hover:text-foreground md:inline-flex"
        title={t("player.timeToggleTitle")}
        aria-label={t("player.timeToggleAria", { time: timeText })}
        onClick={toggleTimeDisplay}
      >
        {timeText}
      </Button>

      <div className="hidden w-32 shrink-0 items-center gap-2 xl:flex">
        <VolumeControl
          muted={muted}
          volume={volume}
          muteTitle={withShortcuts(muted ? t("player.unmute") : t("player.mute"), [], [comfort?.muteKey], i18n)}
          onToggleMute={toggleMute}
          onVolumeDraft={setVolumeDraft}
          onVolumeCommit={setVolume}
        />
      </div>

      {audioTracks.length > 1 && (
        <div className="hidden 2xl:block">
          <TrackMenu
            icon={<AudioLines className="size-4" />}
            label={t("player.audioTrack")}
            onOpenChange={onMenuOpenChange}
            {...audioChoices}
          />
        </div>
      )}
      {subtitleTracks.length > 0 && (
        <div className="hidden 2xl:block">
          <TrackMenu
            icon={<Captions className="size-4" />}
            label={t("player.subtitles")}
            onOpenChange={onMenuOpenChange}
            {...subtitleChoices}
          />
        </div>
      )}

      <DropdownMenu onOpenChange={onMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="icon" title={t("player.settings")} aria-label={t("player.settings")}>
            <Settings className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" sideOffset={10} className="w-72">
          <DropdownMenuLabel>{t("player.settings")}</DropdownMenuLabel>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{t("player.quality")}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-80 overflow-y-auto">
              <DropdownMenuRadioGroup
                value={selectedQuality}
                onValueChange={(value) => {
                  if (!itemId || !isStreamingQuality(value)) return
                  const quality = value
                  setQualityOverride(quality)
                  qualityChange.mutate({ itemId, positionMs: position, quality })
                  showAction(t("player.qualityAction", { quality: qualityLabel(quality, i18n) ?? "" }))
                }}
              >
                {STREAMING_QUALITIES.map((quality) => (
                  <DropdownMenuRadioItem key={quality.id} value={quality.id}>
                    {qualityLabel(quality.id, i18n) ?? quality.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <TuningMenu tuning={tuning} onChange={tune} />
          {chapters.length > 0 && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>{t("player.chapters")}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-80 overflow-y-auto">
                {chapters.map((entry, index) => (
                  <DropdownMenuItem key={`${entry.startMs}-${index}`} onSelect={() => seek(entry.startMs)}>
                    <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {formatClock(entry.startMs)}
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t("player.information")}</DropdownMenuLabel>
          <div className="space-y-1 px-2 pb-2 text-xs text-muted-foreground">
            <div>{playMethodLabel(player.playMethod, i18n)}</div>
            <div>{qualityLabel(selectedQuality, i18n) ?? t("player.automaticQuality")}</div>
            {video && (
              <div>
                {[formatResolution(video), formatVideoRange(video), formatCodec(video.codec)]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
            {source && (
              <div>
                {[source.container?.toUpperCase(), formatBitrate(source.bitrate, i18n), formatFileSize(source.size, i18n)]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
            {selectedAudio && <div>{trackLabel(selectedAudio, audioTracks.indexOf(selectedAudio), i18n)}</div>}
            {(player.diagnostics?.currentVo || player.diagnostics?.gpuContext || player.diagnostics?.hwdecCurrent) && (
              <div>
                {[
                  [player.diagnostics.currentVo, player.diagnostics.gpuContext].filter(Boolean).join("/"),
                  player.diagnostics.hwdecCurrent && player.diagnostics.hwdecCurrent !== "no"
                    ? player.diagnostics.hwdecInterop
                      ? t("player.diag.hwdecWithInterop", {
                          codec: player.diagnostics.hwdecCurrent,
                          interop: player.diagnostics.hwdecInterop,
                        })
                      : t("player.diag.hwdec", { codec: player.diagnostics.hwdecCurrent })
                    : t("player.diag.softwareDecode"),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
            {(player.diagnostics?.videoWidth != null || player.diagnostics?.videoPixelFormat || player.diagnostics?.videoPrimaries) && (
              <div>
                {[
                  player.diagnostics.videoWidth != null && player.diagnostics.videoHeight != null
                    ? `${player.diagnostics.videoWidth}×${player.diagnostics.videoHeight}`
                    : null,
                  player.diagnostics.videoPixelFormat,
                  [player.diagnostics.videoPrimaries, player.diagnostics.videoGamma].filter(Boolean).join("/"),
                  player.diagnostics.videoSigPeak != null && player.diagnostics.videoSigPeak > 0
                    ? t("player.diag.nits", { value: Math.round(player.diagnostics.videoSigPeak * 203) })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
            {(player.diagnostics?.audioChannels || player.diagnostics?.audioSampleRate != null || player.diagnostics?.audioFormat) && (
              <div>
                {[
                  player.diagnostics.audioChannels,
                  player.diagnostics.audioSampleRate != null
                    ? t("player.diag.khz", { value: (player.diagnostics.audioSampleRate / 1000).toFixed(1) })
                    : null,
                  player.diagnostics.audioFormat,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
            {(player.diagnostics?.frameRate != null ||
              player.diagnostics?.droppedFrames != null ||
              player.diagnostics?.decoderDroppedFrames != null ||
              player.diagnostics?.mistimedFrames != null ||
              player.diagnostics?.avsyncMs != null ||
              player.diagnostics?.vsyncJitter != null) && (
              <div>
                {[
                  player.diagnostics.frameRate == null
                    ? null
                    : t("player.diag.fps", { value: player.diagnostics.frameRate.toFixed(2) }),
                  player.diagnostics.droppedFrames == null
                    ? null
                    : t("player.diag.droppedFrames", { count: player.diagnostics.droppedFrames }),
                  player.diagnostics.decoderDroppedFrames
                    ? t("player.diag.decoderDropped", { count: player.diagnostics.decoderDroppedFrames })
                    : null,
                  player.diagnostics.mistimedFrames
                    ? t("player.diag.mistimed", { count: player.diagnostics.mistimedFrames })
                    : null,
                  player.diagnostics.avsyncMs == null
                    ? null
                    : t("player.diag.avsync", { value: player.diagnostics.avsyncMs.toFixed(1) }),
                  player.diagnostics.vsyncJitter == null
                    ? null
                    : t("player.diag.jitter", { value: (player.diagnostics.vsyncJitter * 100).toFixed(2) }),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
            <div>{t("player.diag.chaptersAndSegments", { chapters: chapters.length, segments: segments.length })}</div>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>

      <Button
        variant="secondary"
        size="icon"
        title={withShortcuts(t("player.fullscreenToggle"), [], [comfort?.fullscreenKey], i18n)}
        aria-label={t("player.fullscreenToggle")}
        onClick={() => send({ command: "toggle-fullscreen" }, t("player.fullscreenToggled"))}
        className="hidden sm:inline-flex"
      >
        <Maximize className="size-4" />
      </Button>

      <DropdownMenu onOpenChange={onMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" title={t("player.moreControls")} aria-label={t("player.moreControls")} className="2xl:hidden">
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" sideOffset={10} className="w-64">
          <DropdownMenuItem onSelect={() => relativeSeek(-seekBackMs)}>{t("player.backSeconds", { seconds: seekBackSeconds })}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => relativeSeek(seekForwardMs)}>{t("player.forwardSeconds", { seconds: seekForwardSeconds })}</DropdownMenuItem>
          <DropdownMenuItem disabled={!neighbors.data?.previous} onSelect={() => itemId && neighborPlayback.mutate({ itemId, direction: "previous" })}>
            {t("player.previousEpisode")}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!neighbors.data?.next} onSelect={() => itemId && neighborPlayback.mutate({ itemId, direction: "next" })}>
            {t("player.nextEpisode")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{t("player.volume")}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-56 p-3">
              <div className="flex items-center gap-3">
                <VolumeControl
                  muted={muted}
                  volume={volume}
                  onToggleMute={toggleMute}
                  onVolumeDraft={setVolumeDraft}
                  onVolumeCommit={setVolume}
                />
                <span className="w-8 text-right text-xs tabular-nums">{Math.round(volume)}</span>
              </div>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {audioTracks.length > 1 && <TrackSubmenu label={t("player.audioTrack")} {...audioChoices} />}
          {subtitleTracks.length > 0 && <TrackSubmenu label={t("player.subtitles")} {...subtitleChoices} />}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => send({ command: "stop" })}>
            {t("player.stopPlayback")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </footer>
  )
}

export function PlayerBar({ onMenuOpenChange }: { onMenuOpenChange?: (open: boolean) => void }) {
  const { data: player } = usePlayerState()
  if (!player?.active) return null
  if (player.nowPlaying?.kind === "audio") return <AudioPlayerBar player={player} audio={player.nowPlaying} />
  return <ActivePlayerBar key={player.playbackId ?? player.itemId} player={player} onMenuOpenChange={onMenuOpenChange} />
}
