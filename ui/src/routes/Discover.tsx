import { useQuery } from "@tanstack/react-query"
import { Filter, Search, Sparkles, X } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { AskTab } from "@/components/discovery/AskTab"
import { ForYou } from "@/components/discovery/ForYou"
import { PageHeader } from "@/components/PageHeader"
import { SeerrResults } from "@/components/seerr/SeerrResults"
import { StudioCombobox } from "@/components/seerr/StudioCombobox"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useLiveSearch } from "@/hooks/use-live-search"
import { useCompanionCapabilities } from "@/lib/companion"
import {
  SEERR_DISCOVER_ROWS,
  api,
  seerrImageUrl,
  type SeerrCompany,
  type SeerrDiscoverFilters,
  type SeerrDiscoverRow,
  type SeerrMediaType,
  type SeerrResult,
} from "@/lib/api"
import {
  DISCOVERY_FILTER_KEYS,
  RELEASE_DECADES,
  defaultDiscoveryFilters,
  discoveryResultSetKey,
  discoveryResultsForSet,
  readDiscoveryFilters,
  type DiscoveryAvailability,
  writeDiscoveryFilters,
} from "@/lib/discovery"
import { useAskAvailable, useDiscoveryDraft, useRecommendationsAvailable } from "@/lib/discovery-queries"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import { useInfiniteSeerrSearch, useSeerrDiscover, useSeerrGenres } from "@/lib/seerr-queries"
import { queryKeys } from "@/lib/query-client"
import { cn } from "@/lib/utils"
import { Pressable } from "@/components/ui/pressable"

type AvailabilityFilter = DiscoveryAvailability
type SearchMediaFilter = "all" | SeerrMediaType
const BASIC_DISCOVERY_ROWS = SEERR_DISCOVER_ROWS.filter((entry) =>
  ["trending", "movies", "tv"].includes(entry),
)

const ROW_LABELS: Record<SeerrDiscoverRow, TranslationKey> = {
  trending: "discover.row.trending.label",
  movies: "discover.row.movies.label",
  tv: "discover.row.tv.label",
  "upcoming-movies": "discover.row.upcomingMovies.label",
  "upcoming-tv": "discover.row.upcomingTv.label",
}

const FOR_YOU = "for-you"
const ASK = "ask"
const MAX_QUESTION_CHARS = 500

function discoverRow(value: string | null): SeerrDiscoverRow {
  return SEERR_DISCOVER_ROWS.find((row) => row === value) ?? "trending"
}

function availabilityFilter(value: string | null): AvailabilityFilter {
  return value === "outside" || value === "library" ? value : "all"
}

function searchMediaFilter(value: string): SearchMediaFilter {
  return value === "movie" || value === "tv" ? value : "all"
}

function trendingMediaFilter(value: string): NonNullable<SeerrDiscoverFilters["mediaType"]> {
  return value === "movie" || value === "tv" ? value : "all"
}

function trendingTimeWindow(value: string): NonNullable<SeerrDiscoverFilters["timeWindow"]> {
  return value === "week" ? "week" : "day"
}

function catalogueSort(value: string): NonNullable<SeerrDiscoverFilters["sort"]> {
  return value === "rating" || value === "newest" ? value : "popular"
}

function filterResults(
  results: SeerrResult[] | undefined,
  availability: AvailabilityFilter,
  mediaType: SearchMediaFilter = "all",
) {
  return results?.filter((result) => {
    if (mediaType !== "all" && result.mediaType !== mediaType) return false
    if (availability === "outside") return !result.libraryItemId
    if (availability === "library") return Boolean(result.libraryItemId)
    return true
  })
}

function PaginationTail({
  active = true,
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
}: {
  active?: boolean
  hasNextPage: boolean
  isFetchingNextPage: boolean
  fetchNextPage: () => Promise<void>
}) {
  const { t } = useI18n()
  const sentinel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const node = sentinel.current
    if (!node || !active || !hasNextPage || isFetchingNextPage) return

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void fetchNextPage()
      },
      { rootMargin: "600px 0px" },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [active, fetchNextPage, hasNextPage, isFetchingNextPage])

  return (
    <>
      {isFetchingNextPage ? (
        <div className="flex flex-wrap gap-[var(--card-gap)]" aria-label={t("common.loading")}>
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-poster-h w-poster-w shrink-0 rounded-media" />
          ))}
        </div>
      ) : null}
      {hasNextPage ? <div ref={sentinel} className="h-px" aria-hidden /> : null}
    </>
  )
}

