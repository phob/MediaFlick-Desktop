import { Plus, Radar } from "lucide-react"
import { Button } from "@/components/ui/button"
import { formatDate } from "@/lib/format"
import { useI18n, type Translator } from "@/lib/i18n"
import { formatEta, type BingeGuardAlert } from "@/lib/living-library"

function remainingText(remaining: number, i18n: Translator) {
  if (remaining === 0) return i18n.t("living.binge.caughtUp")
  return i18n.tPlural("living.binge.episodesLeft", remaining)
}

function alertText(alert: BingeGuardAlert, i18n: Translator) {
  switch (alert.kind) {
    case "downloading-next": {
      if (alert.progress === null) {
        return i18n.t("living.binge.downloading", { season: alert.seasonNumber, episode: alert.episodeNumber })
      }
      const percent = Math.round(alert.progress * 100)
      const eta = formatEta(alert.etaSeconds, i18n)
      if (eta) {
        return i18n.t("living.binge.downloadingProgressEta", {
          season: alert.seasonNumber,
          episode: alert.episodeNumber,
          percent,
          eta,
        })
      }
      return i18n.t("living.binge.downloadingProgress", {
        season: alert.seasonNumber,
        episode: alert.episodeNumber,
        percent,
      })
    }
    case "arriving-next":
      return i18n.t("living.binge.importing", { season: alert.seasonNumber, episode: alert.episodeNumber })
    case "upcoming-next": {
      const date = formatDate(alert.airDateUtc, i18n.locale)
      return date
        ? i18n.t("living.binge.airsDate", { season: alert.seasonNumber, episode: alert.episodeNumber, date })
        : i18n.t("living.binge.notAired", { season: alert.seasonNumber, episode: alert.episodeNumber })
    }
    case "missing-next":
      return i18n.t("living.binge.missing", { season: alert.seasonNumber, episode: alert.episodeNumber })
    case "request-next-season":
      return i18n.t("living.binge.requestSeasonAlert", { season: alert.seasonNumber })
    default:
      return alert satisfies never
  }
}

export function BingeGuardBanner({
  alert,
  onRequest,
}: {
  alert: BingeGuardAlert
  onRequest: ((seasonNumber: number) => void) | null
}) {
  const i18n = useI18n()
  const { t } = i18n
  const text = `${remainingText(alert.remaining, i18n)} ${alertText(alert, i18n)}`
  return (
    <div
      role="group"
      aria-label={t("living.binge.ariaLabel", { text })}
      className="flex flex-wrap items-center gap-3 rounded-xl border border-primary/30 bg-card/85 px-4 py-3 text-sm"
    >
      <Radar className="size-4 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1">{text}</span>
      {alert.kind === "request-next-season" && onRequest && (
        <Button size="sm" onClick={() => onRequest(alert.seasonNumber)}>
          <Plus className="size-3.5" />
          {t("living.binge.requestSeasonButton", { season: alert.seasonNumber })}
        </Button>
      )}
    </div>
  )
}

export function GhostSeasonNotice({
  seasonNumber,
  requestable,
  onRequest,
}: {
  seasonNumber: number
  requestable: boolean
  onRequest: ((seasonNumber: number) => void) | null
}) {
  const { t } = useI18n()
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <span>{t("living.ghost.seasonNotInLibrary", { season: seasonNumber })}</span>
      {requestable && onRequest && (
        <Button size="sm" onClick={() => onRequest(seasonNumber)}>
          <Plus className="size-3.5" />
          {t("living.binge.requestSeasonButton", { season: seasonNumber })}
        </Button>
      )}
    </div>
  )
}
