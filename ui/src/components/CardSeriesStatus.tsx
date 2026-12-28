import { Check, Plus } from "lucide-react"
import type { ItemSummary } from "@/lib/api"
import type { LivingNextSeason } from "@/lib/api/wire.gen"
import { formatDate, formatShortDate } from "@/lib/format"
import { useI18n, type Translator } from "@/lib/i18n"
import { useSonarrSeries } from "@/lib/living-queries"
import { useSeasonRequested } from "@/lib/seerr-queries"
import { resolveSeriesLifecycle } from "@/lib/series-status"

function nextSeasonLabel({ seasonNumber: season, airDateUtc }: LivingNextSeason, i18n: Translator) {
  if (!airDateUtc) return i18n.t("card.nextSeason.unscheduled", { season })
  const airDate = new Date(airDateUtc)
  if (airDate.getTime() <= Date.now()) return i18n.t("card.nextSeason.out", { season })
  return i18n.t("card.nextSeason.date", { season, date: formatShortDate(airDate, i18n.locale) })
}

function NextSeasonBand({ id, itemId, season }: { id: string; itemId: string; season: LivingNextSeason }) {
  const i18n = useI18n()
  const requestedInSeerr = useSeasonRequested(itemId, season.seasonNumber, !season.monitored)
  const requested = season.monitored || requestedInSeerr
  return (
    <div id={id} className="card-series-status" data-season={requested ? "requested" : "missing"}>
      <span>{nextSeasonLabel(season, i18n)}</span>
      <span>
        {requested ? <Check aria-hidden /> : <Plus aria-hidden />}
        {i18n.t(requested ? "card.nextSeason.requested" : "card.nextSeason.notRequested")}
      </span>
    </div>
  )
}

export function CardSeriesStatus({ id, item }: { id: string; item: Pick<ItemSummary, "id" | "seriesStatus"> }) {
  const i18n = useI18n()
  const sonarr = useSonarrSeries(item.id)
  const lifecycle = resolveSeriesLifecycle({ seerr: null, seerrPending: false, sonarr: sonarr?.status, jellyfin: item.seriesStatus })
  if (lifecycle !== "continuing") return null
  if (sonarr?.nextSeason) return <NextSeasonBand id={id} itemId={item.id} season={sonarr.nextSeason} />
  const nextAiring = sonarr?.nextAiringUtc
  return (
    <div id={id} className="card-series-status">
      <span>{i18n.t("libraryFilters.seriesStatus.continuing")}</span>
      {nextAiring && (
        <span>
          <span aria-hidden>{formatShortDate(new Date(nextAiring), i18n.locale)}</span>
          <span className="sr-only">{i18n.t("detail.nextAiring", { summary: formatDate(nextAiring, i18n.locale) ?? "" })}</span>
        </span>
      )}
    </div>
  )
}
