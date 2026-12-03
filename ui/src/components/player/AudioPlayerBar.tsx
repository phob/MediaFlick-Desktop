import { LoaderCircle, Music, Pause, Play, SkipBack, SkipForward, Square } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router-dom"
import { VolumeControl } from "@/components/player/VolumeControl"
import { Timeline } from "@/components/player/Timeline"
import { formatClock } from "@/components/player/format"
import { Button } from "@/components/ui/button"
import { imageUrl, TICKS_PER_MS, type AudioNowPlaying, type PlayerState } from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import { usePatchPlayerState, usePendingSeekPosition, usePlayerCommand, useSeekCommands } from "@/lib/playback-queries"

export function AudioPlayerBar({ player, audio }: { player: PlayerState; audio: AudioNowPlaying }) {
  const { t } = useI18n()
  const command = usePlayerCommand()
  const pendingPositionMs = usePendingSeekPosition(player)
  const { seekTo } = useSeekCommands()
  const patchPlayerState = usePatchPlayerState()
  const [scrubMs, setScrubMs] = useState<number | null>(null)
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null)
  const current = audio.current
  const loading = audio.phase !== "playing"
  const duration = player.durationMs ?? (current.runtimeTicks ?? 0) / TICKS_PER_MS
  const position = scrubMs ?? pendingPositionMs ?? player.positionMs
  const paused = player.paused
  const volume = volumeDraft ?? player.volume ?? 100
  const muted = Boolean(player.mute)
  const artwork = current.artwork
  const artists = current.artists.join(", ")
  const upNext = audio.next ? t("player.upNext", { title: audio.next.title }) : null

  const togglePause = () => {
    patchPlayerState({ paused: !paused })
    command.mutate({ command: paused ? "resume" : "pause" })
  }
  const seek = (value: number) => {
    setScrubMs(null)
    seekTo(player, value)
  }
  const toggleMute = () => {
    patchPlayerState({ mute: !muted })
    command.mutate({ command: "set-mute", mute: !muted })
  }
  const setVolume = (value: number) => {
    setVolumeDraft(null)
    patchPlayerState({ volume: value, mute: false })
    if (muted) command.mutate({ command: "set-mute", mute: false })
    command.mutate({ command: "set-volume", volume: value })
  }

  return (
    <footer
      aria-label={t("player.nowPlaying")}
      className="player-bar relative z-20 flex shrink-0 items-center gap-2 border-t border-edge bg-card/92 px-3 py-2.5 shadow-[0_-16px_40px_rgba(0,0,0,0.28)] backdrop-blur-xl sm:gap-3 sm:px-4"
    >
      <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded bg-muted">
        {artwork ? (
          <img src={imageUrl({ id: artwork.itemId, primaryImageTag: artwork.tag }, "Primary", 96)} alt="" className="size-full object-cover" />
        ) : (
          <Music className="size-5 text-muted-foreground" aria-hidden />
        )}
      </div>
      <div className="min-w-0 basis-56" title={upNext ?? undefined}>
        <Link to={`/item/${encodeURIComponent(current.albumId ?? current.itemId)}`} className="block truncate font-medium">
          {current.title}
        </Link>
        <div className="truncate text-xs text-muted-foreground">
          {[artists, current.album, audio.length > 1 ? t("player.trackOfTotal", { index: audio.index + 1, total: audio.length }) : null].filter(Boolean).join(" · ")}
        </div>
      </div>

      <Button variant="ghost" size="icon" aria-label={t("player.previousTrack")} title={t("player.previousTrack")} onClick={() => command.mutate({ command: "previous-track" })}>
        <SkipBack className="size-4" />
      </Button>
      <Button variant="secondary" size="icon" aria-label={paused ? t("common.resume") : t("common.pause")} title={paused ? t("common.resume") : t("common.pause")} onClick={togglePause} disabled={loading}>
        {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t("player.nextTrack")}
        title={upNext ?? t("player.nextTrack")}
        disabled={!audio.canNext}
        onClick={() => command.mutate({ command: "next-track" })}
      >
        <SkipForward className="size-4" />
      </Button>
      <Button variant="ghost" size="icon" aria-label={t("common.stop")} title={t("common.stop")} onClick={() => command.mutate({ command: "stop" })}>
        <Square className="size-4" />
      </Button>

      <Timeline
        position={position}
        duration={duration}
        chapters={player.chapters}
        segments={[]}
        bufferedUntil={player.diagnostics.bufferedUntilMs}
        onScrub={setScrubMs}
        onSeek={seek}
      />
      <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground sm:inline" aria-live="off">
        {loading ? <LoaderCircle className="size-4 animate-spin" aria-label={t("common.loading")} /> : `${formatClock(position)} / ${formatClock(duration)}`}
      </span>

      <div className="hidden w-32 shrink-0 items-center gap-2 lg:flex">
        <VolumeControl
          muted={muted}
          volume={volume}
          onToggleMute={toggleMute}
          onVolumeDraft={setVolumeDraft}
          onVolumeCommit={setVolume}
        />
      </div>
    </footer>
  )
}
