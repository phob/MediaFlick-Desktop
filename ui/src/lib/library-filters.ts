import type {
  BrowseCapabilities,
  ItemQuery,
  LibraryFilterId,
  LibraryQuery,
  LibrarySortId,
  SeriesStatus,
  SortOrder,
  WatchFilter,
} from "./api"
import { defaultTranslator, type TranslationKey, type Translator } from "./i18n/translate.ts"
import { isTitleKind } from "./kinds.ts"

export interface LibrarySort {
  id: LibrarySortId
  labelKey: TranslationKey
  showsLabelKey?: TranslationKey
  label: string
  showsLabel?: string
  natural: SortOrder
}

const LIBRARY_SORTS: Record<LibrarySortId, LibrarySort> = {
  name: { id: "name", labelKey: "libraryFilters.sort.name", label: "Name", natural: "asc" },
  year: { id: "year", labelKey: "libraryFilters.sort.year", label: "Release date", natural: "desc" },
  added: {
    id: "added",
    labelKey: "libraryFilters.sort.added",
    showsLabelKey: "libraryFilters.sort.addedShows",
    label: "Date added",
    showsLabel: "Date show added",
    natural: "desc",
  },
  "episode-added": {
    id: "episode-added",
    labelKey: "libraryFilters.sort.episodeAdded",
    label: "Date episode added",
    natural: "desc",
  },
  rating: { id: "rating", labelKey: "libraryFilters.sort.rating", label: "Rating", natural: "desc" },
  played: { id: "played", labelKey: "libraryFilters.sort.played", label: "Date played", natural: "desc" },
  plays: { id: "plays", labelKey: "libraryFilters.sort.plays", label: "Play count", natural: "desc" },
  runtime: { id: "runtime", labelKey: "libraryFilters.sort.runtime", label: "Runtime", natural: "desc" },
  random: { id: "random", labelKey: "libraryFilters.sort.random", label: "Random", natural: "desc" },
}

export function sortsFor(capabilities: BrowseCapabilities): LibrarySort[] {
  return capabilities.sorts.map((id) => LIBRARY_SORTS[id])
}

export function librarySortLabel(
  sort: LibrarySort,
  tvShowsLibrary: boolean,
  i18n: Translator = defaultTranslator,
) {
  return i18n.t(tvShowsLibrary && sort.showsLabelKey ? sort.showsLabelKey : sort.labelKey)
}

function librarySort(id: string | null, capabilities: BrowseCapabilities) {
  const sorts = sortsFor(capabilities)
  return sorts.find((sort) => sort.id === id) ?? sorts[0] ?? LIBRARY_SORTS.name
}

export function offersFilter(capabilities: BrowseCapabilities, filter: LibraryFilterId) {
  return capabilities.filters.includes(filter)
}

export function newShuffleSeed() {
  return String(crypto.getRandomValues(new Uint32Array(1))[0])
}

export const WATCH_FILTERS: readonly { id: WatchFilter; label: string; labelKey: TranslationKey }[] = [
  { id: "unwatched", label: "Unwatched", labelKey: "libraryFilters.watch.unwatched" },
  { id: "progress", label: "In progress", labelKey: "libraryFilters.watch.progress" },
  { id: "watched", label: "Watched", labelKey: "libraryFilters.watch.watched" },
]

export const SERIES_STATUSES: readonly SeriesStatus[] = ["Continuing", "Ended"]

export function seriesStatusLabel(status: SeriesStatus, i18n: Translator = defaultTranslator) {
  return status === "Continuing"
    ? i18n.t("libraryFilters.seriesStatus.continuing")
    : i18n.t("libraryFilters.seriesStatus.ended")
}

export function decadeLabel(decade: number | string, i18n: Translator = defaultTranslator) {
  return i18n.t("libraryFilters.decade", { decade })
}

export const REMEMBERED_LIBRARY_PARAMS = [
  "sort",
  "order",
  "seed",
  "genre",
  "studio",
  "tag",
  "decade",
  "watched",
  "parental",
  "seriesStatus",
  "favorite",
  "filters",
] as const

export interface LibraryFilterState {
  sort: LibrarySortId
  order: SortOrder
  seed: string
  genre: string
  studio: string
  tag: string
  decade: string
  watched: WatchFilter | ""
  parental: string
  seriesStatus: SeriesStatus | ""
  favorite: boolean
}

export interface ReleaseDecadeOption {
  value: number
  label: string
}

function releaseDecades(currentYear = new Date().getUTCFullYear()): ReleaseDecadeOption[] {
  const currentDecade = Math.floor(currentYear / 10) * 10
  const decades: ReleaseDecadeOption[] = []
  for (let decade = currentDecade; decade >= 1900; decade -= 10) {
    decades.push({ value: decade, label: `${decade}s` })
  }
  return decades
}

