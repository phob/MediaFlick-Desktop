import { Plus } from "lucide-react"
import { useState } from "react"
import { RequestDialog } from "@/components/seerr/RequestDialog"
import { Button } from "@/components/ui/button"
import type { ItemDetail } from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import { useSeriesRequests } from "@/lib/seerr-queries"

export function RequestSeasonsButton({ item }: { item: ItemDetail }) {
  const { t } = useI18n()
  const [requesting, setRequesting] = useState(false)
  const tmdbId = Number(item.providerIds?.tmdb ?? "")
  const { media, canRequest } = useSeriesRequests(
    item.kind === "Series" && Number.isFinite(tmdbId) && tmdbId > 0 ? tmdbId : null,
  )

  const missing = media?.seasons.filter((season) => season.status === "unknown") ?? []
  if (!media || !missing.length || !canRequest) return null

  return (
    <>
      <Button variant="secondary" size="lg" onClick={() => setRequesting(true)}>
        <Plus className="size-4" />
        {missing.length === 1
          ? t("seerr.request.singleSeasonButton", { season: missing[0].seasonNumber })
          : t("seerr.request.multipleSeasonsButton")}
      </Button>
      {requesting && (
        <RequestDialog result={media} onClose={() => setRequesting(false)} />
      )}
    </>
  )
}
