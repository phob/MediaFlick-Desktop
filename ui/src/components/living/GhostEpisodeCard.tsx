import { CalendarClock, CircleSlash, Download, Ghost, SearchX } from "lucide-react"
import { ArrivalProgress } from "@/components/living/ArrivalProgress"
import type { LivingArrival, LivingEpisode, LivingEpisodeState, LivingSeason } from "@/lib/api"
import { formatDate } from "@/lib/format"
import { useI18n, type TranslationKey, type Translator } from "@/lib/i18n"
import { arrivalNeedsAttention, arrivalSummary, isActiveEpisodeState } from "@/lib/living-library"
import { cn } from "@/lib/utils"
import { useUnwatchedSpoilerProtection } from "@/lib/viewing"

const STATE_LABEL_KEYS: Record<LivingEpisodeState, TranslationKey> = {
  available: "living.ghost.state.available",
  downloading: "living.ghost.state.downloading",
  importing: "living.ghost.state.importing",
  stalled: "living.ghost.state.stalled",
  queued: "living.ghost.state.queued",
  upcoming: "living.ghost.state.upcoming",
  missing: "living.ghost.state.missing",
  unmonitored: "living.ghost.state.unmonitored",
}

function episodeStatus(episode: LivingEpisode, i18n: Translator) {
  if (episode.arrival && isActiveEpisodeState(episode.state)) return arrivalSummary(episode.arrival, i18n)
  if (episode.state === "upcoming") {
    const date = formatDate(episode.airDateUtc ?? episode.airDate, i18n.locale)
    return date ? i18n.t("living.ghost.airsDate", { date }) : i18n.t("living.ghost.airDateTba")
  }
  return i18n.t(STATE_LABEL_KEYS[episode.state])
}

function StateIcon({ state }: { state: LivingEpisodeState }) {
  const className = "size-5"
  if (isActiveEpisodeState(state) || state === "available") return <Download className={className} aria-hidden />
  if (state === "upcoming") return <CalendarClock className={className} aria-hidden />
  if (state === "unmonitored") return <CircleSlash className={className} aria-hidden />
  return <SearchX className={className} aria-hidden />
}

export function GhostEpisodeCard({ episode }: { episode: LivingEpisode }) {
  const i18n = useI18n()
  const { t } = i18n
  const protecting = useUnwatchedSpoilerProtection()
  const status = episodeStatus(episode, i18n)
  const title = protecting || !episode.title ? t("common.episodeNumber", { number: episode.episodeNumber }) : episode.title
  const active = isActiveEpisodeState(episode.state)
  const attention = episode.state === "stalled"
  return (
    <li
      data-ghost-episode={episode.state}
      aria-label={t("living.ghost.episodeAria", { number: episode.episodeNumber, status })}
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
            label={t("living.ghost.episodeProgressAria", { number: episode.episodeNumber, status })}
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
  const i18n = useI18n()
  const summary = arrivalSummary(arrival, i18n)
  return (
    <span
      role="group"
      aria-label={i18n.t("living.ghost.upgradeAria", { summary })}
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

function ghostSeasonPill(living: LivingSeason | null, i18n: Translator) {
  if (!living) return i18n.t("living.ghost.notInSonarr")
  if (living.downloadingCount) return i18n.t("living.ghost.downloadingCount", { count: living.downloadingCount })
  if (living.missingCount) return i18n.t("living.ghost.missingCount", { count: living.missingCount })
  if (living.upcomingCount) {
    return living.upcomingCount === living.episodeCount
      ? i18n.t("living.ghost.state.upcoming")
      : i18n.t("living.ghost.upcomingCount", { count: living.upcomingCount })
  }
  if (living.availableCount) return i18n.t("living.ghost.arriving")
  return i18n.t("living.ghost.state.unmonitored")
}

export function GhostSeasonPoster({ name, living, selected }: { name: string; living: LivingSeason | null; selected: boolean }) {
  const i18n = useI18n()
  const pill = ghostSeasonPill(living, i18n)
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