function FilterField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="data-label text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

function AvailabilitySelect({
  value,
  onChange,
}: {
  value: AvailabilityFilter
  onChange: (value: AvailabilityFilter) => void
}) {
  const { t } = useI18n()
  return (
    <FilterField label={t("browse.library")}>
      <Select value={value} onValueChange={(next) => onChange(availabilityFilter(next))}>
        <SelectTrigger className="h-10 min-w-40 border-edge bg-field">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{t("libraryFilters.allTitles")}</SelectItem>
          <SelectItem value="outside">{t("discover.availability.outside")}</SelectItem>
          <SelectItem value="library">{t("discover.availability.library")}</SelectItem>
        </SelectContent>
      </Select>
    </FilterField>
  )
}

function GenreBrowser({
  mediaType,
  selected,
  onSelect,
}: {
  mediaType: SeerrMediaType
  selected: number | undefined
  onSelect: (genre: number | undefined) => void
}) {
  const { t } = useI18n()
  const genres = useSeerrGenres(mediaType)

  return (
    <section className="flex flex-col gap-3" aria-labelledby="discover-genres">
      <div className="flex items-center gap-3">
        <span className="rail-marker" aria-hidden />
        <h2 id="discover-genres" className="text-base font-semibold tracking-tight">
          {t("discover.browseByGenre")}
        </h2>
        <span className="rail-rule min-w-6 flex-1" aria-hidden />
      </div>
      {genres.error ? (
        <p className="text-sm text-destructive">{genres.error.message}</p>
      ) : (
        <div className="media-strip -mx-1 flex snap-x gap-3 overflow-x-auto px-1 pt-1 pb-2">
          <Pressable
            aria-pressed={!selected}
            onClick={() => onSelect(undefined)}
            className={cn(
              "group relative h-20 w-36 shrink-0 snap-start overflow-hidden rounded-media border bg-card text-left outline-none transition focus-visible:ring-2 focus-visible:ring-ring",
              !selected ? "border-primary" : "border-edge hover:border-white/30",
            )}
          >
            <span className="absolute inset-0 bg-[radial-gradient(circle_at_20%_15%,color-mix(in_srgb,var(--primary)_30%,transparent),transparent_55%),linear-gradient(135deg,var(--card),var(--background))]" />
            <span className="absolute inset-x-3 bottom-3 text-sm font-semibold">{t("discover.allGenres")}</span>
          </Pressable>
          {genres.isPending
            ? Array.from({ length: 7 }, (_, index) => (
                <Skeleton key={index} className="h-20 w-36 shrink-0 rounded-media" />
              ))
            : genres.data?.map((genre) => {
                const backdrop = seerrImageUrl(genre.backdrops[0], "w300")
                return (
                  <Pressable
                    key={genre.id}
                    aria-pressed={selected === genre.id}
                    onClick={() => onSelect(genre.id)}
                    className={cn(
                      "group relative h-20 w-36 shrink-0 snap-start overflow-hidden rounded-media border bg-card text-left outline-none transition focus-visible:ring-2 focus-visible:ring-ring",
                      selected === genre.id
                        ? "border-primary"
                        : "border-edge hover:border-white/30",
                    )}
                  >
                    {backdrop ? (
                      <img
                        src={backdrop}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="media-backdrop-image absolute inset-0 h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]"
                      />
                    ) : null}
                    <span className="absolute inset-0 bg-gradient-to-t from-scrim via-scrim/45 to-scrim/10" />
                    <span className="absolute inset-x-3 bottom-3 truncate text-sm font-semibold">
                      {genre.name}
                    </span>
                  </Pressable>
                )
              })}
        </div>
      )}
    </section>
  )
}

