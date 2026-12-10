import { concealEpisode, useSpoilerProtection } from "@/lib/viewing"
import { Check, Play, Star } from "lucide-react"
import { useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { CardInlineActions } from "@/components/CardInlineActions"
import { CardTechnicalReadout } from "@/components/CardTechnicalReadout"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  THUMBNAIL_WIDTH,
  imageUrl,
  landscapeImageCandidates,
  progressFraction,
  type ItemSummary,
} from "@/lib/api"
import { formatCommunityRating, formatRuntime } from "@/lib/format"
import { useI18n } from "@/lib/i18n"
import { useQualityOverride } from "@/lib/playback-quality"
import { usePreview } from "@/lib/preview"
import { useSetPlayed } from "@/lib/item-queries"
import { usePlay } from "@/lib/playback-queries"
import { cn } from "@/lib/utils"
import { Pressable } from "@/components/ui/pressable"
import { GhostEpisodeCard, GhostSeasonPoster, SeasonLiveBadge, UpgradeBadge } from "@/components/living/GhostEpisodeCard"
import type { EpisodeEntry, SeasonRailEntry } from "@/lib/living-library"
import type { LivingArrival, LivingSeason } from "@/lib/api"

function SeasonPoster({ season, selected, living }: { season: ItemSummary; selected: boolean; living: LivingSeason | null }) {
  const [failed, setFailed] = useState(false)
  return (
    <span
      className={cn(
        "relative block aspect-2/3 w-full overflow-hidden rounded-media bg-card",
        selected ? "ring-2 ring-primary" : "ring-1 ring-hairline",
      )}
    >
      {season.primaryImageTag && !failed ? (
        <img
          src={imageUrl(season)}
          alt=""
          decoding="async"
          loading="lazy"
          onError={() => setFailed(true)}
          className="media-artwork-image h-full w-full object-cover"
        />
      ) : (
        <span className="grid h-full place-items-center px-1 text-center text-xs text-muted-foreground">
          {season.name}
        </span>
      )}
      <SeasonLiveBadge living={living} />
    </span>
  )
}

function SeasonRail({
  entries,
  selectedKey,
  onSelect,
}: {
  entries: SeasonRailEntry[]
  selectedKey: string | null
  onSelect: (key: string) => void
}) {
  const { t } = useI18n()
  return (
    <ul
      aria-label={t("detail.seasons.ariaLabel")}
      className="media-strip -mx-1 -mt-1 flex gap-4 overflow-x-auto px-1 pt-1 pb-2"
    >
      {entries.map((entry) => {
        const selected = entry.key === selectedKey
        const name = entry.kind === "owned" ? entry.season.name : entry.name
        return (
          <li key={entry.key} className="shrink-0" data-ghost-season={entry.kind === "ghost" || undefined}>
            <Pressable
              aria-pressed={selected}
              aria-label={entry.kind === "ghost" ? t("detail.seasons.notInLibrary", { name }) : undefined}
              onClick={() => onSelect(entry.key)}
              className="group flex w-36 flex-col gap-1.5 rounded-media outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span
                className={cn(
                  "block w-full transition-opacity",
                  selected ? "opacity-100" : "opacity-60 group-hover:opacity-100 group-focus-visible:opacity-100",
                )}
              >
                {entry.kind === "owned" ? (
                  <SeasonPoster season={entry.season} selected={selected} living={entry.living} />
                ) : (
                  <GhostSeasonPoster name={name} living={entry.living} selected={selected} />
                )}
              </span>
              <span
                className={cn(
                  "data-value w-full truncate text-center",
                  selected ? "text-primary" : "text-muted-foreground",
                )}
              >
                {name}
              </span>
            </Pressable>
          </li>
        )
      })}
    </ul>
  )
}

function EpisodeCard({
  episode: originalEpisode,
  parentId,
  nextUp,
  upgrade,
}: {
  episode: ItemSummary
  parentId: string
  nextUp: boolean
  upgrade: LivingArrival | null
}) {
  const i18n = useI18n()
  const { t } = i18n
  const protectedEpisode = useSpoilerProtection(originalEpisode)
  const episode = protectedEpisode ? concealEpisode(originalEpisode, i18n) : originalEpisode
  const { handlers, expanded, previewsEnabled } = usePreview(episode)
  const [imageIndex, setImageIndex] = useState(0)
  const image = protectedEpisode ? undefined : landscapeImageCandidates(episode, THUMBNAIL_WIDTH)[imageIndex]
  const progress = progressFraction(episode)
  const runtime = formatRuntime(episode.runtimeTicks, i18n)
  const rating = formatCommunityRating(episode.communityRating)

  return (
    <li
      {...handlers}
      data-expanded={expanded || undefined}
      data-inline-actions={!previewsEnabled || undefined}
      data-next-up={nextUp || undefined}
      className="signal-card catalog-card group flex flex-col gap-2"
    >
      <div
        className={cn(
          "media-frame relative aspect-video overflow-hidden rounded-media bg-card",
          nextUp ? "ring-2 ring-primary" : "ring-1 ring-hairline",
        )}
      >
        <Link
          to={`/item/${encodeURIComponent(episode.id)}`}
          aria-label={episode.name}
          className="absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {image ? (
            <img
              src={image}
              alt=""
              decoding="async"
              loading="lazy"
              onError={() => setImageIndex((current) => current + 1)}
              className="media-artwork-image h-full w-full object-cover"
            />
          ) : (
            <span className="grid h-full place-items-center px-2 text-center text-xs text-muted-foreground">
              {episode.indexNumber != null ? t("common.episodeNumber", { number: episode.indexNumber }) : episode.name}
            </span>
          )}
        </Link>
        <CardTechnicalReadout item={episode} />
        {upgrade && <UpgradeBadge arrival={upgrade} />}
        {previewsEnabled ? (
          <EpisodeActions episode={episode} parentId={parentId} />
        ) : (
          <CardInlineActions item={episode} playedContext={parentId} />
        )}
        {(progress > 0 || episode.played) && (
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 z-[7] h-[3px] bg-scrim/65"
            title={progress > 0 ? undefined : t("mediaCard.watched")}
          >
            <div className="h-full bg-primary" style={{ width: `${(progress || 1) * 100}%` }} />
          </div>
        )}
      </div>
      <div className="min-w-0">
        <Link
          to={`/item/${encodeURIComponent(episode.id)}`}
          className={cn(
            "block truncate rounded-sm text-sm font-medium outline-none transition-colors group-hover:text-primary focus-visible:ring-2 focus-visible:ring-ring",
            episode.played && "text-muted-foreground",
          )}
        >
          {episode.indexNumber != null && (
            <span className="mr-2 text-muted-foreground tabular-nums">{episode.indexNumber}.</span>
          )}
          {episode.name}
          {nextUp && <span className="sr-only">{t("detail.seasons.nextUpSr")}</span>}
        </Link>
        {(rating || runtime) && (
          <div className="data-value flex items-center gap-3 text-muted-foreground">
            {rating && (
              <span
                className="flex items-center gap-1 text-foreground"
                title={t("detail.ratings.jellyfinTitle", { rating })}
                aria-label={t("detail.ratings.jellyfinAria", { rating })}
              >
                <Star className="size-3 fill-current text-amber-400" aria-hidden />
                {rating}
              </span>
            )}
            {runtime && <span>{runtime}</span>}
          </div>
        )}
      </div>
    </li>
  )
}

