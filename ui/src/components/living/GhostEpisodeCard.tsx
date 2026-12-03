import { CalendarClock, CircleSlash, Download, Ghost, SearchX } from "lucide-react"
import { ArrivalProgress } from "@/components/living/ArrivalProgress"
import type { LivingArrival, LivingEpisode, LivingEpisodeState, LivingSeason } from "@/lib/api"
import { formatDate } from "@/lib/format"
import { arrivalNeedsAttention, arrivalSummary, isActiveEpisodeState } from "@/lib/living-library"
import { cn } from "@/lib/utils"
import { useUnwatchedSpoilerProtection } from "@/lib/viewing"

const STATE_LABELS: Record<LivingEpisodeState, string> = {
  available: "Arriving in your library",
  downloading: "Downloading",
  importing: "Importing…",
  stalled: "Download stalled",
  queued: "Queued",
  upcoming: "Upcoming",
  missing: "Missing",
  unmonitored: "Not monitored",
}

function episodeStatus(episode: LivingEpisode) {
  if (episode.arrival && isActiveEpisodeState(episode.state)) return arrivalSummary(episode.arrival)
  if (episode.state === "upcoming") {
    const date = formatDate(episode.airDateUtc ?? episode.airDate)
    return date ? `Airs ${date}` : "Air date to be announced"
  }
  return STATE_LABELS[episode.state]
}

function StateIcon({ state }: { state: LivingEpisodeState }) {
  const className = "size-5"
  if (isActiveEpisodeState(state) || state === "available") return <Download className={className} aria-hidden />
  if (state === "upcoming") return <CalendarClock className={className} aria-hidden />
  if (state === "unmonitored") return <CircleSlash className={className} aria-hidden />
  return <SearchX className={className} aria-hidden />
}

export function GhostEpisodeCard({ episode }: { episode: LivingEpisode }) {
  const protecting = useUnwatchedSpoilerProtection()
  const status = episodeStatus(episode)
  const title = protecting || !episode.title ? `Episode ${episode.episodeNumber}` : episode.title
  const active = isActiveEpisodeState(episode.state)
  const attention = episode.state === "stalled"
  return (
    <li
      data-ghost-episode={episode.state}
      aria-label={`Episode ${episode.episodeNumber}, ${status}`}
      className="flex flex-col gap-2"
    >
      <div
        className={cn(
          "relative grid aspect-video place-items-center overflow-hidden rounded-media border border-dashed bg-card/75 text-muted-foreground",
          active ? "border-primary/50" : "border-edge",
        )}
      >
        <span className={cn("flex flex-col items-center gap-2 px-3 text-center text-xs", active && "text-primary", attention && "text-warning")}>
          <StateIcon state={episode.state} />
          {status}
        </span>
        {active && episode.arrival && (
          <ArrivalProgress
            className="absolute inset-x-0 bottom-0 rounded-none"
            progress={episode.state === "importing" ? null : episode.arrival.progress}
            label={`Episode ${episode.episodeNumber}: ${status}`}
            attention={attention}
          />
        )}
      </div>
      <p className="min-w-0 truncate text-sm font-medium text-muted-foreground">
        <span className="mr-2 tabular-nums">{episode.episodeNumber}.</span>
        {title}
      </p>
    </li>
  )
}

export function UpgradeBadge({ arrival }: { arrival: LivingArrival }) {
  const summary = arrivalSummary(arrival)
  return (
    <span
      role="group"
      aria-label={`Upgrade: ${summary}`}
      className={cn(
        "pointer-events-none absolute top-2 left-2 z-[3] inline-flex items-center gap-1 rounded-md border bg-scrim/75 px-1.5 py-0.5 text-[0.65rem] font-medium text-foreground",
        arrivalNeedsAttention(arrival) ? "border-warning/50" : "border-primary/50",
      )}
    >
      <Download className="size-3 text-primary" aria-hidden />
      {summary}
    </span>
  )
}

function ghostSeasonPill(living: LivingSeason | null) {
  if (!living) return "Not in Sonarr"
  if (living.downloadingCount) return `${living.downloadingCount} downloading`
  if (living.missingCount) return `${living.missingCount} missing`
  if (living.upcomingCount) return living.upcomingCount === living.episodeCount ? "Upcoming" : `${living.upcomingCount} upcoming`
  if (living.availableCount) return "Arriving"
  return "Not monitored"
}

export function GhostSeasonPoster({ name, living, selected }: { name: string; living: LivingSeason | null; selected: boolean }) {
  const pill = ghostSeasonPill(living)
  return (
    <span
      className={cn(
        "relative grid aspect-2/3 w-full place-items-center overflow-hidden rounded-media border border-dashed bg-card/75 px-2 text-center text-xs text-muted-foreground",
        selected ? "border-primary ring-2 ring-primary" : "border-edge",
      )}
    >
      <span className="flex flex-col items-center gap-2">
        <Ghost className="size-5" aria-hidden />
        {name}
        <span className="data-label rounded-full border border-edge px-2 py-0.5">{pill}</span>
      </span>
    </span>
  )
}

export function SeasonLiveBadge({ living }: { living: LivingSeason | null }) {
  if (!living?.downloadingCount) return null
  return (
    <span className="pointer-events-none absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-md bg-scrim/75 px-1.5 py-0.5 text-[0.65rem] text-foreground">
      <Download className="size-3 text-primary" aria-hidden />
      {living.downloadingCount}
    </span>
  )
}
