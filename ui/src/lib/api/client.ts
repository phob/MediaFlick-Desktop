import { isJsonObject, jsonBoolean, jsonString, type JsonValue } from "../json.ts"
import type * as Wire from "./wire.gen.ts"
import type { BookPositionWrite, ReaderAppearance } from "./types/books.ts"
import type { ReleaseCalendar } from "./types/calendar.ts"
import type { ItemQuery, PersonResolveQuery } from "./types/catalog.ts"
import type { TitleKind } from "../kinds.ts"
import type { CollectionProfileDraft, CollectionSettingsPatch, PublicCollectionList } from "./types/collections.ts"
import type { HomeSettingsWrite } from "./types/home.ts"
import type { BrowsingPage, LibraryQuery } from "./types/libraries.ts"
import type { ExternalProvider, PlaybackTrackPreferenceWrite } from "./types/media.ts"
import type { PlayerCommand, PlayQueueBody } from "./types/playback.ts"
import type {
  SeerrDiscoverFilters,
  SeerrDiscoverRow,
  SeerrGenre,
  SeerrMediaDetail,
  SeerrMediaType,
  SeerrPage,
  SeerrPersonCreditsPage,
  SeerrRequest,
  SeerrRequestOptions,
  SeerrResult,
  SeerrStatusInfo,
} from "./types/seerr.ts"
import type {
  AppearanceSettingsWrite,
  ApplicationSettingsWrite,
  PlaybackSettingsWrite,
  PlayerSettingsWrite,
  StreamingQualityId,
  ViewingSettingsWrite,
} from "./types/settings.ts"
import { link, target, type CallArgs, type RouteOf } from "./routes.ts"

export const PAGE_SIZE = 60

export class ApiError extends Error {
  readonly status: number
  readonly expired: boolean
  readonly accountChanged: boolean
  readonly startupFailed: boolean
  constructor(message: string, status: number, flags: ApiErrorFlags = {}) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.expired = flags.expired ?? false
    this.accountChanged = flags.accountChanged ?? false
    this.startupFailed = flags.startupFailed ?? false
  }
}

type Routes = Wire.Routes

interface RelayAnswerTypes {
  "GET /api/calendar": ReleaseCalendar
  "POST /api/collections/mdblist/search": { lists: PublicCollectionList[] }
  "POST /api/collections/mdblist/validate": PublicCollectionList
  "GET /api/seerr/status": SeerrStatusInfo
  "GET /api/seerr/search": SeerrPage<SeerrResult>
  "GET /api/seerr/person/{tmdbId}/credits": SeerrPersonCreditsPage
  "GET /api/seerr/discover/{kind}": SeerrPage<SeerrResult>
  "GET /api/seerr/genres/{mediaType}": SeerrGenre[]
  "GET /api/seerr/media/{mediaType}/{tmdbId}": SeerrMediaDetail
  "GET /api/seerr/request-options/{mediaType}": SeerrRequestOptions
  "POST /api/seerr/request": SeerrRequest
  "GET /api/seerr/requests": SeerrPage<SeerrRequest>
}
type RelayAnswers = { [K in RouteOf<"relay">]: RelayAnswerTypes[K] }

type Answers = { [K in RouteOf<"json">]: Extract<Routes[K], { kind: "json" }>["response"] } & RelayAnswers
type JsonRoute = keyof Answers

type ApiErrorEnvelope = Partial<Wire.ErrorBody>
type ApiErrorFlags = Omit<ApiErrorEnvelope, "error">

function readApiErrorEnvelope(value: JsonValue): ApiErrorEnvelope | null {
  if (!isJsonObject(value)) return null
  const error = jsonString(value.error)
  const expired = jsonBoolean(value.expired)
  const accountChanged = jsonBoolean(value.accountChanged)
  const startupFailed = jsonBoolean(value.startupFailed)
  return {
    error: error ?? undefined,
    expired: expired ?? undefined,
    accountChanged: accountChanged ?? undefined,
    startupFailed: startupFailed ?? undefined,
  }
}

async function readJson(response: Response): Promise<JsonValue> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

export async function responseError(response: Response): Promise<ApiError> {
  const { error, ...flags } = readApiErrorEnvelope(await readJson(response)) ?? {}
  return new ApiError(error ?? `request failed (${response.status})`, response.status, flags)
}

