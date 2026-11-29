import { Download, Play } from "lucide-react"
import { ArrivalProgress } from "@/components/living/ArrivalProgress"
import { Button } from "@/components/ui/button"
import type { ItemDetail, LivingArrival } from "@/lib/api"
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
  noun?: string
  size?: "lg" | "sm"
}) {
  const lead = arrivals[0]
  if (!lead) return null
  const summary = arrivals.length > 1 ? `${arrivals.length} ${noun} · ${arrivalSummary(lead)}` : arrivalSummary(lead)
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
  const play = usePlay()
  if (living.arrivals.length) return <ArrivalPill arrivals={living.arrivals} label={(summary) => summary} />
  if (!living.landed || !living.libraryItemId) return null
  const id = living.libraryItemId
  return (
    <Button size="lg" disabled={play.isPending} onClick={() => play.mutate({ id, resume: false })}>
      <Play className="fill-current" />
      Play
    </Button>
  )
}

export function LivingItemActivity({ item }: { item: ItemDetail }) {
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
      <ArrivalPill arrivals={arriving} size="sm" label={(summary) => `Arriving: ${summary}`} />
      <ArrivalPill arrivals={upgrading} size="sm" noun="upgrades" label={(summary) => `Upgrade: ${summary}`} />
    </div>
  )
}
