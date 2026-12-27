import {
  CalendarDays,
  ExternalLink,
  Library,
  Play,
  Plus,
  Star,
} from "lucide-react"
import { useState, type ReactNode } from "react"
import { Link, useLocation, useParams } from "react-router-dom"
import { MoreLikeThis } from "@/components/discovery/MoreLikeThis"
import { RequestDialog } from "@/components/seerr/RequestDialog"
import { LivingDiscoverStatus } from "@/components/living/LivingDetailStatus"
import { SeerrStatusBadge } from "@/components/seerr/SeerrStatusBadge"
import { DetailHeroLayout } from "@/components/detail/DetailHeroLayout"
import { ExternalLinksMenu } from "@/components/detail/ExternalLinksMenu"
import { DiscoverLetterboxdReviews } from "@/components/detail/LetterboxdReviews"
import {
  DetailBackdrop,
  DetailBackLink,
  DetailPeopleRail,
  DetailFact,
  DetailFactPanel,
  DetailPageSkeleton,
} from "@/components/detail/DetailPrimitives"
import { PageErrorState } from "@/components/PageHeader"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  api,
  seerrImageUrl,
  type NormalizedCollectionTitle,
  type SeerrCapabilities,
  type SeerrCompany,
  type SeerrMediaDetail,
  type SeerrReleaseDate,
} from "@/lib/api"
import { castSearchPath } from "@/lib/cast-search"
import { discoverCompanyPath } from "@/lib/discovery"
import { formatDate, formatLanguage } from "@/lib/format"
import { useI18n, type TranslationKey, type Translator } from "@/lib/i18n"
import { detailNavigationState, readDetailNavigationState } from "@/lib/navigation"
import { useCollectionTitle } from "@/lib/collection-queries"
import { useSeerrMedia, useSeerrStatus } from "@/lib/seerr-queries"
import { useLivingTitle } from "@/lib/living-queries"
import { titleKindLabel, titleKindOfCollection } from "@/lib/kinds"

function CompanyLinks({ companies, filter }: { companies: SeerrCompany[]; filter: "studio" | "network" }) {
  const { t } = useI18n()
  return (
    <span>
      {companies.map((company, index) => (
        <span key={company.id}>
          {index > 0 && ", "}
          <Link
            to={discoverCompanyPath(filter === "studio" ? { studio: company } : { network: company })}
            aria-label={
              filter === "studio"
                ? t("discoverDetail.discoverFilmsFrom", { name: company.name })
                : t("discoverDetail.discoverSeriesOn", { name: company.name })
            }
            className="text-primary hover:underline"
          >
            {company.name}
          </Link>
        </span>
      ))}
    </span>
  )
}

function CollectionSnapshotDetail({ item }: { item: NormalizedCollectionTitle }) {
  const i18n = useI18n()
  const { t } = i18n
  const location = useLocation()
  const back = readDetailNavigationState(location.state) ?? { from: "/collections", label: t("discoverDetail.backToCollections") }
  const poster = api.collections.providerArtworkUrl(item.posterPath, "w500")
  const backdrop = api.collections.providerArtworkUrl(item.backdropPath, "w1280")
  return (
    <div className="detail-page relative isolate flex min-h-full flex-col pb-16">
      {backdrop && <DetailBackdrop src={backdrop} />}
      <div className="relative z-10 flex flex-col gap-6 px-6 pt-10 sm:flex-row sm:px-10 lg:px-14">
        <div className="h-72 w-48 shrink-0 overflow-hidden rounded-lg bg-card ring-1 ring-edge">
          {poster ? <img src={poster} alt="" className="media-artwork-image h-full w-full object-cover" /> : <div className="h-full bg-gradient-to-br from-slate-700 to-slate-950" />}
        </div>
        <div className="max-w-3xl self-end pb-2">
          <DetailBackLink to={back.from} label={back.label} />
          <h1 className="text-3xl font-semibold tracking-tight">{item.title}</h1>
          <div className="mt-2 flex gap-2"><Badge variant="secondary">{titleKindLabel(titleKindOfCollection(item.mediaType), i18n)}</Badge>{item.year && <Badge variant="outline">{item.year}</Badge>}</div>
          {item.overview && <p className="mt-5 text-sm leading-relaxed text-foreground/85">{item.overview}</p>}
          <p className="mt-5 text-sm text-muted-foreground">{t("discoverDetail.seerrUnavailableForTitle")}</p>
        </div>
      </div>
    </div>
  )
}