function EpisodeActions({ episode, parentId }: { episode: ItemSummary; parentId: string }) {
  const { t } = useI18n()
  const play = usePlay()
  const setPlayed = useSetPlayed()
  const quality = useQualityOverride() ?? undefined
  const resumable = episode.positionTicks > 0

  return (
    <div className="absolute inset-x-0 bottom-0 z-[2] flex items-center gap-2 bg-gradient-to-t from-scrim/75 to-transparent p-2 pt-8 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
      <Button
        size="sm"
        disabled={play.isPending}
        onClick={() => play.mutate({ id: episode.id, resume: resumable, quality })}
      >
        <Play className="size-3 fill-current" />
        {resumable ? t("common.resume") : t("common.play")}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        aria-pressed={episode.played}
        onClick={() =>
          setPlayed.mutate({ id: episode.id, played: !episode.played, context: parentId })
        }
      >
        <Check className="size-3" />
        {episode.played ? t("common.markUnwatched") : t("common.markWatched")}
      </Button>
    </div>
  )
}

const GRID_CLASS = "grid grid-cols-[repeat(auto-fill,minmax(20rem,1fr))] gap-[var(--card-gap)]"

export function EpisodeGrid({
  entries,
  parentId,
  nextUpEpisodeId = null,
}: {
  entries: EpisodeEntry[]
  parentId: string
  nextUpEpisodeId?: string | null
}) {
  const { t } = useI18n()
  if (!entries.length) {
    return <p className="text-sm text-muted-foreground">{t("detail.seasons.empty")}</p>
  }
  return (
    <ul className={GRID_CLASS}>
      {entries.map((entry) =>
        entry.kind === "owned" ? (
          <EpisodeCard
            key={entry.key}
            episode={entry.episode}
            parentId={parentId}
            nextUp={entry.episode.id === nextUpEpisodeId}
            upgrade={entry.upgrade}
          />
        ) : (
          <GhostEpisodeCard key={entry.key} episode={entry.episode} />
        ),
      )}
    </ul>
  )
}

function EpisodeGridSkeleton() {
  return (
    <div className={GRID_CLASS}>
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="flex flex-col gap-2">
          <Skeleton className="aspect-video w-full rounded-media" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ))}
    </div>
  )
}

export function SeasonBrowser({
  entries,
  selectedKey,
  onSelect,
  episodes,
  episodesPending,
  episodesError,
  onRetry,
  nextUpEpisodeId,
  notice,
}: {
  entries: SeasonRailEntry[]
  selectedKey: string | null
  onSelect: (key: string) => void
  episodes: EpisodeEntry[]
  episodesPending: boolean
  episodesError: Error | null
  onRetry: () => void
  nextUpEpisodeId: string | null
  notice?: ReactNode
}) {
  const { t } = useI18n()
  if (!entries.length) return null
  const selected = entries.find((entry) => entry.key === selectedKey)
  return (
    <section className="flex flex-col gap-5 px-6 sm:px-10 lg:px-14">
      <h2 className="section-title">{t("detail.seasons.episodesHeading")}</h2>
      <SeasonRail entries={entries} selectedKey={selectedKey} onSelect={onSelect} />
      {notice}
      {episodesPending ? (
        <EpisodeGridSkeleton />
      ) : episodesError ? (
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <span>{t("detail.seasons.loadError")}</span>
          <Button variant="outline" size="sm" onClick={onRetry}>
            {t("common.tryAgain")}
          </Button>
        </div>
      ) : selected?.kind === "ghost" && !episodes.length ? (
        <p className="text-sm text-muted-foreground">{t("detail.seasons.sonarrUntracked")}</p>
      ) : (
        <EpisodeGrid
          entries={episodes}
          parentId={selected?.kind === "owned" ? selected.season.id : ""}
          nextUpEpisodeId={nextUpEpisodeId}
        />
      )}
    </section>
  )
}
