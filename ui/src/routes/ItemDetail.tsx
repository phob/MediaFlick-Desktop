import { useState } from "react"
import { concealEpisode, useSpoilerProtection } from "@/lib/viewing"
import { Layers } from "lucide-react"
import { Navigate, useLocation, useParams, useSearchParams, Link } from "react-router-dom"
import { CastRow, CrewRow } from "@/components/detail/CastRow"
import { DetailActions } from "@/components/detail/DetailActions"
import { DetailFacts } from "@/components/detail/DetailFacts"
import { DetailHero } from "@/components/detail/DetailHero"
import { MediaInfo } from "@/components/detail/MediaInfo"
import { LetterboxdReviews } from "@/components/detail/LetterboxdReviews"
import { DetailPageSkeleton, DetailBackdrop } from "@/components/detail/DetailPrimitives"
import { EndTime } from "@/components/detail/EndTime"
import { AudioPage } from "@/components/detail/AudioPage"
import { BookItemPage } from "@/components/detail/BookItemPage"
import { GenericItemPage } from "@/components/detail/GenericItemPage"
import { SeasonBrowser } from "@/components/detail/SeasonBrowser"
import { SimilarTitles } from "@/components/detail/SimilarTitles"
import { BingeGuardBanner, GhostSeasonNotice } from "@/components/living/BingeGuardBanner"
import { LivingItemActivity } from "@/components/living/LivingDetailStatus"
import { RequestDialog } from "@/components/seerr/RequestDialog"
import { PageErrorState } from "@/components/PageHeader"
import { Button } from "@/components/ui/button"
import { backdropUrl, type ItemAbout, type ItemDetail as Item, type ItemSummary } from "@/lib/api"
import { useRefreshAt } from "@/lib/clock"
import { formatRuntime } from "@/lib/format"
import { useI18n, type Translator } from "@/lib/i18n"
import {
  defaultDetailNavigationState,
  readDetailNavigationState,
  type DetailNavigationState,
} from "@/lib/navigation"
import { useCollectionSettings, useMovieCollection } from "@/lib/collection-queries"
import { useChildren, useItem, useItemAbout, useMediaInfo, useNextUp } from "@/lib/item-queries"
import { useLibraries } from "@/lib/library-queries"
import { seasonRailOrder } from "@/lib/seasons"
import { evaluateBingeGuard, mergeEpisodesWithLiving, mergeSeasonsWithLiving } from "@/lib/living-library"
import { useLivingSeries } from "@/lib/living-queries"
import { useSeriesRequests } from "@/lib/seerr-queries"
import { nextAiringDeadline, resolveNextAiring, resolveSeriesLifecycle } from "@/lib/series-status"

function episodeCode(episode: ItemSummary) {
  return episode.parentIndexNumber != null && episode.indexNumber != null
    ? `S${episode.parentIndexNumber}E${episode.indexNumber}`
    : null
}

function CollectionChip({ tmdbId }: { tmdbId: number }) {
  const { t } = useI18n()
  const settings = useCollectionSettings()
  const { data } = useMovieCollection(tmdbId, settings.data?.effectiveMode === "mediaFlick")
  const collection = data?.collection
  if (!collection) return null
  return (
    <Link
      to={`/collections/franchises/${collection.id}`}
      className="inline-flex w-fit items-center gap-1.5 rounded-full border border-edge bg-card px-3 py-1 text-xs text-muted-foreground shadow-lg shadow-scrim/40 transition hover:border-white/25 hover:text-foreground"
    >
      <Layers className="size-3" aria-hidden />
      {t("itemDetail.partOfPrefix")}&nbsp;<span className="font-medium text-foreground">{collection.name}</span>
    </Link>
  )
}

function NextUpNote({ episode }: { episode: ItemSummary }) {
  const i18n = useI18n()
  const { t } = i18n
  const hidden = useSpoilerProtection(episode)
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
      {t("itemDetail.nextUpNote", { summary: [episodeCode(episode), hidden ? null : episode.name].filter(Boolean).join(" · ") })}
      {episode.runtimeTicks && formatRuntime(episode.runtimeTicks, i18n) && episode.positionTicks <= 0 ? (
        <>
          <span className="text-primary/45" aria-hidden>/</span>
          <EndTime remainingTicks={episode.runtimeTicks} />
        </>
      ) : null}
    </p>
  )
}