function runtimeLabel(minutes: number | null, i18n: Translator) {
  if (!minutes || minutes <= 0) return null
  const hours = Math.floor(minutes / 60)
  return hours
    ? i18n.t("format.runtimeHoursMinutes", { hours, minutes: minutes % 60 })
    : i18n.t("format.runtimeMinutes", { minutes })
}

function moneyLabel(value: number | null, locale: string) {
  if (!value || value <= 0) return null
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
    notation: value >= 1_000_000_000 ? "compact" : "standard",
  }).format(value)
}

function safeHttpUrl(value: string | null) {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null
  } catch {
    return null
  }
}

function preferredRegion(locale: string) {
  try {
    const activeRegion = new Intl.Locale(locale).region
    if (activeRegion) return activeRegion
  } catch {
  }
  try {
    return new Intl.Locale(navigator.language).region ?? "US"
  } catch {
    return "US"
  }
}

function regionalReleaseDates(detail: SeerrMediaDetail, locale: string) {
  const preferred = preferredRegion(locale)
  const local = detail.releaseDates.filter((release) => release.region === preferred)
  const us = detail.releaseDates.filter((release) => release.region === "US")
  const releases = local.length ? local : us.length ? us : detail.releaseDates
  const unique = new Map<string, SeerrReleaseDate>()
  for (const release of releases) {
    unique.set(`${release.region}:${release.type}:${release.date}`, release)
  }
  return [...unique.values()].sort((left, right) => left.date.localeCompare(right.date))
}

const RELEASE_LABEL_KEYS = {
  premiere: "discoverDetail.release.premiere",
  "limited-cinema": "discoverDetail.release.limitedCinema",
  cinema: "seerr.activity.inCinemas.label",
  digital: "calendar.kind.digital",
  physical: "calendar.kind.physical",
  tv: "discoverDetail.release.tv",
} satisfies Record<SeerrReleaseDate["type"], TranslationKey>

function contentRating(detail: SeerrMediaDetail, releases: SeerrReleaseDate[], locale: string) {
  const preferred = preferredRegion(locale)
  return (
    detail.contentRatings.find((rating) => rating.region === preferred)?.rating ??
    detail.contentRatings.find((rating) => rating.region === "US")?.rating ??
    releases.find((release) => release.certification)?.certification ??
    null
  )
}

export function Cast({ detail }: { detail: Pick<SeerrMediaDetail, "cast"> }) {
  const { t } = useI18n()
  return <DetailPeopleRail heading={t("detail.cast")} entries={detail.cast.map((person) => ({
    key: `${person.id}-${person.name}`,
    name: person.name,
    role: person.character,
    imageUrl: seerrImageUrl(person.profilePath, "w185"),
    to: castSearchPath({ tmdbId: person.id, name: person.name }),
  }))} />
}

function Crew({ detail }: { detail: Pick<SeerrMediaDetail, "crew"> }) {
  const { t } = useI18n()
  return <DetailPeopleRail heading={t("detail.crew")} entries={(detail.crew ?? []).map((person) => ({
    key: String(person.id),
    name: person.name,
    role: person.jobs.join(", "),
    imageUrl: seerrImageUrl(person.profilePath, "w185"),
    to: castSearchPath({ tmdbId: person.id, name: person.name }),
  }))} />
}

