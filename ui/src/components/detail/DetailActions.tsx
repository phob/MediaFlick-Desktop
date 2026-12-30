import { Check, Heart, Play, RotateCcw, SkipForward } from "lucide-react"
import { toast } from "sonner"
import { EndTime } from "@/components/detail/EndTime"
import { ExternalLinksMenu } from "@/components/detail/ExternalLinksMenu"
import { TrailerButton } from "@/components/detail/TrailerButton"
import { RequestSeasonsButton } from "@/components/seerr/RequestSeasonsButton"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  STREAMING_QUALITIES,
  progressFraction,
  qualityLabel,
  type ItemDetail,
  type ItemSummary,
} from "@/lib/api"
import { formatRemaining } from "@/lib/format"
import { useI18n } from "@/lib/i18n"
import { setQualityOverride, useQualityOverride } from "@/lib/playback-quality"
import { useOpenExternal, useSetFavorite, useSetPlayed } from "@/lib/item-queries"
import { usePlay } from "@/lib/playback-queries"
import { useSettings } from "@/lib/settings-queries"
import { useSpoilerProtection } from "@/lib/viewing"

const FROM_SETTINGS = "__settings__"

function QualityPicker() {
  const i18n = useI18n()
  const { t } = i18n
  const override = useQualityOverride()
  const settings = useSettings()
  const saved = qualityLabel(settings.data?.client?.playback?.streamingQuality, i18n)

  return (
    <Select
      value={override ?? FROM_SETTINGS}
      onValueChange={(value) => {
        const quality = value === FROM_SETTINGS
          ? null
          : STREAMING_QUALITIES.find((candidate) => candidate.id === value)?.id ?? null
        setQualityOverride(quality)
        const label = quality ? qualityLabel(quality, i18n) : (saved ?? t("detail.quality.savedSetting"))
        toast.success(t("detail.quality.nextPlaybackUses", { label: label ?? "" }))
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label={t("detail.quality.streamingQualityAria")}
        className="bg-card shadow-2xl shadow-scrim/60 dark:bg-card"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={FROM_SETTINGS}>
          {saved ? t("detail.quality.fromSettingsSaved", { saved }) : t("detail.quality.fromSettings")}
        </SelectItem>
        {STREAMING_QUALITIES.map((quality) => (
          <SelectItem key={quality.id} value={quality.id}>
            {t("detail.quality.option", { label: qualityLabel(quality.id, i18n) ?? quality.label })}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function ExternalLinks({ item }: { item: ItemDetail }) {
  const open = useOpenExternal()
  return <ExternalLinksMenu
    links={item.externalLinks}
    onSelect={(provider) => open.mutate({ id: item.id, provider })}
  />
}

export function DetailActions({
  item,
  playTarget,
  playLabel,
  secondaryPlayTarget,
}: {
  item: ItemDetail
  playTarget?: { id: string; positionTicks: number; runtimeTicks: number | null } | null
  playLabel?: string
  secondaryPlayTarget?: ItemSummary | null
}) {
  const i18n = useI18n()
  const { t } = i18n
  const play = usePlay()
  const setPlayed = useSetPlayed()
  const setFavorite = useSetFavorite()
  const quality = useQualityOverride() ?? undefined

  const isContainer = item.kind === "Series" || item.kind === "Season"
  const target = playTarget ?? (isContainer ? null : item)
  const resumable = Boolean(target && target.positionTicks > 0)
  const remaining = target ? formatRemaining(target.positionTicks, target.runtimeTicks, i18n) : null
  const progress = target ? progressFraction(target) : 0
  const secondaryTarget = secondaryPlayTarget ?? null
  const hideSecondarySpoiler = useSpoilerProtection(secondaryTarget ?? undefined)
  const secondaryResumable = Boolean(secondaryTarget && secondaryTarget.positionTicks > 0)
  const secondaryCode = secondaryTarget && secondaryTarget.parentIndexNumber != null && secondaryTarget.indexNumber != null
    ? `S${secondaryTarget.parentIndexNumber}E${secondaryTarget.indexNumber}`
    : null
  const secondaryLabel = secondaryCode
    ? t("detail.nextInOrderEpisode", { code: secondaryCode })
    : t("detail.nextInOrder")
  const secondaryTitle = secondaryTarget && !hideSecondarySpoiler
    ? [secondaryCode, secondaryTarget.name].filter(Boolean).join(" · ") || undefined
    : undefined

  return (
    <div className="flex flex-col gap-3">
      {progress > 0 && (
        <div className="flex max-w-md items-center gap-3">
          <div className="h-[3px] flex-1 overflow-hidden bg-secondary">
            <div className="h-full bg-primary" style={{ width: `${progress * 100}%` }} />
          </div>
          {remaining && target?.runtimeTicks && (
            <span className="data-value flex items-center gap-2 whitespace-nowrap text-muted-foreground">
              {remaining}
              <span aria-hidden>·</span>
              <EndTime remainingTicks={target.runtimeTicks - target.positionTicks} />
            </span>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {target && (
          <Button
            size="lg"
            className="min-w-28 shadow-lg shadow-primary/20 hover:bg-primary/85"
            disabled={play.isPending}
            onClick={() => play.mutate({ id: target.id, resume: resumable, quality })}
          >
            <Play className="size-4 fill-current" />
            {playLabel ?? (resumable ? t("common.resume") : t("common.play"))}
          </Button>
        )}
        {target && resumable && (
          <Button
            variant="secondary"
            size="lg"
            className="hover:text-primary"
            disabled={play.isPending}
            onClick={() => play.mutate({ id: target.id, resume: false, quality })}
          >
            <RotateCcw className="size-4" />
            {t("detail.fromStart")}
          </Button>
        )}
        {secondaryTarget && (
          <Button
            variant="secondary"
            size="lg"
            className="hover:text-primary"
            title={secondaryTitle}
            disabled={play.isPending}
            onClick={() => play.mutate({ id: secondaryTarget.id, resume: secondaryResumable, quality })}
          >
            <SkipForward className="size-4" />
            {secondaryLabel}
          </Button>
        )}
        {(item.kind === "Movie" || item.kind === "Series") && <TrailerButton itemId={item.id} />}
        <Button
          variant="secondary"
          size="lg"
          className="hover:text-primary"
          aria-pressed={item.played}
          onClick={() => setPlayed.mutate({ id: item.id, played: !item.played })}
        >
          <Check className="size-4" />
          {item.played ? t("common.markUnwatched") : t("common.markWatched")}
        </Button>
        <Button
          variant="secondary"
          size="icon-lg"
          className="hover:text-primary"
          aria-label={item.favorite ? t("common.removeFromFavorites") : t("common.addToFavorites")}
          aria-pressed={item.favorite}
          onClick={() => setFavorite.mutate({ id: item.id, favorite: !item.favorite })}
        >
          <Heart className={item.favorite ? "size-4 fill-current text-primary" : "size-4"} />
        </Button>
        <RequestSeasonsButton item={item} />
        <ExternalLinks item={item} />
        {!isContainer && <QualityPicker />}
      </div>
    </div>
  )
}
