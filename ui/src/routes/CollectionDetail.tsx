import { Layers } from "lucide-react"
import { useMemo, useState } from "react"
import { Link, useLocation, useParams } from "react-router-dom"
import { CollectionTitleGrid } from "@/components/CollectionTitleGrid"
import { MediaCard } from "@/components/MediaCard"
import { PageErrorState } from "@/components/PageHeader"
import { DetailBackdrop, DetailBackLink } from "@/components/detail/DetailPrimitives"
import { SeerrCard } from "@/components/seerr/SeerrCard"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  api,
  imageUrl,
  type ClassifiedCollectionTitle,
  type ItemSummary,
  type NormalizedCollectionTitle,
  type SeerrCapabilities,
  type SeerrResult,
} from "@/lib/api"
import {
  useCollectionSettings,
  useFranchise,
  useJellyfinCollection,
  useMyCollection,
} from "@/lib/collection-queries"
import { useCompanionCapabilities } from "@/lib/companion"
import { useSeerrMedia, useSeerrStatus } from "@/lib/seerr-queries"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n } from "@/lib/i18n"
import { detailNavigationState } from "@/lib/navigation"
import { useLocalDate } from "@/lib/local-date"
import { seerrMediaType, titleKindOfCollection } from "@/lib/kinds"

function CollectionShell({
  backTo,
  backHref,
  name,
  countLine,
  overview,
  backdrop,
  poster,
  status,
  onRetry,
  children,
}: {
  backTo: string
  backHref: string
  name: string
  countLine: string | null
  overview: string | null
  backdrop: string | null
  poster: string | null
  status?: string | null
  onRetry?: () => void
  children: React.ReactNode
}) {
  const { t } = useI18n()
  return (
    <div className="detail-page relative isolate flex min-h-full min-w-0 flex-col gap-8 pb-16">
      {backdrop && <DetailBackdrop src={backdrop} />}
      <header className="relative">
        <div className="relative z-10 flex items-end gap-6 px-6 pt-10 sm:px-10 lg:px-14">
          <div className="hidden h-40 w-27 shrink-0 overflow-hidden rounded-lg bg-card shadow-xl ring-1 ring-edge sm:block">
            {poster ? (
              <img src={poster} alt="" decoding="async" className="media-artwork-image h-full w-full object-cover" />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                <Layers className="size-7" aria-hidden />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1 pb-1">
            <DetailBackLink to={backHref} label={backTo} />
            <h1 className="mt-1 truncate text-2xl font-semibold tracking-tight">{name}</h1>
            {countLine && <p className="data-value mt-1 text-muted-foreground">{countLine}</p>}
            {status && <div className="mt-2 flex items-center gap-2 text-sm text-amber-300" role="status"><span>{status}</span>{onRetry && <Button size="sm" variant="outline" onClick={onRetry}>{t("collections.detail.retry")}</Button>}</div>}
          </div>
        </div>
        {overview && (
          <p className="relative z-10 mt-4 max-w-3xl px-6 text-sm leading-relaxed text-foreground/85 sm:px-10 lg:px-14">
            {overview}
          </p>
        )}
      </header>
      {children}
    </div>
  )
}

function TitleArtwork({ title }: { title: NormalizedCollectionTitle }) {
  const { t } = useI18n()
  const poster = api.collections.providerArtworkUrl(title.posterPath, "w342")
  return (
    <div className="relative h-poster-h w-poster-w overflow-hidden rounded-lg bg-card ring-1 ring-edge">
      {poster ? (
        <img src={poster} alt="" loading="lazy" className="media-artwork-image h-full w-full object-cover" />
      ) : (
        <div className="flex h-full items-end bg-gradient-to-br from-slate-700 to-slate-950 p-3 text-sm font-medium">
          {title.title}
        </div>
      )}
      {title.mediaType === "series" && (
        <Badge className="absolute left-2 top-2" variant="secondary">{t("kind.series")}</Badge>
      )}
    </div>
  )
}

function OwnedCard({
  title,
  item,
}: {
  title: ClassifiedCollectionTitle
  item: ItemSummary | undefined
}) {
  const i18n = useI18n()
  const { t } = i18n
  const navigationState = detailNavigationState(useLocation(), undefined, i18n)
  const primary = title.localItems[0]
  return (
    <div className="flex w-poster-w flex-col" data-collection-owned-card>
      {item ? (
        <MediaCard item={item} className="catalog-card" />
      ) : (
        <article className="catalog-card flex w-poster-w flex-col">
          {primary ? (
            <Link to={`/item/${encodeURIComponent(primary.id)}`} state={navigationState}>
              <TitleArtwork title={title} />
            </Link>
          ) : (
            <TitleArtwork title={title} />
          )}
          <div className="min-w-0 pt-2">
            <div className="truncate text-sm font-medium">{title.title}</div>
            <div className="data-value text-muted-foreground">
              {title.year ?? t("collections.detail.yearUnknown")}
            </div>
          </div>
        </article>
      )}
      {title.localItems.length > 1 && (
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer text-muted-foreground">{t("collections.detail.chooseEdition")}</summary>
          <div className="mt-1 flex flex-col gap-1">
            {title.localItems.map((edition) => (
              <Link
                key={edition.id}
                className="hover:underline"
                to={`/item/${encodeURIComponent(edition.id)}`}
                state={navigationState}
              >
                {edition.name}
              </Link>
            ))}
          </div>
        </details>
      )}
    </div>
  )
}

function discoveryResult(title: NormalizedCollectionTitle): SeerrResult {
  return {
    mediaType: seerrMediaType(titleKindOfCollection(title.mediaType)),
    tmdbId: title.tmdbId,
    title: title.title,
    year: title.year ?? null,
    overview: title.overview,
    posterPath: title.posterPath ?? null,
    backdropPath: title.backdropPath ?? null,
    voteAverage: null,
    status: "unknown",
    status4k: "unknown",
    libraryItemId: null,
  }
}

function MissingCard({
  title,
  requestsEnabled = true,
  capabilities,
}: {
  title: NormalizedCollectionTitle
  requestsEnabled?: boolean
  capabilities?: SeerrCapabilities | null
}) {
  const { t } = useI18n()
  const mediaType = seerrMediaType(titleKindOfCollection(title.mediaType))
  const media = useSeerrMedia(mediaType, title.tmdbId, requestsEnabled)

  if (requestsEnabled) {
    return (
      <SeerrCard
        result={media.data ?? discoveryResult(title)}
        capabilities={capabilities}
      />
    )
  }

  const artwork = <TitleArtwork title={title} />
  return (
    <article className="catalog-card flex w-poster-w flex-col">
      {artwork}
      <div className="min-w-0 pt-2">
        <div className="truncate text-sm font-medium">{title.title}</div>
        <div className="data-value text-muted-foreground">{title.year ?? t("collections.detail.yearUnknown")}</div>
      </div>
    </article>
  )
}

function SnapshotSections({
  owned,
  missing,
  items,
  libraryItems,
  ownershipAvailable,
}: {
  owned: ClassifiedCollectionTitle[]
  missing: NormalizedCollectionTitle[]
  items: NormalizedCollectionTitle[]
  libraryItems: ItemSummary[]
  ownershipAvailable: boolean
}) {
  const { t } = useI18n()
  const [expanded, setExpanded] = useState(false)
  const companionSeerr = useCompanionCapabilities().has("seerr")
  const seerr = useSeerrStatus(ownershipAvailable && missing.length > 0 && companionSeerr)
  const visibleMissing = expanded ? missing : missing.slice(0, 24)
  const libraryById = useMemo(
    () => new Map(libraryItems.map((item) => [item.id, item])),
    [libraryItems],
  )
  if (!ownershipAvailable) {
    return (
      <section className="flex flex-col gap-4 px-6 sm:px-10 lg:px-14">
        <div>
          <h2 className="section-title">{t("collections.detail.titlesHeading")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t("collections.ownershipUnavailable")}</p>
        </div>
        <CollectionTitleGrid
          items={items}
          itemKey={(title) => `${title.mediaType}:${title.tmdbId}`}
          renderItem={(title) => <MissingCard title={title} requestsEnabled={false} />}
        />
      </section>
    )
  }
  return (
    <>
      <section className="flex flex-col gap-4 px-6 sm:px-10 lg:px-14">
        <h2 className="section-title">{t("collections.detail.ownedHeading")}</h2>
        {owned.length ? (
          <CollectionTitleGrid
            items={owned}
            itemKey={(title) => `${title.mediaType}:${title.tmdbId}`}
            renderItem={(title) => (
              <OwnedCard title={title} item={libraryById.get(title.localItems[0]?.id ?? "")} />
            )}
          />
        ) : <p className="text-sm text-muted-foreground">{t("collections.detail.noOwned")}</p>}
      </section>
      {missing.length > 0 && (
        <section className="flex flex-col gap-4 px-6 sm:px-10 lg:px-14">
          <h2 className="section-title">{t("collections.detail.missingHeading")}</h2>
          <CollectionTitleGrid
            items={visibleMissing}
            itemKey={(title) => `${title.mediaType}:${title.tmdbId}`}
            renderItem={(title) => (
              <MissingCard
                title={title}
                requestsEnabled={Boolean(seerr.data?.linked && seerr.data.mapped)}
                capabilities={seerr.data?.capabilities}
              />
            )}
          />
          {missing.length >= 25 && (
            <Button className="self-start" variant="outline" onClick={() => setExpanded((value) => !value)}>
              {expanded ? t("collections.detail.showFewer") : t("collections.detail.showAll", { count: missing.length })}
            </Button>
          )}
        </section>
      )}
    </>
  )
}

function ErrorPage({ title, error, retry }: { title: string; error: Error; retry: () => void }) {
  const { t } = useI18n()
  return (
    <div className="p-6 sm:p-10 lg:p-14">
      <PageErrorState
        title={title}
        description={error.message}
        action={<Button variant="outline" onClick={() => void retry()}>{t("common.tryAgain")}</Button>}
      />
    </div>
  )
}

function lastUpdated(timestamp: number | null | undefined, locale: string) {
  return timestamp ? new Date(timestamp * 1000).toLocaleString(locale) : null
}

export function MyCollectionDetail() {
  const { locale, t } = useI18n()
  const { profileId } = useParams<{ profileId: string }>()
  const query = useMyCollection(profileId ?? null)
  const settings = useCollectionSettings()
  const [refreshing, setRefreshing] = useState(false)
  if (query.error && !query.data) return <ErrorPage title={t("collections.detail.loadError")} error={query.error} retry={() => { void query.refetch() }} />
  const data = query.data
  const profile = data?.profile
  const updated = lastUpdated(data?.refresh?.lastSuccess, locale)
  const providerAvailable = profile?.source.kind === "mdbListPublicList"
    ? Boolean(settings.data?.readiness.mdblist)
    : Boolean(settings.data?.readiness.tmdb)
  const providerUnavailable = Boolean(profile && settings.data && !providerAvailable)
  const stale = data?.refresh?.latestFailure
    ? updated ? t("collections.detail.updateFailedWithDate", { date: updated }) : t("collections.detail.updateFailed")
    : data?.status === "updating"
      ? providerUnavailable ? t("collections.detail.providerUnavailable") : t("collections.detail.waitingForResults")
      : data?.overdue ? updated ? t("collections.detail.lastUpdated", { date: updated }) : t("collections.detail.resultsUnavailableSentence") : null
  const retry = profile && stale && providerAvailable ? () => {
    setRefreshing(true)
    void api.collections.refreshProfile(profile.id).then(
      () => void query.refetch(),
      (error: Error) => toastFailure(error),
    ).finally(() => setRefreshing(false))
  } : undefined
  return (
    <CollectionShell
      backTo={t("collections.my.title")}
      backHref="/collections/mine"
      name={profile?.title ?? "…"}
      countLine={data?.status === "updating"
        ? providerUnavailable ? t("collections.franchises.resultsUnavailableTitle") : t("collections.detail.updatingResults")
        : data?.status === "resultsUnavailable"
          ? t("collections.franchises.resultsUnavailableTitle")
          : data
            ? data.missing.length
              ? t("collections.ownedAndMissingCount", { owned: data.owned.length, missing: data.missing.length })
              : t("collections.ownedCount", { owned: data.owned.length })
            : null}
      overview={profile?.description ?? null}
      backdrop={null}
      poster={profile?.customPosterId ? api.collections.artworkUrl(profile.customPosterId) : null}
      status={stale}
      onRetry={refreshing ? undefined : retry}
    >
      {data && <SnapshotSections owned={data.owned} missing={data.missing} items={data.items} libraryItems={data.libraryItems} ownershipAvailable={data.ownershipAvailable !== false} />}
    </CollectionShell>
  )
}

export function FranchiseCollectionDetail() {
  const { t } = useI18n()
  const { tmdbCollectionId } = useParams<{ tmdbCollectionId: string }>()
  const numericId = Number(tmdbCollectionId)
  const id = Number.isSafeInteger(numericId) && numericId > 0 ? numericId : null
  const date = useLocalDate()
  const query = useFranchise(id, date)
  if (query.error && !query.data) return <ErrorPage title={t("collections.detail.loadFranchiseError")} error={query.error} retry={() => { void query.refetch() }} />
  const data = query.data
  return (
    <CollectionShell
      backTo={t("collections.franchises.title")}
      backHref="/collections/franchises"
      name={data?.name ?? "…"}
      countLine={data?.ownershipAvailable === false
        ? t("collections.ownershipUnavailable")
        : data
          ? data.missing.length
            ? t("collections.ownedAndMissingCount", { owned: data.owned.length, missing: data.missing.length })
            : t("collections.ownedCount", { owned: data.owned.length })
          : null}
      overview={null}
      backdrop={api.collections.providerArtworkUrl(data?.backdropPath, "w1280")}
      poster={api.collections.providerArtworkUrl(data?.posterPath, "w342")}
    >
      {data && <SnapshotSections owned={data.owned} missing={data.missing} items={data.items ?? [...data.owned, ...data.missing]} libraryItems={data.libraryItems} ownershipAvailable={data.ownershipAvailable !== false} />}
    </CollectionShell>
  )
}

export function JellyfinCollectionDetail() {
  const { t, tPlural } = useI18n()
  const { boxSetId } = useParams<{ boxSetId: string }>()
  const query = useJellyfinCollection(boxSetId ?? null)
  if (query.error && !query.data) return <ErrorPage title={t("collections.detail.loadJellyfinError")} error={query.error} retry={() => { void query.refetch() }} />
  const data = query.data
  return (
    <CollectionShell
      backTo={t("collections.jellyfin.title")}
      backHref="/collections/jellyfin"
      name={data?.name ?? "…"}
      countLine={data ? tPlural("common.itemCount", data.items.length) : null}
      overview={null}
      backdrop={data?.backdropImageTag ? imageUrl({ id: data.id, primaryImageTag: null }, "Backdrop", 1280, data.backdropImageTag) : null}
      poster={data?.primaryImageTag ? imageUrl({ id: data.id, primaryImageTag: data.primaryImageTag }, "Primary", 342) : null}
    >
      <section className="flex flex-col gap-4 px-6 sm:px-10 lg:px-14">
        <h2 className="section-title">{t("collections.detail.itemsHeading")}</h2>
        {data && (
          <CollectionTitleGrid
            items={data.items}
            itemKey={(item) => item.id}
            renderItem={(item) => <MediaCard item={item} className="catalog-card" />}
          />
        )}
      </section>
    </CollectionShell>
  )
}