function NetworkSelect({
  value,
  onChange,
}: {
  value: SeerrCompany | undefined
  onChange: (network: SeerrCompany | undefined) => void
}) {
  const { t } = useI18n()
  const networks = useQuery({
    queryKey: queryKeys.seerrNetworks,
    queryFn: ({ signal }) => api.seerr.networks(signal),
    staleTime: Infinity,
    retry: false,
  })
  if (networks.error) {
    return <p className="flex h-10 items-center text-sm text-destructive">{t("common.listFailed")}</p>
  }
  const listed = networks.data?.networks
  const options = [
    ...(value && !listed?.some((network) => network.id === value.id) ? [value] : []),
    ...(listed ?? []),
  ]
  return (
    <Select
      value={value ? String(value.id) : "all"}
      onValueChange={(id) => onChange(options.find((network) => String(network.id) === id))}
    >
      <SelectTrigger
        aria-label={t("discover.filterByNetworkAria")}
        className="h-10 min-w-44 border-edge bg-field"
        disabled={networks.isPending && !value}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{t("libraryFilters.facet.network.any")}</SelectItem>
        {options.map((network) => (
          <SelectItem key={network.id} value={String(network.id)}>
            {network.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function CompanyFilterChip({
  label,
  company,
  onClear,
}: {
  label: string
  company: SeerrCompany
  onClear: () => void
}) {
  const { t } = useI18n()
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      aria-label={t("discover.clearFilterAria", { filter: label.toLowerCase(), name: company.name })}
      onClick={onClear}
      className="h-8 max-w-72 gap-1.5 rounded-full border border-primary/40 bg-primary/15 pr-2 pl-3"
    >
      <span className="data-label text-muted-foreground">{label}</span>
      <span className="truncate">{company.name}</span>
      <X className="size-3.5" />
    </Button>
  )
}

function DiscoveryControls({
  row,
  filters,
  onFiltersChange,
  availability,
  onAvailabilityChange,
  advancedDiscovery = true,
  decadeDiscovery = true,
  studioNetworkDiscovery = false,
}: {
  row: SeerrDiscoverRow
  filters: SeerrDiscoverFilters
  onFiltersChange: (filters: SeerrDiscoverFilters) => void
  availability: AvailabilityFilter
  onAvailabilityChange: (value: AvailabilityFilter) => void
  advancedDiscovery?: boolean
  decadeDiscovery?: boolean
  studioNetworkDiscovery?: boolean
}) {
  const { t } = useI18n()
  const catalogue = row === "movies" || row === "tv"
  const catalogueMediaType = row === "movies" ? "movie" : "tv"

  return (
    <div className="flex flex-wrap items-end gap-3 border-y border-hairline bg-white/[0.025] px-4 py-3">
      <div className="mr-1 flex h-10 items-center gap-2 text-sm font-medium text-foreground/80">
        <Filter className="size-4 text-primary" />
        {t("discover.refine")}
      </div>

      {advancedDiscovery && row === "trending" ? (
        <>
          <FilterField label={t("discover.format")}>
            <Select
              value={filters.mediaType ?? "all"}
              onValueChange={(mediaType) =>
                onFiltersChange({
                  ...filters,
                  mediaType: trendingMediaFilter(mediaType),
                })
              }
            >
              <SelectTrigger className="h-10 min-w-32 border-edge bg-field">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("discover.format.all")}</SelectItem>
                <SelectItem value="movie">{t("browse.movies")}</SelectItem>
                <SelectItem value="tv">{t("browse.series")}</SelectItem>
              </SelectContent>
            </Select>
          </FilterField>
          <FilterField label={t("discover.window")}>
            <Select
              value={filters.timeWindow ?? "day"}
              onValueChange={(timeWindow) =>
                onFiltersChange({
                  ...filters,
                  timeWindow: trendingTimeWindow(timeWindow),
                })
              }
            >
              <SelectTrigger className="h-10 min-w-28 border-edge bg-field">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="day">{t("home.release.today")}</SelectItem>
                <SelectItem value="week">{t("discover.window.thisWeek")}</SelectItem>
              </SelectContent>
            </Select>
          </FilterField>
        </>
      ) : null}

      {advancedDiscovery && catalogue ? (
        <>
          <FilterField label={t("discover.sort")}>
            <Select
              value={filters.sort ?? "popular"}
              onValueChange={(sort) =>
                onFiltersChange({
                  ...filters,
                  sort: catalogueSort(sort),
                })
              }
            >
              <SelectTrigger className="h-10 min-w-36 border-edge bg-field">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="popular">{t("discover.sort.popular")}</SelectItem>
                <SelectItem value="rating">{t("discover.sort.rating")}</SelectItem>
                <SelectItem value="newest">{t("discover.sort.newest")}</SelectItem>
              </SelectContent>
            </Select>
          </FilterField>
          {decadeDiscovery ? (
            <FilterField label={t("libraryFilters.releaseDecade")}>
              <Select
                value={filters.decade ? String(filters.decade) : "all"}
                onValueChange={(decade) =>
                  onFiltersChange({
                    ...filters,
                    decade: decade === "all" ? undefined : Number(decade),
                  })
                }
              >
                <SelectTrigger
                  aria-label={t("discover.filterByDecadeAria")}
                  className="h-10 min-w-52 border-edge bg-field"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("libraryFilters.anyDecade")}</SelectItem>
                  {RELEASE_DECADES[catalogueMediaType].map((decade) => (
                    <SelectItem key={decade.value} value={String(decade.value)}>
                      {t("libraryFilters.decade", { decade: decade.value })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FilterField>
          ) : null}
          {studioNetworkDiscovery && row === "movies" ? (
            <FilterField label={t("libraryFilters.facet.studio.label")}>
              <StudioCombobox
                value={filters.studio}
                onValueChange={(studio) => onFiltersChange({ ...filters, studio })}
              />
            </FilterField>
          ) : null}
          {studioNetworkDiscovery && row === "tv" ? (
            <FilterField label={t("libraryFilters.facet.network.label")}>
              <NetworkSelect
                value={filters.network}
                onChange={(network) => onFiltersChange({ ...filters, network })}
              />
            </FilterField>
          ) : null}
          <FilterField label={t("discover.minimumScore")}>
            <Select
              value={String(filters.minRating ?? 0)}
              onValueChange={(rating) =>
                onFiltersChange({
                  ...filters,
                  minRating: Number(rating) || undefined,
                })
              }
            >
              <SelectTrigger className="h-10 min-w-32 border-edge bg-field">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="0">{t("discover.score.any")}</SelectItem>
                <SelectItem value="6">{t("discover.score.60")}</SelectItem>
                <SelectItem value="7">{t("discover.score.70")}</SelectItem>
                <SelectItem value="8">{t("discover.score.80")}</SelectItem>
              </SelectContent>
            </Select>
          </FilterField>
        </>
      ) : null}

      <AvailabilitySelect value={availability} onChange={onAvailabilityChange} />

      {filters.studio || filters.network || filters.keyword ? (
        <div className="flex h-10 flex-wrap items-center gap-2" aria-label={t("libraryFilters.activeFiltersAria")} role="group">
          {filters.studio ? (
            <CompanyFilterChip
              label={t("libraryFilters.facet.studio.label")}
              company={filters.studio}
              onClear={() => onFiltersChange({ ...filters, studio: undefined })}
            />
          ) : null}
          {filters.network ? (
            <CompanyFilterChip
              label={t("libraryFilters.facet.network.label")}
              company={filters.network}
              onClear={() => onFiltersChange({ ...filters, network: undefined })}
            />
          ) : null}
          {filters.keyword ? (
            <CompanyFilterChip
              label={t("discover.theme")}
              company={filters.keyword}
              onClear={() => onFiltersChange({ ...filters, keyword: undefined })}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function DiscoverRow({
  row,
  filters,
  availability,
  resultSetKey,
}: {
  row: SeerrDiscoverRow
  filters: SeerrDiscoverFilters
  availability: AvailabilityFilter
  resultSetKey: string
}) {
  const { locale, t } = useI18n()
  const results = useSeerrDiscover(row, filters, availability)
  const pages = results.data?.pages
  const items = discoveryResultsForSet(resultSetKey, pages)
  const visible = filterResults(items, availability)
  const rowKey = ROW_LABELS[row]
  const total = pages?.find((page) => page.resultSetKey === resultSetKey)?.totalResults

  return (
    <section className="flex flex-col gap-5" aria-labelledby="discover-results">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="discover-results" className="section-title">
          {t(rowKey)}
        </h2>
        {total !== undefined ? (
          <span className="data-label text-muted-foreground">
            {t("discover.loadedOfTotal", { loaded: visible?.length ?? 0, total: total.toLocaleString(locale) })}
          </span>
        ) : null}
      </div>
      <SeerrResults
        results={visible}
        isPending={results.isPending}
        error={results.error}
        placeholders={12}
        resultSetKey={resultSetKey}
      />
      <PaginationTail
        active={!results.isFetching}
        hasNextPage={Boolean(results.hasNextPage)}
        isFetchingNextPage={results.isFetchingNextPage}
        fetchNextPage={() => results.fetchNextPage().then(() => undefined)}
      />
    </section>
  )
}

function SearchResults({
  term,
  availability,
  onAvailabilityChange,
  onAskInstead,
}: {
  term: string
  availability: AvailabilityFilter
  onAvailabilityChange: (value: AvailabilityFilter) => void
  onAskInstead?: () => void
}) {
  const { locale, t } = useI18n()
  const [mediaType, setMediaType] = useState<SearchMediaFilter>("all")
  const search = useInfiniteSeerrSearch(term)
  const pages = search.data?.pages
  const items = pages?.flatMap((page) => page.results)
  const visible = filterResults(items, availability, mediaType)
  const total = pages?.[0]?.totalResults

  return (
    <section className="flex flex-col gap-5" aria-labelledby="search-results">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="search-results" className="section-title">
          {t("browse.resultsFor", { search: term })}
        </h2>
        {total !== undefined ? (
          <span className="data-label text-muted-foreground">
            {t("discover.loadedOfTotal", { loaded: visible?.length ?? 0, total: total.toLocaleString(locale) })}
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-end gap-3 border-y border-hairline bg-white/[0.025] px-4 py-3">
        <div className="mr-1 flex h-10 items-center gap-2 text-sm font-medium text-foreground/80">
          <Filter className="size-4 text-primary" />
          {t("discover.refine")}
        </div>
        <FilterField label={t("discover.format")}>
          <Select value={mediaType} onValueChange={(value) => setMediaType(searchMediaFilter(value))}>
            <SelectTrigger className="h-10 min-w-32 border-edge bg-field">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("discover.format.all")}</SelectItem>
              <SelectItem value="movie">{t("browse.movies")}</SelectItem>
              <SelectItem value="tv">{t("browse.series")}</SelectItem>
            </SelectContent>
          </Select>
        </FilterField>
        <AvailabilitySelect value={availability} onChange={onAvailabilityChange} />
      </div>
      <SeerrResults
        results={visible}
        isPending={search.isPending}
        error={search.error}
        placeholders={12}
      />
      <PaginationTail
        active={!search.isFetching}
        hasNextPage={Boolean(search.hasNextPage)}
        isFetchingNextPage={search.isFetchingNextPage}
        fetchNextPage={() => search.fetchNextPage().then(() => undefined)}
      />
      {onAskInstead ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-hairline bg-card/60 px-4 py-3">
          <span className="text-sm text-muted-foreground">
            {t("discover.ask.searchBridge", { search: term })}
          </span>
          <Button type="button" variant="secondary" size="sm" onClick={onAskInstead}>
            <Sparkles className="size-4" />
            {t("discover.ask.tab")}
          </Button>
        </div>
      ) : null}
    </section>
  )
}

export default function Discover() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const companion = useCompanionCapabilities()
  const term = params.get("q") ?? ""
  const commitSearch = useCallback(
    (next: string) => {
      setParams(
        (previous) => {
          const nextParams = new URLSearchParams(previous)
          if (next) nextParams.set("q", next)
          else nextParams.delete("q")
          return nextParams
        },
        { replace: true },
      )
    },
    [setParams],
  )
  const [draft, setDraft, flushSearch] = useLiveSearch(term, commitSearch)
  const askAvailable = useAskAvailable()
  const recommendations = useRecommendationsAvailable()
  const [, setDiscoveryDraft] = useDiscoveryDraft()
  const companionManaged = companion.has("seerr")
  const companionDiscoveryV3 = companion.has("seerr-discovery-v3")
  const companionDiscoveryV4 = companion.has("seerr-discovery-v4")
  const advancedDiscovery =
    !companion.isPending &&
    (!companionManaged ||
      companion.has("seerr-discovery-v2") ||
      companionDiscoveryV3 ||
      companionDiscoveryV4)
  const decadeDiscovery = advancedDiscovery && (!companionManaged || companionDiscoveryV4)
  const studioNetworkDiscovery = advancedDiscovery && companion.has("seerr-discovery-v5")
  const discoveryRows = advancedDiscovery
    ? SEERR_DISCOVER_ROWS
    : BASIC_DISCOVERY_ROWS
  const requestedRowValue = params.get("row")
  const requestedRow = discoverRow(requestedRowValue)
  const askTab = recommendations && requestedRowValue === ASK
  const forYou = recommendations && (requestedRowValue === null || requestedRowValue === FOR_YOU)
  const row = discoveryRows.includes(requestedRow)
    ? requestedRow
    : "trending"
  const filters = readDiscoveryFilters(
    params,
    row,
    advancedDiscovery,
    decadeDiscovery,
    studioNetworkDiscovery,
    recommendations,
  )
  const availability = availabilityFilter(params.get("library"))
  const resultSetKey = discoveryResultSetKey(row, filters, availability)

  useEffect(() => {
    if (companion.isPending) return
    const unsupportedRow =
      requestedRowValue !== null &&
      !(recommendations && (requestedRowValue === FOR_YOU || requestedRowValue === ASK)) &&
      !discoveryRows.some((entry) => entry === requestedRowValue)
    const hasAdvancedFilters = DISCOVERY_FILTER_KEYS.some((key) => params.has(key))
    const clearAdvancedFilters = !advancedDiscovery && hasAdvancedFilters
    const clearUnsupportedDecade = !decadeDiscovery && params.has("decade")
    const clearUnsupportedTheme = !recommendations && params.has("keyword")
    const clearUnsupportedCompany =
      !studioNetworkDiscovery && (params.has("studio") || params.has("network"))
    if (
      !unsupportedRow &&
      !clearAdvancedFilters &&
      !clearUnsupportedDecade &&
      !clearUnsupportedCompany &&
      !clearUnsupportedTheme
    ) {
      return
    }

    setParams(
      (previous) => {
        const next = new URLSearchParams(previous)
        if (unsupportedRow) next.delete("row")
        if (unsupportedRow || clearAdvancedFilters) {
          for (const key of DISCOVERY_FILTER_KEYS) next.delete(key)
        } else {
          if (clearUnsupportedDecade) next.delete("decade")
          if (clearUnsupportedCompany) {
            for (const key of ["studio", "studioName", "network", "networkName"]) next.delete(key)
          }
          if (clearUnsupportedTheme) {
            for (const key of ["keyword", "keywordName"]) next.delete(key)
          }
        }
        return next
      },
      { replace: true },
    )
  }, [
    advancedDiscovery,
    decadeDiscovery,
    studioNetworkDiscovery,
    companion.isPending,
    discoveryRows,
    params,
    recommendations,
    requestedRowValue,
    setParams,
  ])

  const updateFilters = useCallback(
    (next: SeerrDiscoverFilters) => {
      setParams((previous) => writeDiscoveryFilters(previous, row, next), { replace: true })
    },
    [row, setParams],
  )

  const updateAvailability = useCallback(
    (nextAvailability: AvailabilityFilter) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous)
          if (nextAvailability === "all") next.delete("library")
          else next.set("library", nextAvailability)
          return next
        },
        { replace: true },
      )
    },
    [setParams],
  )

  const catalogueMediaType: SeerrMediaType | null =
    row === "movies" ? "movie" : row === "tv" ? "tv" : null

  return (
    <div className="flex min-h-full min-w-0 flex-col">
      <PageHeader
        eyebrow={t("settings.companion.service.seerr.name")}
        title={t("sidebar.nav.discover")}
      />
      <div className="flex min-w-0 flex-col gap-7 px-6 pb-10 sm:px-10 lg:px-14">
        {!askTab ? (
          <form
            className="flex max-w-3xl items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              flushSearch()
            }}
          >
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={t("discover.searchPlaceholder")}
                aria-label={t("discover.searchAria")}
                minLength={2}
                maxLength={MAX_QUESTION_CHARS}
                className="h-12 rounded-xl border-edge bg-field pr-12 pl-12 text-base shadow-lg shadow-scrim/10 placeholder:text-muted-foreground/75"
              />
              {draft ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("discover.clearSearchAria")}
                  onClick={() => {
                    setDraft("")
                    flushSearch("")
                  }}
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground"
                >
                  <X />
                </Button>
              ) : null}
            </div>
          </form>
        ) : null}

        {term && !askTab ? (
          <SearchResults
            term={term}
            availability={availability}
            onAvailabilityChange={updateAvailability}
            onAskInstead={
              askAvailable
                ? () => {
                    setDiscoveryDraft({ prompt: term, seedTitle: null, scope: "all" })
                    setDraft("")
                    setParams(
                      (previous) => {
                        const next = new URLSearchParams(previous)
                        next.delete("q")
                        next.set("row", ASK)
                        return next
                      },
                      { replace: true },
                    )
                  }
                : undefined
            }
          />
        ) : (
          <Tabs
            value={askTab ? ASK : forYou ? FOR_YOU : row}
            onValueChange={(value) => {
              const next = discoverRow(value)
              setParams(
                (previous) => {
                  const nextParams = new URLSearchParams(previous)
                  nextParams.delete("view")
                  if (value === ASK) {
                    nextParams.delete("q")
                    nextParams.set("row", ASK)
                    return nextParams
                  }
                  if (value === FOR_YOU || (next === "trending" && !recommendations)) nextParams.delete("row")
                  else nextParams.set("row", next)
                  return writeDiscoveryFilters(
                    nextParams,
                    next,
                    defaultDiscoveryFilters(next, advancedDiscovery),
                  )
                },
                { replace: true },
              )
            }}
            className="gap-6"
          >
            <div className="media-strip max-w-full overflow-x-auto pb-1">
              <TabsList className="h-11 rounded-xl border border-hairline bg-field p-1">
                {recommendations ? (
                  <>
                    <TabsTrigger
                      value={FOR_YOU}
                      className="h-full rounded-media px-5 data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
                    >
                      {t("discover.forYou.label")}
                    </TabsTrigger>
                    <TabsTrigger
                      value={ASK}
                      className="h-full gap-1.5 rounded-media px-5 data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
                    >
                      <Sparkles className="size-3.5" />
                      {t("discover.ask.tab")}
                    </TabsTrigger>
                  </>
                ) : null}
                {discoveryRows.map((entry) => (
                  <TabsTrigger
                    key={entry}
                    value={entry}
                    className="h-full rounded-media px-5 data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
                  >
                    {t(ROW_LABELS[entry])}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>

            {askTab ? (
              <TabsContent value={ASK}>
                <AskTab />
              </TabsContent>
            ) : forYou ? (
              <TabsContent value={FOR_YOU}>
                <ForYou />
              </TabsContent>
            ) : (
            <TabsContent value={row} className="flex flex-col gap-6">
              {advancedDiscovery && catalogueMediaType ? (
                <GenreBrowser
                  mediaType={catalogueMediaType}
                  selected={filters.genre}
                  onSelect={(genre) => updateFilters({ ...filters, genre })}
                />
              ) : null}
              <DiscoveryControls
                row={row}
                filters={filters}
                onFiltersChange={updateFilters}
                availability={availability}
                onAvailabilityChange={updateAvailability}
                advancedDiscovery={advancedDiscovery}
                decadeDiscovery={decadeDiscovery}
                studioNetworkDiscovery={studioNetworkDiscovery}
              />
              <DiscoverRow
                key={resultSetKey}
                row={row}
                filters={filters}
                availability={availability}
                resultSetKey={resultSetKey}
              />
            </TabsContent>
            )}
          </Tabs>
        )}
      </div>
    </div>
  )
}
