import { Badge } from "@/components/ui/badge"
import type { SeerrActivity, SeerrRequestStatus, SeerrStatus } from "@/lib/api"
import { useI18n, type TranslationKey } from "@/lib/i18n"

type StatusBadgeDescription = {
  labelKey: TranslationKey
  variant: "default" | "secondary" | "outline" | "destructive"
}

const MEDIA_LABELS = {
  unknown: null,
  pending: { labelKey: "seerr.status.pending", variant: "secondary" },
  processing: { labelKey: "seerr.status.processing", variant: "secondary" },
  partial: { labelKey: "seerr.status.partial", variant: "outline" },
  available: { labelKey: "seerr.status.available", variant: "default" },
  blacklisted: { labelKey: "seerr.status.blacklisted", variant: "destructive" },
} satisfies Record<SeerrStatus, StatusBadgeDescription | null>

const ACTIVITY_LABELS = {
  downloading: {
    labelKey: "seerr.activity.downloading.label",
    descriptionKey: "seerr.activity.downloading.description",
  },
  searching: {
    labelKey: "seerr.activity.searching.label",
    descriptionKey: "seerr.activity.searching.description",
  },
  "in-cinemas": {
    labelKey: "seerr.activity.inCinemas.label",
    descriptionKey: "seerr.activity.inCinemas.description",
  },
  unreleased: {
    labelKey: "seerr.activity.unreleased.label",
    descriptionKey: "seerr.activity.unreleased.description",
  },
  "awaiting-episodes": {
    labelKey: "seerr.activity.awaitingEpisodes.label",
    descriptionKey: "seerr.activity.awaitingEpisodes.description",
  },
} satisfies Record<SeerrActivity, { labelKey: TranslationKey; descriptionKey: TranslationKey }>

const REQUEST_LABELS = {
  pending: { labelKey: "seerr.requestStatus.pending", variant: "secondary" },
  approved: { labelKey: "seerr.requestStatus.approved", variant: "default" },
  declined: { labelKey: "seerr.requestStatus.declined", variant: "destructive" },
  failed: { labelKey: "seerr.requestStatus.failed", variant: "destructive" },
  unknown: { labelKey: "seerr.requestStatus.unknown", variant: "outline" },
} satisfies Record<SeerrRequestStatus, StatusBadgeDescription>

export function SeerrStatusBadge({
  status,
  activity,
  className,
}: {
  status: SeerrStatus
  activity?: SeerrActivity | null
  className?: string
}) {
  const { t } = useI18n()
  const entry = MEDIA_LABELS[status]
  if (!entry) return null
  if (status !== "processing") {
    return (
      <Badge variant={entry.variant} className={className}>
        {t(entry.labelKey)}
      </Badge>
    )
  }
  const known = activity && Object.hasOwn(ACTIVITY_LABELS, activity) ? ACTIVITY_LABELS[activity] : null
  return (
    <Badge
      variant={entry.variant}
      className={className}
      title={t(known ? known.descriptionKey : "seerr.status.processingDescription")}
    >
      {t(known ? known.labelKey : entry.labelKey)}
    </Badge>
  )
}

export function SeerrRequestStatusBadge({
  status,
  suppressUnknown = false,
}: {
  status: SeerrRequestStatus
  suppressUnknown?: boolean
}) {
  const { t } = useI18n()
  if (status === "unknown" && suppressUnknown) return null
  const entry = REQUEST_LABELS[status] ?? REQUEST_LABELS.unknown
  return <Badge variant={entry.variant}>{t(entry.labelKey)}</Badge>
}
