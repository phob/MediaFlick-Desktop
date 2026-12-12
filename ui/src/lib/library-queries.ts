import {
  queryOptions,
  useQueries,
  useQuery,
} from "@tanstack/react-query"
import {
  PAGE_SIZE,
  api,
  type ItemQuery,
  type PersonResolveQuery,
} from "./api"
import type { TitleKind } from "./kinds"
import type { BrowseSource, ListingSource } from "./libraries"
import { optionalIdQuery, queryKeys } from "./query-client"
import { useStatus } from "./session-queries"

export function useOfficialRatings(kinds: readonly TitleKind[], enabled = true) {
  return useQuery({
    queryKey: queryKeys.officialRatings(kinds),
    queryFn: () => api.officialRatings(kinds),
    staleTime: 30 * 60_000,
    enabled,
  })
}

export function useBrowseLetters(source: ListingSource, enabled = true) {
  return useQuery({
    queryKey: queryKeys.browseLetters(source),
    queryFn: ({ signal }) =>
      source.scope === "library"
        ? api.libraryLetters(source.libraryId, source.query, signal)
        : api.itemLetters(source.query, signal),
    enabled,
  })
}

const librariesQuery = queryOptions({ queryKey: queryKeys.libraries, queryFn: api.libraries })

export function useLibraries() {
  const { data: status } = useStatus()
  return useQuery({ ...librariesQuery, enabled: Boolean(status?.authenticated) })
}

export function useCachedLibraries() {
  return useQuery({ ...librariesQuery, enabled: false }).data?.libraries
}

export function useLibraryOptions(id: string | null, enabled = true) {
  return useQuery({
    ...optionalIdQuery(
      id,
      queryKeys.libraryOptions(id ?? ""),
      (libraryId) => api.libraryOptions(libraryId),
      enabled,
    ),
    staleTime: 30 * 60_000,
  })
}

export function useItems(query: ItemQuery, enabled = true) {
  return useQuery({
    queryKey: queryKeys.items(query),
    queryFn: ({ signal }) => api.items(query, signal),
    enabled,
  })
}

export function usePersonResolution(query: PersonResolveQuery, enabled = true) {
  return useQuery({
    queryKey: queryKeys.personResolution(
      query.jellyfinId ?? "",
      query.tmdbId ?? null,
      query.name ?? "",
    ),
    queryFn: ({ signal }) => api.resolvePerson(query, signal),
    enabled,
    retry: false,
  })
}

export function browsePageQueryOptions(source: BrowseSource, page: number) {
  const offset = page * PAGE_SIZE
  return queryOptions({
    queryKey: queryKeys.browsePage(source, offset, PAGE_SIZE),
    queryFn: ({ signal }) => {
      switch (source.scope) {
        case "children":
          return api.children(source.itemId, { offset, limit: PAGE_SIZE }, signal)
        case "library":
          return api.libraryItems(source.libraryId, source.query, offset, PAGE_SIZE, signal)
        case "titles":
          return api.items({ ...source.query, limit: PAGE_SIZE, offset }, signal)
      }
    },
  })
}

export function useBrowsePages(source: BrowseSource, pages: number[]) {
  return useQueries({
    queries: pages.map((page) => browsePageQueryOptions(source, page)),
  })
}