function Seasons({ detail }: { detail: SeerrMediaDetail }) {
  const { locale, t, tPlural } = useI18n()
  if (!detail.seasons.length) return null
  return (
    <section className="flex flex-col gap-4 px-6 sm:px-10 lg:px-14">
      <h2 className="section-title">{t("discoverDetail.seasonsHeading")}</h2>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {detail.seasons.map((season) => {
          const airDate = formatDate(season.airDate, locale)
          return (
            <div
              key={season.seasonNumber}
              className="flex min-w-0 items-center justify-between gap-4 rounded-xl border border-border/60 bg-card px-4 py-3 shadow-lg shadow-scrim/40"
            >
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">
                  {season.name || t("living.seasonNumber", { number: season.seasonNumber })}
                </div>
                <div className="data-value mt-1 text-muted-foreground">
                  {season.episodeCount
                    ? tPlural("detail.episodeCount", season.episodeCount)
                    : t("discoverDetail.episodeCountUnknown")}
                  {airDate ? ` / ${airDate}` : ""}
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <SeerrStatusBadge status={season.status} activity={season.activity} />
                {season.status4k !== "unknown" && (
                  <span className="flex items-center gap-1">
                    <span className="data-label text-muted-foreground">4K</span>
                    <SeerrStatusBadge status={season.status4k} activity={season.activity4k} />
                  </span>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function requestable(detail: SeerrMediaDetail, capabilities: SeerrCapabilities | null | undefined) {
  const regularAvailable =
    detail.mediaType === "tv" && detail.seasons.length
      ? detail.seasons.some((season) => season.status === "unknown")
      : detail.status === "unknown"
  const fourKAvailable =
    detail.mediaType === "tv" && detail.seasons.length
      ? detail.seasons.some((season) => season.status4k === "unknown")
      : detail.status4k === "unknown"
  return Boolean(
    (capabilities?.[detail.mediaType].request && regularAvailable) ||
      (capabilities?.[detail.mediaType === "movie" ? "movie4k" : "tv4k"].request &&
        fourKAvailable),
  )
}

export default function DiscoverDetail() {
  const i18n = useI18n()
  const { locale, t, tPlural } = i18n
  const location = useLocation()
  const back = readDetailNavigationState(location.state) ?? { from: `/discover${location.search}`, label: t("navigation.backToDiscovery") }
  const { mediaType, tmdbId } = useParams<{ mediaType: string; tmdbId: string }>()
  const validMediaType = mediaType === "movie" || mediaType === "tv" ? mediaType : undefined
  const parsedId = Number(tmdbId)
  const validId = Number.isSafeInteger(parsedId) && parsedId > 0 ? parsedId : null
  const detail = useSeerrMedia(validMediaType, validId)
  const collectionTitle = useCollectionTitle(
    validMediaType,
    validId,
    Boolean(detail.error && !detail.data),
  )
  const seerrStatus = useSeerrStatus()
  const living = useLivingTitle(validMediaType, validId)
  const [requesting, setRequesting] = useState(false)

  if (!validMediaType || !validId) {
    return <div className="p-6 sm:p-10 lg:p-14"><PageErrorState title={t("discoverDetail.unavailableTitle")} description={t("discoverDetail.unavailableDescription")} /></div>
  }
  if (detail.isPending) return <DetailPageSkeleton />
  if (detail.error && !detail.data && collectionTitle.isPending) return <DetailPageSkeleton />
  if (detail.error && !detail.data && collectionTitle.data) {
    return <CollectionSnapshotDetail item={collectionTitle.data.item} />
  }
  if (detail.error && !detail.data) return (
    <div className="p-6 sm:p-10 lg:p-14">
      <PageErrorState
        description={t("discoverDetail.seerrUnavailableForTitle")}
        action={<Button variant="outline" onClick={() => void detail.refetch()}>{t("common.tryAgain")}</Button>}
      />
    </div>
  )
  if (!detail.data) return <div className="p-6 sm:p-10 lg:p-14"><PageErrorState title={t("discoverDetail.unavailableTitle")} description={t("discoverDetail.unavailableDescription")} /></div>

  const item = detail.data
  const libraryItemId = item.libraryItemId ?? living.libraryItemId
  const poster = seerrImageUrl(item.posterPath, "w500")
  const backdrop = seerrImageUrl(item.backdropPath, "w1280")
  const releases = regionalReleaseDates(item, locale)
  const rating = contentRating(item, releases, locale)
  const facts = [
    item.mediaType === "movie" ? t("kind.movie") : item.seriesType || t("kind.series"),
    item.year ? String(item.year) : null,
    runtimeLabel(item.runtimeMinutes, i18n),
    item.numberOfSeasons ? tPlural("detail.seasonCount", item.numberOfSeasons) : null,
    item.numberOfEpisodes ? tPlural("detail.episodeCount", item.numberOfEpisodes) : null,
  ].filter(Boolean)
  const nextEpisode = item.nextEpisode
  const nextEpisodeCode =
    nextEpisode?.seasonNumber != null && nextEpisode.episodeNumber != null
      ? `S${nextEpisode.seasonNumber}E${nextEpisode.episodeNumber}`
      : null
  const releaseFallback = releases.length ? null : formatDate(item.releaseDate, locale)
  const lastAirDate = formatDate(item.lastAirDate, locale)
  const nextEpisodeAirDate = formatDate(nextEpisode?.airDate, locale)
  const language = formatLanguage(item.originalLanguage, locale)
  const homepage = safeHttpUrl(item.homepage)
  const budget = moneyLabel(item.budget, locale)
  const revenue = moneyLabel(item.revenue, locale)
  const details: { key: string; label: string; value: ReactNode }[] = [
    item.originalTitle && item.originalTitle !== item.title
      ? { key: "originalTitle", label: t("discoverDetail.fact.originalTitle"), value: item.originalTitle }
      : null,
    item.productionStatus ? { key: "status", label: t("discoverDetail.fact.status"), value: item.productionStatus } : null,
    language ? { key: "originalLanguage", label: t("discoverDetail.fact.originalLanguage"), value: language } : null,
    item.productionCountries.length
      ? {
          key: "producedIn",
          label: t("discoverDetail.fact.producedIn"),
          value: item.productionCountries.map((country) => country.name || country.code).join(", "),
        }
      : null,
    item.spokenLanguages.length
      ? {
          key: "languages",
          label: t("discoverDetail.fact.languages"),
          value: item.spokenLanguages.map((spoken) => spoken.name || spoken.code).join(", "),
        }
      : null,
    item.studios.length
      ? {
          key: "studios",
          label: t("libraryFilters.facet.studio.listLabel"),
          value:
            item.mediaType === "movie" && item.studioRefs?.length ? (
              <CompanyLinks companies={item.studioRefs} filter="studio" />
            ) : (
              item.studios.join(", ")
            ),
        }
      : null,
    item.networks.length
      ? {
          key: "networks",
          label: t("libraryFilters.facet.network.listLabel"),
          value:
            item.mediaType === "tv" && item.networkRefs?.length ? (
              <CompanyLinks companies={item.networkRefs} filter="network" />
            ) : (
              item.networks.join(", ")
            ),
        }
      : null,
    budget ? { key: "budget", label: t("discoverDetail.fact.budget"), value: budget } : null,
    revenue ? { key: "revenue", label: t("discoverDetail.fact.revenue"), value: revenue } : null,
    homepage
      ? {
          key: "officialSite",
          label: t("discoverDetail.fact.officialSite"),
          value: (
            <a
              href={homepage}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-primary hover:underline"
            >
              {t("discoverDetail.openWebsite")}
              <ExternalLink className="size-3.5" />
            </a>
          ),
        }
      : null,
  ].filter((fact) => fact !== null)

  return (
    <div className="detail-page relative isolate flex min-h-full min-w-0 flex-col gap-12 pb-16">
      {backdrop && <DetailBackdrop src={backdrop} />}
      <DetailHeroLayout
        back={{
          to: back.from,
          label: back.label,
        }}
        poster={poster ? { src: poster, aspect: "poster" } : null}
        title={item.title}
        subtitle={
          item.tagline ? (
            <p className="mt-2 max-w-2xl text-base text-foreground/70 italic">
              {item.tagline}
            </p>
          ) : undefined
        }
        facts={facts}
        metadata={
          <>
            {rating && (
              <Badge variant="outline" className="data-label border-muted-foreground/40 px-1.5 py-0.5">
                {rating}
              </Badge>
            )}
            {item.voteAverage != null && item.voteAverage > 0 && (
              <span className="flex items-center gap-1 text-foreground">
                <Star className="size-3.5 fill-current text-amber-400" aria-hidden />
                {item.voteAverage.toFixed(1)}
                {item.voteCount ? (
                  <span className="text-muted-foreground">
                    ({item.voteCount.toLocaleString(locale)})
                  </span>
                ) : null}
              </span>
            )}
          </>
        }
        genres={item.genres.map((genre) => ({ label: genre }))}
        status={
          <>
            {libraryItemId ? <Badge>{t("seerr.card.inYourLibrary")}</Badge> : <SeerrStatusBadge status={item.status} activity={item.activity} />}
            {item.status4k !== "unknown" && (
              <span className="flex items-center gap-1">
                <span className="data-label text-muted-foreground">4K</span>
                <SeerrStatusBadge status={item.status4k} activity={item.activity4k} />
              </span>
            )}
          </>
        }
        overview={
          item.overview ? (
            <p className="max-w-3xl text-sm leading-relaxed text-foreground/90">
              {item.overview}
            </p>
          ) : undefined
        }
      >
        <div className="flex flex-wrap gap-2 pt-1">
          <LivingDiscoverStatus living={living} />
          {item.trailer && (
            <Button size="lg" variant="secondary" asChild>
              <a
                href={`https://www.youtube.com/watch?v=${item.trailer.key}`}
                target="_blank"
                rel="noreferrer"
              >
                <Play />
                {t("discoverDetail.watchTrailer")}
              </a>
            </Button>
          )}
          {libraryItemId && (
            <Button size="lg" variant={living.landed ? "secondary" : "default"} asChild>
              <Link
                to={`/item/${encodeURIComponent(libraryItemId)}`}
                state={detailNavigationState(location, undefined, i18n)}
              >
                <Library />
                {t("discoverDetail.openInLibrary")}
              </Link>
            </Button>
          )}
          {requestable(item, seerrStatus.data?.capabilities) && (
            <Button
              size="lg"
              variant={libraryItemId ? "outline" : "default"}
              onClick={() => setRequesting(true)}
            >
              <Plus />
              {t("calendar.requestOptions")}
            </Button>
          )}
          <ExternalLinksMenu links={item.externalLinks} />
        </div>
      </DetailHeroLayout>

      <DiscoverLetterboxdReviews mediaType={item.mediaType} tmdbId={item.tmdbId} />

      <Seasons detail={item} />
      <Cast detail={item} />
      <Crew detail={item} />
      <MoreLikeThis
        key={`${item.mediaType}:${item.tmdbId}`}
        mediaType={item.mediaType}
        tmdbId={item.tmdbId}
        titleName={item.title}
      />

      <div className="grid max-w-7xl gap-8 px-6 sm:px-10 lg:grid-cols-2 lg:px-14">
        <section className="flex flex-col gap-3">
          <h2 className="section-title">{t("discoverDetail.releaseSchedule")}</h2>
          <DetailFactPanel>
            {releases.map((release) => (
              <DetailFact key={`${release.type}-${release.date}`} label={t(RELEASE_LABEL_KEYS[release.type])}>
                <span className="flex flex-wrap items-center gap-2">
                  <CalendarDays className="size-4 text-primary" />
                  <span className="data-label text-muted-foreground">{release.region}</span>
                  {formatDate(release.date, locale)}
                  {release.certification && <Badge variant="outline">{release.certification}</Badge>}
                </span>
              </DetailFact>
            ))}
            {releaseFallback && (
              <DetailFact label={item.mediaType === "movie" ? t("discoverDetail.releaseLabel") : t("discoverDetail.firstAired")}>
                <span className="flex items-center gap-2">
                  <CalendarDays className="size-4 text-primary" />
                  {releaseFallback}
                </span>
              </DetailFact>
            )}
            {lastAirDate && (
              <DetailFact label={t("discoverDetail.lastAired")}>{lastAirDate}</DetailFact>
            )}
            {nextEpisode && (
              <DetailFact label={t("player.nextEpisode")}>
                <span className="flex flex-col">
                  <span>{[nextEpisodeCode, nextEpisode.name].filter(Boolean).join(" · ")}</span>
                  {nextEpisodeAirDate && (
                    <span className="data-value text-muted-foreground">
                      {nextEpisodeAirDate}
                    </span>
                  )}
                </span>
              </DetailFact>
            )}
            {!releases.length && !releaseFallback && !nextEpisode && (
              <DetailFact label={t("discoverDetail.releaseLabel")}>{t("discoverDetail.noReleaseDate")}</DetailFact>
            )}
          </DetailFactPanel>
        </section>

        {details.length > 0 && (
          <section className="flex flex-col gap-3">
            <h2 className="section-title">{t("common.details")}</h2>
            <DetailFactPanel>
              {details.map((fact) => (
                <DetailFact key={fact.key} label={fact.label}>
                  {fact.value}
                </DetailFact>
              ))}
            </DetailFactPanel>
          </section>
        )}
      </div>

      {requesting && <RequestDialog result={item} onClose={() => setRequesting(false)} />}
    </div>
  )
}
