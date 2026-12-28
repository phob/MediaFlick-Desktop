import { Badge } from "@/components/ui/badge"
import type { ItemSummary } from "@/lib/api"
import { formatDate, formatShortDate } from "@/lib/format"
import { useI18n } from "@/lib/i18n"
import { seriesStatusLabel } from "@/lib/library-filters"
import { useSonarrSeries } from "@/lib/living-queries"
import { resolveSeriesLifecycle } from "@/lib/series-status"
import { cn } from "@/lib/utils"

export function CardSeriesStatus({ item }: { item: Pick<ItemSummary, "id" | "seriesStatus"> }) {
  const i18n = useI18n()
  const sonarr = useSonarrSeries(item.id)
  const lifecycle = resolveSeriesLifecycle({ seerr: null, seerrPending: false, sonarr: sonarr?.status, jellyfin: item.seriesStatus })
  if (lifecycle !== "continuing" && lifecycle !== "ended") return null
  const continuing = lifecycle === "continuing"
  const nextAiring = continuing ? sonarr?.nextAiringUtc : null
  return (
    <Badge
      variant="outline"
      className={cn(
        "card-series-status data-label px-1.5 tracking-wide",
        continuing ? "border-primary/45 bg-primary/15 text-primary" : "border-foreground/25 bg-foreground/10 text-foreground/80",
      )}
    >
      {nextAiring ? (
        <>
          <span aria-hidden>{formatShortDate(new Date(nextAiring), i18n.locale)}</span>
          <span className="sr-only">{i18n.t("detail.nextAiring", { summary: formatDate(nextAiring, i18n.locale) ?? "" })}</span>
        </>
      ) : seriesStatusLabel(continuing ? "Continuing" : "Ended", i18n)}
    </Badge>
  )
}
