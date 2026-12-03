import { Download, Play } from "lucide-react"
import { ArrivalProgress } from "@/components/living/ArrivalProgress"
import { Button } from "@/components/ui/button"
import type { ItemDetail, LivingArrival } from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import { arrivalNeedsAttention, arrivalSummary } from "@/lib/living-library"
import { useLivingArrivalsWhere, type LivingTitle } from "@/lib/living-queries"
import { usePlay } from "@/lib/playback-queries"
import { cn } from "@/lib/utils"

function ArrivalPill({
  arrivals,
  label,
  noun = "episodes",
  size = "lg",
}: {
  arrivals: readonly LivingArrival[]
  label: (summary: string) => string
  noun?: "episodes" | "upgrades"
  size?: "lg" | "sm"
}) {
  const i18n = useI18n()
  const lead = arrivals[0]
  if (!lead) return null
  const leadSummary = arrivalSummary(lead, i18n)
  const summary =
    arrivals.length > 1
      ? i18n.t(
          noun === "upgrades" ? "living.detail.multipleUpgrades" : "living.detail.multipleEpisodes",
          { count: arrivals.length, summary: leadSummary },
        )
      : leadSummary
  const attention = arrivals.some(arrivalNeedsAttention)
  const text = label(summary)
  return (
    <div
      role="group"
      aria-label={text}
      className={cn(
        "inline-flex min-w-0 flex-col justify-center gap-1.5 rounded-md border bg-card/80 shadow-lg shadow-scrim/40",
        attention ? "border-warning/50" : "border-primary/40",
        size === "lg" ? "h-10 w-64 px-4" : "w-fit px-3 py-1.5",
      )}
    >
      <span className="flex items-center gap-2 text-sm font-medium">
        <Download className={cn("size-4 shrink-0", attention ? "text-warning" : "text-primary")} aria-hidden />
        <span className="truncate">{text}</span>
      </span>
      <ArrivalProgress progress={lead.status === "importing" ? null : lead.progress} label={text} attention={attention} />
    </div>
  )
}

export function LivingDiscoverStatus({ living }: { living: LivingTitle }) {
  const { t } = useI18n()
  const play = usePlay()
  if (living.arrivals.length) return <ArrivalPill arrivals={living.arrivals} label={(summary) => summary} />
  if (!living.landed || !living.libraryItemId) return null
  const id = living.libraryItemId
  return (
    <Button size="lg" disabled={play.isPending} onClick={() => play.mutate({ id, resume: false })}>
      <Play className="fill-current" />
      {t("common.play")}
    </Button>
  )
}

export function LivingItemActivity({ item }: { item: ItemDetail }) {
  const { t } = useI18n()
  const tmdbId = Number(item.providerIds.tmdb ?? "") || null
  const tvdbId = Number(item.providerIds.tvdb ?? "") || null
  const isMovie = item.kind === "Movie"
  const arrivals = useLivingArrivalsWhere((arrival) =>
    isMovie
      ? arrival.kind === "movie" && tmdbId !== null && arrival.tmdbId === tmdbId
      : item.kind === "Series" && arrival.kind === "episode"
        && ((tvdbId !== null && arrival.tvdbId === tvdbId) || (tmdbId !== null && arrival.tmdbId === tmdbId)))
  const arriving = arrivals.filter((arrival) => !arrival.libraryItemId)
  const upgrading = arrivals.filter((arrival) => arrival.libraryItemId)
  if (!arriving.length && !upgrading.length) return null
  return (
    <div className="flex flex-wrap gap-2">
      <ArrivalPill arrivals={arriving} size="sm" label={(summary) => t("living.detail.arrivingPrefix", { summary })} />
      <ArrivalPill arrivals={upgrading} size="sm" noun="upgrades" label={(summary) => t("living.detail.upgradePrefix", { summary })} />
    </div>
  )
}
