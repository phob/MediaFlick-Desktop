import {
  BookOpen,
  Clapperboard,
  Film,
  Folder,
  Images,
  Layers,
  ListMusic,
  Music,
  Radio,
  Tv,
  Video,
  type LucideIcon,
} from "lucide-react"
import {
  CATALOG_KINDS,
  type CatalogKind,
  type ItemDetail,
  type ItemQuery,
} from "./api/types/catalog.ts"
import type { BrowsingPage, Library, LibraryKind, LibraryQuery } from "./api/types/libraries.ts"
import type { StartupDestination } from "./api/types/settings.ts"
import { isJsonObject, jsonBoolean, type JsonValue } from "./json.ts"
import { REMEMBERED_LIBRARY_PARAMS } from "./library-filters.ts"

export type BrowseSource =
  | { scope: "titles"; query: ItemQuery }
  | { scope: "library"; libraryId: string; query: LibraryQuery }
  | { scope: "children"; itemId: string }

export type ListingSource = Exclude<BrowseSource, { scope: "children" }>

const catalogKinds: ReadonlySet<string> = new Set(CATALOG_KINDS)

export function isCatalogKind(kind: string): kind is CatalogKind {
  return catalogKinds.has(kind)
}

export function libraryPath(id: string, params?: URLSearchParams) {
  const search = params?.toString()
  return `/library/${encodeURIComponent(id)}${search ? `?${search}` : ""}`
}

export function libraryIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/library\/([^/]+)$/)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return null
  }
}

const LIBRARY_ICONS: Record<LibraryKind, LucideIcon> = {
  movies: Film,
  shows: Tv,
  music: Music,
  musicVideos: Clapperboard,
  homeVideos: Video,
  photos: Images,
  books: BookOpen,
  boxSets: Layers,
  playlists: ListMusic,
  liveTv: Radio,
  trailers: Clapperboard,
  mixed: Folder,
}

export function libraryIcon(kind: LibraryKind): LucideIcon {
  return LIBRARY_ICONS[kind]
}

export function browsingKey(libraryId: string): BrowsingPage {
  return `library:${libraryId}`
}

export function firstLibraryOf(libraries: readonly Library[], kind: LibraryKind) {
  return libraries.find((library) => library.kind === kind) ?? null
}

export function startupRoute(destination: StartupDestination, last: string | undefined) {
  if (typeof destination === "object") return libraryPath(destination.library)
  switch (destination) {
    case "home": return "/"
    case "calendar": return "/calendar"
    case "last": return last ?? "/"
  }
}

export function facetRoute(facet: "genre" | "studio" | "tag", value: string, item: ItemDetail) {
  const params = new URLSearchParams({ [facet]: value })
  return item.libraryId ? libraryPath(item.libraryId, params) : `/library?${params}`
}

export interface LibraryNavigationState {
  ephemeralFilters: true
}

export const EPHEMERAL_LIBRARY_STATE: LibraryNavigationState = { ephemeralFilters: true }

export function isEphemeralLibraryState(value: JsonValue | undefined): boolean {
  return isJsonObject(value) && jsonBoolean(value.ephemeralFilters) === true
}

export function rememberedLibraryParams(remembered: string | undefined): URLSearchParams | null {
  if (!remembered) return null
  const queryIndex = remembered.indexOf("?")
  if (queryIndex === -1) return null
  const saved = new URLSearchParams(remembered.slice(queryIndex + 1))
  const params = new URLSearchParams()
  for (const key of REMEMBERED_LIBRARY_PARAMS) {
    const value = saved.get(key)
    if (value !== null) params.set(key, value)
  }
  return params.size > 0 ? params : null
}

export function rememberedLibraryPath(libraryId: string, remembered: string | undefined): string {
  const params = rememberedLibraryParams(remembered)
  return params ? libraryPath(libraryId, params) : libraryPath(libraryId)
}

export function sameRememberedRoute(left: string | undefined, right: string): boolean {
  if (!left) return false
  const leftQuery = left.indexOf("?")
  const rightQuery = right.indexOf("?")
  const leftPath = leftQuery === -1 ? left : left.slice(0, leftQuery)
  const rightPath = rightQuery === -1 ? right : right.slice(0, rightQuery)
  if (leftPath !== rightPath) return false
  return (rememberedLibraryParams(left)?.toString() ?? "") === (rememberedLibraryParams(right)?.toString() ?? "")
}
