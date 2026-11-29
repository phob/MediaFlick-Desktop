import { Plus, Radar } from "lucide-react"
import { Button } from "@/components/ui/button"
import { formatDate } from "@/lib/format"
import { formatEta, type BingeGuardAlert } from "@/lib/living-library"

function remainingText(remaining: number) {
  if (remaining === 0) return "You're caught up."
  return `${remaining} ${remaining === 1 ? "episode" : "episodes"} left.`
}

function alertText(alert: BingeGuardAlert) {
  switch (alert.kind) {
    case "downloading-next": {
      const eta = formatEta(alert.etaSeconds)
      const progress = alert.progress === null ? "" : ` (${Math.round(alert.progress * 100)}%${eta ? `, ${eta} left` : ""})`
      return `S${alert.seasonNumber}E${alert.episodeNumber} is downloading${progress}.`
    }
    case "arriving-next":
      return `S${alert.seasonNumber}E${alert.episodeNumber} is importing into your library.`
    case "upcoming-next": {
      const date = formatDate(alert.airDateUtc)
      return `S${alert.seasonNumber}E${alert.episodeNumber} ${date ? `airs ${date}` : "has not aired yet"}.`
    }
    case "missing-next":
      return `S${alert.seasonNumber}E${alert.episodeNumber} is not on your server yet.`
    case "request-next-season":
      return `Season ${alert.seasonNumber} has not been requested.`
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
  const text = `${remainingText(alert.remaining)} ${alertText(alert)}`
  return (
    <div
      role="group"
      aria-label={`Binge guard: ${text}`}
      className="flex flex-wrap items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-sm"
    >
      <Radar className="size-4 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1">{text}</span>
      {alert.kind === "request-next-season" && onRequest && (
        <Button size="sm" onClick={() => onRequest(alert.seasonNumber)}>
          <Plus className="size-3.5" />
          Request Season {alert.seasonNumber}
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
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <span>Season {seasonNumber} is not in your library yet.</span>
      {requestable && onRequest && (
        <Button size="sm" onClick={() => onRequest(seasonNumber)}>
          <Plus className="size-3.5" />
          Request Season {seasonNumber}
        </Button>
      )}
    </div>
  )
}