export default function ItemDetail() {
  const i18n = useI18n()
  const { t } = i18n
  const { id } = useParams<{ id: string }>()
  const location = useLocation()
  const itemQuery = useItem(id)
  const { data: item, isPending, error } = itemQuery
  const about = useItemAbout(id)
  const children = useChildren(id, item?.kind === "Series")
  const libraries = useLibraries()

  if (error && !item) return (
    <div className="p-6 sm:p-10 lg:p-14">
      <PageErrorState
        description={error.message}
        action={<Button variant="outline" onClick={() => void itemQuery.refetch()}>{t("common.tryAgain")}</Button>}
      />
    </div>
  )
  if (isPending) return <DetailPageSkeleton />
  if (!item) return <div className="p-6 sm:p-10 lg:p-14"><PageErrorState title={t("itemDetail.unavailableTitle")} description={t("itemDetail.unavailableDescription")} /></div>

  const navigationState: DetailNavigationState =
    readDetailNavigationState(location.state)
    ?? defaultDetailNavigationState(item, libraries.data?.libraries ?? [], i18n)
  switch (item.layout) {
    case "generic":
      return <GenericItemPage key={item.id} item={item} about={about.data} navigationState={navigationState} />
    case "audio":
      return <AudioPage key={item.id} item={item} navigationState={navigationState} />
    case "book":
      return <BookItemPage key={item.id} item={item} about={about.data} navigationState={navigationState} />
    case "title":
      return (
        <TitleItemPage
          key={item.id}
          item={item}
          about={about.data}
          aboutPending={about.isPending}
          aboutFailed={about.isError}
          childItems={children.data?.items ?? []}
          navigationState={navigationState}
        />
      )
    default:
      return item satisfies never
  }
}