export const RELEASE_DECADES = releaseDecades()

function validDecade(value: string | null) {
  return value && RELEASE_DECADES.some((option) => String(option.value) === value) ? value : ""
}

const MAX_SEED = 2 ** 32 - 1

function validSeed(value: string | null) {
  return value && /^\d{1,10}$/.test(value) && Number(value) <= MAX_SEED ? String(Number(value)) : ""
}

const LIBRARY_FILTERS: readonly LibraryFilterId[] = [
  "genre",
  "studio",
  "tag",
  "decade",
  "watched",
  "parental",
  "seriesStatus",
  "favorite",
]

export function readLibraryFilters(
  params: URLSearchParams,
  capabilities: BrowseCapabilities,
): LibraryFilterState {
  const offered = (filter: LibraryFilterId) => offersFilter(capabilities, filter)
  const sort = librarySort(params.get("sort"), capabilities)
  const order = params.get("order")
  const watched = WATCH_FILTERS.find((option) => option.id === params.get("watched"))
  const seriesStatus = SERIES_STATUSES.find((status) => status === params.get("seriesStatus"))
  const favorite = params.get("favorite") === "true" || params.get("favorite") === "1"
  return {
    sort: sort.id,
    order: order === "asc" || order === "desc" ? order : sort.natural,
    seed: sort.id === "random" ? validSeed(params.get("seed")) : "",
    genre: offered("genre") ? params.get("genre") ?? "" : "",
    studio: offered("studio") ? params.get("studio") ?? "" : "",
    tag: offered("tag") ? params.get("tag") ?? "" : "",
    decade: offered("decade") ? validDecade(params.get("decade")) : "",
    watched: offered("watched") ? watched?.id ?? "" : "",
    parental: offered("parental") ? params.get("parental")?.trim() ?? "" : "",
    seriesStatus: offered("seriesStatus") ? seriesStatus ?? "" : "",
    favorite: offered("favorite") && favorite,
  }
}

export function writeLibraryFilters(
  previous: URLSearchParams,
  patch: Partial<LibraryFilterState>,
  capabilities: BrowseCapabilities,
) {
  const next = new URLSearchParams(previous)
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (value === true) next.set(key, "true")
    else if (value === false || value === "") next.delete(key)
    else next.set(key, String(value))
  }
  if (patch.sort !== undefined && patch.order === undefined) next.delete("order")
  const sort = librarySort(next.get("sort"), capabilities)
  if (next.get("order") === sort.natural) next.delete("order")
  for (const filter of LIBRARY_FILTERS) {
    if (!offersFilter(capabilities, filter)) next.delete(filter)
  }
  if (sort.id !== "random") next.delete("seed")
  return next
}

export function libraryQuery(params: URLSearchParams, capabilities: BrowseCapabilities): LibraryQuery {
  const filters = readLibraryFilters(params, capabilities)
  return {
    favorite: filters.favorite || undefined,
    genre: filters.genre,
    studio: filters.studio,
    tag: filters.tag,
    decade: filters.decade ? Number(filters.decade) : undefined,
    sort: filters.sort,
    order: filters.order === librarySort(filters.sort, capabilities).natural
      ? undefined
      : filters.order,
    seed: filters.seed ? Number(filters.seed) : undefined,
    watched: filters.watched,
    parental: filters.parental,
    seriesStatus: filters.seriesStatus,
  }
}

export function libraryItemQuery(params: URLSearchParams, capabilities: BrowseCapabilities): ItemQuery {
  const kinds = (params.get("kind") ?? "")
    .split(",")
    .map((kind) => kind.trim())
    .filter(isTitleKind)
  return {
    search: params.get("search") ?? "",
    kind: [...new Set(kinds)],
    ...libraryQuery(params, capabilities),
  }
}

export function activeLibraryFilterCount(filters: LibraryFilterState) {
  return (
    Number(Boolean(filters.genre))
    + Number(Boolean(filters.studio))
    + Number(Boolean(filters.tag))
    + Number(Boolean(filters.decade))
    + Number(Boolean(filters.watched))
    + Number(Boolean(filters.parental))
    + Number(Boolean(filters.seriesStatus))
    + Number(filters.favorite)
  )
}

export const CLEARED_LIBRARY_FILTERS: Pick<
  LibraryFilterState,
  "genre" | "studio" | "tag" | "decade" | "watched" | "parental" | "seriesStatus" | "favorite"
> = {
  genre: "",
  studio: "",
  tag: "",
  decade: "",
  watched: "",
  parental: "",
  seriesStatus: "",
  favorite: false,
}