async function request<K extends JsonRoute>(route: K, ...[call]: CallArgs<K>): Promise<Answers[K]> {
  const { method, url } = target(route, call ?? {})
  const init: RequestInit = { method, signal: call?.signal }
  const body = call?.body
  if (body instanceof ArrayBuffer) {
    init.body = body
  } else if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" }
    init.body = JSON.stringify(body)
  }
  const response = await fetch(url, init)
  if (!response.ok) throw await responseError(response)
  const payload = await readJson(response)
  return payload as Answers[K]
}

export const api = {
  viewing: () => request("GET /api/settings/viewing"),
  saveViewing: (value: ViewingSettingsWrite) => request("PATCH /api/settings/viewing", { body: value }),
  browsing: () => request("GET /api/settings/browsing"),
  saveBrowsing: (page: BrowsingPage, route: string, account?: string) =>
    request("PATCH /api/settings/browsing", { body: { page, route }, query: { account } }),
  status: () => request("GET /api/status"),
  i18n: {
    override: () => request("GET /api/i18n/override"),
  },
  recovery: {
    status: () => request("GET /api/recovery"),
    recreateLibrary: () => request("POST /api/recovery/library/recreate"),
    openDataFolder: () => request("POST /api/recovery/data-folder/open"),
  },
  startup: (home: boolean) => request("GET /api/startup", { query: { home: home ? 1 : undefined } }),
  companion: {
    info: () => request("GET /api/companion/info"),
    probe: () => request("POST /api/companion/probe"),
    update: () => request("GET /api/companion/update"),
  },
  settings: () => request("GET /api/settings"),
  whatsNew: () => request("GET /api/settings/whats-new"),
  markWhatsNewSeen: (version: string) => request("POST /api/settings/whats-new/seen", { body: { version } }),
  update: {
    status: (signal?: AbortSignal) => request("GET /api/update", { signal }),
    install: () => request("POST /api/update/install"),
    retry: () => request("POST /api/update/retry"),
  },
  homeSettings: (account?: string) => request("GET /api/settings/home", { query: { account } }),
  saveHomeSettings: (body: HomeSettingsWrite, account?: string) =>
    request("PATCH /api/settings/home", { body, query: { account } }),
  settingsPatch: {
    player: (body: PlayerSettingsWrite) => request("PATCH /api/settings/client/player", { body }),
    playback: (body: PlaybackSettingsWrite) => request("PATCH /api/settings/client/playback", { body }),
    application: (body: ApplicationSettingsWrite) => request("PATCH /api/settings/client/application", { body }),
    appearance: (body: AppearanceSettingsWrite) => request("PATCH /api/settings/appearance", { body }),
  },
  shell: {
    windowReady: () => request("POST /api/shell/window/ready"),
    filePicker: (requestId: string) => request("POST /api/shell/file-picker", { body: { requestId } }),
    installMpv: (requestId: string) => request("POST /api/shell/mpv/install", { body: { requestId } }),
    mpvHelp: () => request("POST /api/shell/mpv/help"),
  },
  ratings: {
    status: () => request("GET /api/integrations/ratings"),
    batch: (ids: string[], signal?: AbortSignal) => request("POST /api/ratings/batch", { body: { ids }, signal }),
  },
  technical: {
    batch: (ids: string[], signal?: AbortSignal) => request("POST /api/technical/batch", { body: { ids }, signal }),
  },
  ai: {
    settings: () => request("GET /api/integrations/ai"),
    models: (body: Wire.AiModelsBody) => request("POST /api/integrations/ai/models", { body }),
    save: (body: Wire.SaveAiProviderBody) => request("PUT /api/integrations/ai", { body }),
    remove: (provider: Wire.ProviderKind) =>
      request("DELETE /api/integrations/ai/{provider}", { params: { provider } }),
  },
  discovery: {
    forYou: (signal?: AbortSignal) => request("GET /api/discovery/for-you", { signal }),
    related: (mediaType: SeerrMediaType, tmdbId: number, signal?: AbortSignal) =>
      request("GET /api/discovery/related/{mediaType}/{tmdbId}", { params: { mediaType, tmdbId }, signal }),
    tastePreview: (signal?: AbortSignal) => request("GET /api/discovery/taste-preview", { signal }),
    list: (signal?: AbortSignal) => request("GET /api/discovery/discoveries", { signal }),
    start: (body: Wire.StartDiscoveryBody) => request("POST /api/discovery/discoveries", { body }),
    get: (id: string, signal?: AbortSignal) =>
      request("GET /api/discovery/discoveries/{id}", { params: { id }, signal }),
    update: (id: string, body: Wire.UpdateDiscoveryBody) =>
      request("PATCH /api/discovery/discoveries/{id}", { params: { id }, body }),
    remove: (id: string) =>
      request("DELETE /api/discovery/discoveries/{id}", { params: { id } }),
    refine: (id: string, body: Wire.RefineDiscoveryBody) =>
      request("POST /api/discovery/discoveries/{id}/refine", { params: { id }, body }),
    deepen: (id: string) =>
      request("POST /api/discovery/discoveries/{id}/deepen", { params: { id } }),
    undo: (id: string) =>
      request("POST /api/discovery/discoveries/{id}/undo", { params: { id } }),
    stop: (id: string) =>
      request("POST /api/discovery/discoveries/{id}/stop", { params: { id } }),
    dismiss: (mediaType: SeerrMediaType, tmdbId: number, dismissed: boolean) =>
      request("PUT /api/discovery/dismissed", { body: { mediaType, tmdbId, dismissed } }),
  },

  letterboxd: {
    profiles: () => request("GET /api/integrations/letterboxd"),
    add: (profile: string) => request("POST /api/integrations/letterboxd", { body: { profile } }),
    setEnabled: (id: string, enabled: boolean) =>
      request("PATCH /api/integrations/letterboxd/{id}", { params: { id }, body: { enabled } }),
    refresh: (id: string) => request("POST /api/integrations/letterboxd/{id}/refresh", { params: { id } }),
    remove: (id: string) => request("DELETE /api/integrations/letterboxd/{id}", { params: { id } }),
    open: (id: string) => request("POST /api/integrations/letterboxd/{id}/open", { params: { id } }),
  },

  connect: (server: string, signal?: AbortSignal) => request("POST /api/auth/connect", { body: { server }, signal }),
  login: (server: string, username: string, password: string) =>
    request("POST /api/auth/login", { body: { server, username, password } }),
  quickConnectStart: (server: string) => request("POST /api/auth/quickconnect/start", { body: { server } }),
  quickConnectPoll: (server: string, secret: string, signal?: AbortSignal) =>
    request("POST /api/auth/quickconnect/poll", { body: { server, secret }, signal }),
  logout: () => request("POST /api/auth/logout"),

  home: () => request("GET /api/home"),
  homeResume: () => request("GET /api/home/resume"),
  billboard: () => request("GET /api/billboard"),
  genres: () => request("GET /api/genres"),
  studios: () => request("GET /api/studios"),
  tags: () => request("GET /api/tags"),
  officialRatings: (kinds: readonly TitleKind[]) =>
    request("GET /api/official-ratings", { query: { kind: kinds.join(",") } }),
  resolvePerson: (query: PersonResolveQuery, signal?: AbortSignal) =>
    request("GET /api/person/resolve", { query: { ...query }, signal }),
  items: (query: ItemQuery, signal?: AbortSignal) =>
    request("GET /api/items", { query: { ...query, kind: query.kind?.join(",") }, signal }),
  itemLetters: (query: ItemQuery, signal?: AbortSignal) =>
    request("GET /api/items/letters", { query: { ...query, kind: query.kind?.join(",") }, signal }),
  libraries: () => request("GET /api/libraries"),
  libraryItems: (id: string, query: LibraryQuery, offset: number, limit: number, signal?: AbortSignal) =>
    request("GET /api/libraries/{id}/items", { params: { id }, query: { ...query, offset, limit }, signal }),
  libraryLetters: (id: string, query: LibraryQuery, signal?: AbortSignal) =>
    request("GET /api/libraries/{id}/letters", { params: { id }, query: { ...query }, signal }),
  libraryOptions: (id: string) => request("GET /api/libraries/{id}/options", { params: { id } }),
  libraryLatest: (id: string, limit?: number) =>
    request("GET /api/libraries/{id}/latest", { params: { id }, query: { limit } }),
  item: (id: string) => request("GET /api/item/{id}", { params: { id } }),
  book: (id: string, from: "resume" | "start", signal?: AbortSignal) =>
    request("GET /api/item/{id}/book", { params: { id }, query: { from: from === "start" ? "start" : undefined }, signal }),
  saveBookPosition: (id: string, position: BookPositionWrite) =>
    request("PUT /api/item/{id}/book/position", { params: { id }, body: position }),
  saveReaderAppearance: (appearance: ReaderAppearance) => request("PUT /api/reader/appearance", { body: appearance }),
  itemSynopsis: (id: string) => request("GET /api/item/{id}/synopsis", { params: { id } }),
  itemAbout: (id: string) => request("GET /api/item/{id}/about", { params: { id } }),
  itemLetterboxd: (id: string) => request("GET /api/item/{id}/letterboxd", { params: { id } }),
  movieLetterboxd: (tmdbId: number) => request("GET /api/letterboxd/movie/{tmdbId}", { params: { tmdbId } }),
  children: (id: string, page?: { offset: number; limit: number }, signal?: AbortSignal) =>
    request("GET /api/item/{id}/children", { params: { id }, query: { ...page }, signal }),
  media: (id: string) => request("GET /api/item/{id}/media", { params: { id } }),
  setPlaybackPreference: (id: string, body: PlaybackTrackPreferenceWrite) =>
    request("PATCH /api/item/{id}/playback-preference", { params: { id }, body }),
  trailer: (id: string) => request("GET /api/item/{id}/trailer", { params: { id } }),
  watchTrailer: (id: string) => request("POST /api/item/{id}/trailer", { params: { id } }),
  trailerStreamUrl: (id: string) => link("GET /api/trailer/{id}/stream", { params: { id } }),
  nextUp: (id: string) => request("GET /api/item/{id}/nextup", { params: { id } }),
  similar: (id: string) => request("GET /api/item/{id}/similar", { params: { id } }),
  openExternal: (id: string, provider: ExternalProvider) =>
    request("POST /api/item/{id}/external", { params: { id }, body: { provider } }),
  setPlayed: (id: string, played: boolean) => request("POST /api/item/{id}/played", { params: { id }, body: { played } }),
  setFavorite: (id: string, favorite: boolean) =>
    request("POST /api/item/{id}/favorite", { params: { id }, body: { favorite } }),

  play: (itemId: string, resume: boolean, quality?: StreamingQualityId) => {
    window.dispatchEvent(new Event("mediaflick-manual-play"))
    return request("POST /api/play", { body: { itemId, resume, quality } })
  },
  changePlaybackQuality: (itemId: string, startTicks: number, quality: StreamingQualityId) =>
    request("POST /api/play", { body: { itemId, startTicks, quality } }),
  playQueue: (body: PlayQueueBody) => {
    window.dispatchEvent(new Event("mediaflick-manual-play"))
    return request("POST /api/play/queue", { body })
  },
  playNext: (itemId: string) => request("POST /api/play/next", { body: { itemId } }),
  playPrevious: (itemId: string) => request("POST /api/play/previous", { body: { itemId } }),
  playbackNeighbors: (itemId: string) => request("POST /api/play/neighbors", { body: { itemId } }),

  playerState: (signal?: AbortSignal) => request("GET /api/player/state", { signal }),
  playerCommand: (command: PlayerCommand) => request("POST /api/player/command", { body: command }),

  living: {
    arrivals: (signal?: AbortSignal) => request("GET /api/living/arrivals", { signal }),
    landed: (ids: readonly string[], signal?: AbortSignal) =>
      request("GET /api/living/landed", { query: { ids: ids.join(",") }, signal }),
    series: (tvdbId: number | null, tmdbId: number | null, signal?: AbortSignal) =>
      request("GET /api/living/series", { query: { tvdbId, tmdbId }, signal }),
    seriesStatuses: (signal?: AbortSignal) => request("GET /api/living/series-statuses", { signal }),
    movie: (tmdbId: number, signal?: AbortSignal) => request("GET /api/living/movie", { query: { tmdbId }, signal }),
  },

  sync: () => request("POST /api/sync"),
  calendar: (start: string, end: string, signal?: AbortSignal) =>
    request("GET /api/calendar", { query: { start, end }, signal }),

  seerr: {
    status: () => request("GET /api/seerr/status"),
    search: (q: string, page = 1, signal?: AbortSignal) => request("GET /api/seerr/search", { query: { q, page }, signal }),
    personCredits: (tmdbId: number, jellyfinId?: string | null, signal?: AbortSignal) =>
      request("GET /api/seerr/person/{tmdbId}/credits", { params: { tmdbId }, query: { personId: jellyfinId }, signal }),
    discover: (
      row: SeerrDiscoverRow,
      { studio, network, keyword, ...filters }: SeerrDiscoverFilters = {},
      page = 1,
      signal?: AbortSignal,
    ) =>
      request("GET /api/seerr/discover/{kind}", {
        params: { kind: row },
        query: { page, ...filters, studio: studio?.id, network: network?.id, keyword: keyword?.id },
        signal,
      }),
    companies: (q: string, signal?: AbortSignal) => request("GET /api/seerr/companies", { query: { q }, signal }),
    networks: (signal?: AbortSignal) => request("GET /api/seerr/networks", { signal }),
    genres: (mediaType: SeerrMediaType, signal?: AbortSignal) =>
      request("GET /api/seerr/genres/{mediaType}", { params: { mediaType }, signal }),
    media: (mediaType: SeerrMediaType, tmdbId: number) =>
      request("GET /api/seerr/media/{mediaType}/{tmdbId}", { params: { mediaType, tmdbId } }),
    requestOptions: (mediaType: SeerrMediaType, is4k = false) =>
      request("GET /api/seerr/request-options/{mediaType}", { params: { mediaType }, query: { is4k } }),

    requests: (filter = "all", take = 40, signal?: AbortSignal) =>
      request("GET /api/seerr/requests", { query: { filter, take }, signal }),
    request: (body: Wire.SeerrRequestBody) => request("POST /api/seerr/request", { body }),
    cancelRequest: (id: number) => request("DELETE /api/seerr/request/{id}", { params: { id } }),
  },

  collections: {
    settings: (reprobe = false, account?: string) =>
      reprobe
        ? request("POST /api/collections/settings/reprobe", { query: { account } })
        : request("GET /api/collections/settings", { query: { account } }),
    patchSettings: (body: CollectionSettingsPatch, account?: string) =>
      request("PATCH /api/collections/settings", { body, query: { account } }),
    templates: (signal?: AbortSignal) => request("GET /api/collections/templates", { signal }),
    searchPublicLists: (query: string, signal?: AbortSignal) =>
      request("POST /api/collections/mdblist/search", { body: { query }, signal }),
    validatePublicList: (selector: string, signal?: AbortSignal) =>
      request("POST /api/collections/mdblist/validate", { body: { selector }, signal }),
    preview: (body: CollectionProfileDraft, signal?: AbortSignal) =>
      request("POST /api/collections/preview", { body, signal }),
    profiles: (signal?: AbortSignal, account?: string) =>
      request("GET /api/collections/profiles", { signal, query: { account } }),
    createProfile: (body: CollectionProfileDraft, account?: string) =>
      request("POST /api/collections/profiles", { body, query: { account } }),
    updateProfile: (id: string, body: CollectionProfileDraft, account?: string) =>
      request("PATCH /api/collections/profiles/{profileId}", { params: { profileId: id }, body, query: { account } }),
    deleteProfile: (id: string, account?: string) =>
      request("DELETE /api/collections/profiles/{profileId}", { params: { profileId: id }, query: { account } }),
    reorderProfiles: (profileIds: string[], account?: string) =>
      request("PUT /api/collections/profiles/order", { body: { profileIds }, query: { account } }),
    refreshProfile: (id: string) =>
      request("POST /api/collections/profiles/{profileId}/refresh", { params: { profileId: id } }),
    mine: (signal?: AbortSignal) => request("GET /api/collections/mine", { signal }),
    mineDetail: (id: string, signal?: AbortSignal) =>
      request("GET /api/collections/mine/{profileId}", { params: { profileId: id }, signal }),
    franchises: (localDate: string, signal?: AbortSignal) =>
      request("GET /api/collections/franchises", { query: { localDate }, signal }),
    franchise: (id: number, localDate: string, signal?: AbortSignal) =>
      request("GET /api/collections/franchises/{collectionId}", { params: { collectionId: id }, query: { localDate }, signal }),
    jellyfin: (signal?: AbortSignal) => request("GET /api/collections/jellyfin", { signal }),
    jellyfinDetail: (id: string, signal?: AbortSignal) =>
      request("GET /api/collections/jellyfin/{boxsetId}", { params: { boxsetId: id }, signal }),
    uploadArtwork: (body: ArrayBuffer, signal?: AbortSignal) => request("POST /api/collections/artwork", { body, signal }),
    artworkUrl: (id: string) => link("GET /api/collections/artwork/{artworkId}", { params: { artworkId: id } }),
    providerArtworkUrl: (path: string | null | undefined, size = "w342") =>
      path ? link("GET /api/collections/provider-artwork", { query: { path, size } }) : null,
    title: (mediaType: SeerrMediaType, tmdbId: number, signal?: AbortSignal) =>
      request("GET /api/collections/title/{mediaType}/{tmdbId}", { params: { mediaType, tmdbId }, signal }),
    forMovie: (tmdbId: number) => request("GET /api/collections/movie/{tmdbId}", { params: { tmdbId } }),
    deleteLocalAccount: () => request("DELETE /api/collections/local-account", { body: { confirmed: true } }),
  },
}