function TitleItemPage({
  item: originalItem,
  about,
  aboutPending,
  aboutFailed,
  childItems,
  navigationState,
}: {
  item: Item
  about: ItemAbout | undefined
  aboutPending: boolean
  aboutFailed: boolean
  childItems: ItemSummary[]
  navigationState: DetailNavigationState
}) {
  const i18n = useI18n()
  const { t } = i18n
  const id = originalItem.id
  const [searchParams, setSearchParams] = useSearchParams()
  const [revealed, setRevealed] = useState(false)
  const hidden = useSpoilerProtection(originalItem) && !revealed
  const item = hidden ? concealEpisode(originalItem, i18n) : originalItem
  const isSeries = item.kind === "Series"
  const isContainer = isSeries || item.kind === "Season"
  const media = useMediaInfo(id, !isContainer)
  const nextUp = useNextUp(id, isSeries)

  const seasons = seasonRailOrder(childItems.filter((child) => child.kind === "Season"))
  const nextUpItem = isSeries ? (nextUp.data?.item ?? null) : null
  const secondaryPlayTarget = isSeries ? (nextUp.data?.sequentialNext ?? null) : null
  const tmdbId = Number(item.providerIds.tmdb ?? "") || null
  const living = useLivingSeries(isSeries ? Number(item.providerIds.tvdb ?? "") || null : null, isSeries ? tmdbId : null)
  const livingSeries = living.data?.tracked ? living.data : null
  const requests = useSeriesRequests(isSeries ? tmdbId : null)
  const lifecycle = resolveSeriesLifecycle({
    seerr: requests.media?.productionStatus,
    seerrPending: requests.isLoading,
    sonarr: livingSeries?.seriesStatus,
    jellyfin: item.seriesStatus,
  })
  const [nowMs, setNowMs] = useState(() => Date.now())
  const nextAiring = resolveNextAiring(livingSeries, requests.media?.nextEpisode, new Date(nowMs))
  useRefreshAt(nextAiringDeadline(nextAiring), nowMs, setNowMs)
  const [requestSeasons, setRequestSeasons] = useState<number[] | null>(null)
  const rail = livingSeries
    ? mergeSeasonsWithLiving(seasons, livingSeries.seasons, requests.media?.seasons, i18n)
    : mergeSeasonsWithLiving(seasons, null, null, i18n)
  const ghostSeason = rail.find((entry) => entry.kind === "ghost" && entry.key === searchParams.get("season"))
  const selectedSeason = !isSeries || ghostSeason
    ? null
    : (seasons.find((season) => season.id === searchParams.get("season")) ??
      (nextUp.isPending
        ? (seasons.length === 1 ? seasons[0] : null)
        : (seasons.find((season) => season.id === nextUpItem?.seasonId) ?? seasons[0] ?? null)))
  const seasonChildren = useChildren(selectedSeason?.id)
  const seasonEpisodes = (seasonChildren.data?.items ?? []).filter(
    (child) => child.kind === "Episode",
  )
  const selectedEntry = ghostSeason ?? rail.find((entry) => entry.kind === "owned" && entry.season.id === selectedSeason?.id)
  const episodeEntries = mergeEpisodesWithLiving(ghostSeason ? [] : seasonEpisodes, selectedEntry?.living)
  const bingeGuard = ghostSeason || nextUp.isPending ? null : evaluateBingeGuard({
    seasonNumber: selectedSeason?.indexNumber ?? null,
    episodes: seasonEpisodes,
    nextUp: nextUpItem,
    ownedSeasonNumbers: seasons.flatMap((season) => (season.indexNumber === null ? [] : [season.indexNumber])),
    living: livingSeries,
    seerrSeasons: requests.media?.seasons,
  })
  const onRequest = requests.media && requests.canRequest ? (seasonNumber: number) => setRequestSeasons([seasonNumber]) : null
  const ghostRequestable = ghostSeason?.kind === "ghost" && ghostSeason.seerr?.status === "unknown"

  if (item.kind === "Season" && item.seriesId) {
    return (
      <Navigate
        to={`/item/${encodeURIComponent(item.seriesId)}?season=${encodeURIComponent(item.id)}`}
        replace
      />
    )
  }

  const episodeCount = isSeries
    ? seasons.reduce((total, season) => total + (season.childCount ?? 0), 0)
    : 0
  const backdrop = backdropUrl(item)

  const playTarget = isSeries ? nextUpItem : undefined

  return (
    <div className="detail-page relative isolate flex min-h-full min-w-0 flex-col gap-12 pb-16">
      {!hidden && backdrop && <DetailBackdrop src={backdrop} />}
      {hidden && <Button className="relative z-10" variant="outline" onClick={() => setRevealed(true)}>{t("itemDetail.revealSpoilers")}</Button>}
      <DetailHero
        item={item}
        about={hidden ? undefined : about}
        aboutPending={aboutPending}
        aboutFailed={aboutFailed}
        episodeCount={episodeCount || null}
        lifecycle={isSeries ? lifecycle : null}
        nextAiring={nextAiring}
        navigationState={navigationState}
      >
        {isSeries && nextUp.data?.item && <NextUpNote episode={nextUp.data.item} />}
        <LivingItemActivity item={item} />
        {!isSeries && item.providerIds.tmdb && (
          <CollectionChip tmdbId={Number(item.providerIds.tmdb)} />
        )}
        <DetailActions
          item={item}
          playTarget={playTarget}
          playLabel={playLabelFor(item, playTarget ?? null, i18n)}
          secondaryPlayTarget={secondaryPlayTarget}
        />
      </DetailHero>

      <LetterboxdReviews item={item} />

      {isSeries && rail.length > 0 && (
        <SeasonBrowser
          entries={rail}
          selectedKey={selectedEntry?.key ?? null}
          onSelect={(key) =>
            setSearchParams(
              (params) => {
                params.set("season", key)
                return params
              },
              { replace: true },
            )
          }
          episodes={episodeEntries}
          episodesPending={!ghostSeason && (!selectedSeason || seasonChildren.isPending)}
          episodesError={ghostSeason ? null : seasonChildren.error}
          onRetry={() => void seasonChildren.refetch()}
          nextUpEpisodeId={nextUpItem?.id ?? null}
          notice={ghostSeason?.kind === "ghost" ? (
            <GhostSeasonNotice seasonNumber={ghostSeason.seasonNumber} requestable={ghostRequestable} onRequest={onRequest} />
          ) : bingeGuard ? (
            <BingeGuardBanner alert={bingeGuard} onRequest={onRequest} />
          ) : null}
        />
      )}
      {requestSeasons && requests.media && (
        <RequestDialog result={requests.media} initialSeasons={requestSeasons} onClose={() => setRequestSeasons(null)} />
      )}

      <CastRow people={hidden ? [] : about?.people ?? []} />
      <CrewRow people={hidden ? [] : about?.people ?? []} />

      <div className="grid max-w-7xl gap-8 px-6 sm:px-10 lg:grid-cols-2 lg:px-14">
        <DetailFacts item={item} about={hidden ? undefined : about} />
        <MediaInfo
          itemId={item.id}
          sources={media.data?.sources}
          preference={media.data?.playbackPreference}
          isPending={!isContainer && media.isPending}
        />
      </div>

      <SimilarTitles item={item} />
    </div>
  )
}

function playLabelFor(item: Item, target: ItemSummary | null, i18n: Translator) {
  if (item.kind !== "Series" || !target) return undefined
  const resumable = target.positionTicks > 0
  const code = episodeCode(target)
  if (!code) return resumable ? i18n.t("common.resume") : i18n.t("common.play")
  return resumable
    ? i18n.t("itemDetail.resumeEpisode", { code })
    : i18n.t("itemDetail.playEpisode", { code })
}
