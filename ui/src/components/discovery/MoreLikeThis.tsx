import { useState } from "react"
import { MediaCard } from "@/components/MediaCard"
import { MediaRail } from "@/components/MediaRail"
import { SeerrCard } from "@/components/seerr/SeerrCard"
import { Pressable } from "@/components/ui/pressable"
import { Skeleton } from "@/components/ui/skeleton"
import type { ItemSummary, SeerrCompany, SeerrDiscoverRow, SeerrMediaType, SeerrResult } from "@/lib/api"
import { discoverThemePath } from "@/lib/discovery"
import { useDismissTitle, useRecommendationsAvailable, useRelatedTitles } from "@/lib/discovery-queries"
import { useI18n } from "@/lib/i18n"
import { useSeerrDiscover, useSeerrMedia, useSeerrStatus } from "@/lib/seerr-queries"
import { cn } from "@/lib/utils"

const MAX_THEMES = 12

function ThemeStrip({ themes, selected, onSelect }: {
  themes: SeerrCompany[]
  selected: SeerrCompany | undefined
  onSelect: (theme: SeerrCompany | undefined) => void
}) {
  const { t } = useI18n()
  return (
    <div role="group" aria-label={t("discover.themes")} className="flex flex-wrap gap-2 px-6 sm:px-10 lg:px-14">
      {themes.map((theme) => {
        const active = theme.id === selected?.id
        return (
          <Pressable
            key={theme.id}
            aria-pressed={active}
            onClick={() => onSelect(active ? undefined : theme)}
            className={cn(
              "h-8 rounded-full border px-3 text-sm outline-none transition focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "border-primary bg-primary/15"
                : "border-edge text-muted-foreground hover:border-foreground/30 hover:text-foreground",
            )}
          >
            {theme.name}
          </Pressable>
        )
      })}
    </div>
  )
}

export function MoreLikeThis({ mediaType, tmdbId, owned = [] }: {
  mediaType: SeerrMediaType
  tmdbId: number | null
  owned?: ItemSummary[]
}) {
  const { t } = useI18n()
  const [theme, setTheme] = useState<SeerrCompany>()
  const available = useRecommendationsAvailable()
  const row: SeerrDiscoverRow = mediaType === "movie" ? "movies" : "tv"
  const related = useRelatedTitles(mediaType, tmdbId)
  const detail = useSeerrMedia(mediaType, tmdbId, available)
  const themed = useSeerrDiscover(row, { keyword: theme }, "all", Boolean(theme))
  const status = useSeerrStatus(available)
  const dismiss = useDismissTitle()

  const themes = detail.data?.keywords?.slice(0, MAX_THEMES) ?? []
  const relatedIds = new Set(related.data?.titles.map((title) => title.libraryItemId))
  const titles: SeerrResult[] | undefined = theme
    ? themed.data?.pages[0]?.results.filter((title) => title.tmdbId !== tmdbId)
    : related.data?.titles
  const ownedById = new Map(owned.map((item) => [item.id, item]))
  const local = theme ? [] : owned.filter((item) => !relatedIds.has(item.id))
  const count = (titles?.length ?? 0) + local.length
  if (!count && !theme) return null

  return (
    <MediaRail
      title={t("detail.moreLikeThis")}
      itemCount={count}
      resetKey={theme ? String(theme.id) : `${mediaType}:${tmdbId}`}
      viewAll={theme ? discoverThemePath(row, theme) : undefined}
      controls={themes.length ? <ThemeStrip themes={themes} selected={theme} onSelect={setTheme} /> : null}
    >
      {theme && themed.isPending
        ? Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-poster-h w-poster-w shrink-0 rounded-lg" />
          ))
        : null}
      {titles?.map((title) => {
        const item = title.libraryItemId ? ownedById.get(title.libraryItemId) : undefined
        return item ? (
          <MediaCard key={item.id} item={item} className="home-media-card shrink-0 snap-start" />
        ) : (
          <SeerrCard
            key={`${title.mediaType}-${title.tmdbId}`}
            result={title}
            capabilities={status.data?.capabilities}
            onDismiss={theme ? undefined : dismiss}
            className="shrink-0 snap-start"
          />
        )
      })}
      {local.map((item) => (
        <MediaCard key={item.id} item={item} className="home-media-card shrink-0 snap-start" />
      ))}
    </MediaRail>
  )
}
