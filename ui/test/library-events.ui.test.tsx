import { QueryClientProvider, type QueryKey } from "@tanstack/react-query"
import { act, render, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, test, vi } from "vitest"
import type * as Wire from "../src/lib/api/wire.gen"
import { useChildren } from "../src/lib/item-queries"
import { useLibraryMetadataBridge } from "../src/lib/library-events"
import {
  createQueryClient,
  invalidateMediaSurfaces,
  queryKeys,
  removeAccountQueryData,
} from "../src/lib/query-client"

const queryClient = createQueryClient()

function MetadataBridge() {
  useLibraryMetadataBridge()
  return null
}

function Bridge() {
  return (
    <QueryClientProvider client={queryClient}>
      <MetadataBridge />
    </QueryClientProvider>
  )
}

describe("native library change bridge", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    queryClient.clear()
  })

  function seed(...queryKeys: QueryKey[]) {
    for (const queryKey of queryKeys) queryClient.setQueryData(queryKey, {})
  }

  function invalidated(queryKey: QueryKey) {
    return queryClient.getQueryState(queryKey)?.isInvalidated ?? false
  }

  function shellEvent(detail: Wire.ShellEvent) {
    window.dispatchEvent(new CustomEvent("mediaflick-desktop-shell", { detail }))
  }

  test("a committed batch refreshes watch state and changed items but keeps the billboard", () => {
    seed(queryKeys.homeResume, queryKeys.item("series"), queryKeys.item("other"), queryKeys.billboard)
    render(<Bridge />)

    shellEvent({ type: "library-changed", payload: { itemIds: ["episode"], contextIds: ["season", "series"] } })

    expect(invalidated(queryKeys.homeResume)).toBe(true)
    expect(invalidated(queryKeys.item("series"))).toBe(true)
    expect(invalidated(queryKeys.item("other"))).toBe(false)
    expect(invalidated(queryKeys.billboard)).toBe(false)
  })

  test("a sync's catalog pages leave the Sonarr series statuses alone, the finished sync refreshes them", () => {
    seed(queryKeys.livingSeriesStatuses, queryKeys.livingArrivals)
    render(<Bridge />)

    shellEvent({ type: "catalog-changed", payload: { itemIds: ["first"], contextIds: [], libraryIds: ["shows"] } })
    expect(invalidated(queryKeys.livingArrivals)).toBe(true)
    expect(invalidated(queryKeys.livingSeriesStatuses)).toBe(false)

    shellEvent({ type: "library-changed", payload: { itemIds: ["first"], contextIds: [] } })
    expect(invalidated(queryKeys.livingSeriesStatuses)).toBe(true)
  })

  test("catalog bursts never refresh live Next Up and flush their final aggregate state", () => {
    vi.useFakeTimers()
    seed(queryKeys.home, queryKeys.homeResume, queryKeys.item("second"))
    render(<Bridge />)

    shellEvent({ type: "catalog-changed", payload: { itemIds: ["first"], contextIds: ["series"], libraryIds: ["movies"] } })
    expect(invalidated(queryKeys.home)).toBe(true)
    expect(invalidated(queryKeys.homeResume)).toBe(false)

    seed(queryKeys.home)
    shellEvent({ type: "catalog-changed", payload: { itemIds: ["second"], contextIds: ["series"], libraryIds: ["movies"] } })
    expect(invalidated(queryKeys.item("second"))).toBe(true)
    expect(invalidated(queryKeys.home)).toBe(false)

    act(() => vi.advanceTimersByTime(1_000))
    expect(invalidated(queryKeys.home)).toBe(true)
    expect(invalidated(queryKeys.homeResume)).toBe(false)
  })

  test("user-state changes leave rich and technical item queries cached", () => {
    const untouched = [
      queryKeys.itemAbout("episode"),
      queryKeys.itemSynopsis("episode"),
      queryKeys.media("episode"),
      queryKeys.trailer("episode"),
      queryKeys.billboard,
    ]
    const refreshed = [queryKeys.item("episode"), queryKeys.children("series"), queryKeys.nextUp("series")]
    seed(...refreshed, ...untouched)

    invalidateMediaSurfaces(queryClient, "episode", "series")

    for (const queryKey of refreshed) expect(invalidated(queryKey)).toBe(true)
    for (const queryKey of untouched) expect(invalidated(queryKey)).toBe(false)
  })

  test("library-changed invalidates full item prefix for itemIds while keeping contextIds exact", () => {
    const directMovie = [
      queryKeys.item("movie-1"),
      queryKeys.itemAbout("movie-1"),
      queryKeys.itemSynopsis("movie-1"),
      queryKeys.media("movie-1"),
      queryKeys.trailer("movie-1"),
      queryKeys.children("movie-1"),
      queryKeys.nextUp("movie-1"),
    ]
    const contextRefreshed = [
      queryKeys.item("series-1"),
      queryKeys.children("series-1"),
      queryKeys.nextUp("series-1"),
    ]
    const contextUntouched = [
      queryKeys.itemAbout("series-1"),
      queryKeys.itemSynopsis("series-1"),
      queryKeys.media("series-1"),
      queryKeys.trailer("series-1"),
      queryKeys.billboard,
    ]
    seed(...directMovie, ...contextRefreshed, ...contextUntouched)
    render(<Bridge />)

    shellEvent({ type: "library-changed", payload: { itemIds: ["movie-1"], contextIds: ["series-1"] } })

    for (const queryKey of directMovie) expect(invalidated(queryKey)).toBe(true)
    for (const queryKey of contextRefreshed) expect(invalidated(queryKey)).toBe(true)
    for (const queryKey of contextUntouched) expect(invalidated(queryKey)).toBe(false)
  })

  test("library-changed preserves rich and technical item queries per ADR 0015", () => {
    const untouched = [
      queryKeys.itemAbout("series"),
      queryKeys.itemSynopsis("series"),
      queryKeys.media("series"),
      queryKeys.trailer("series"),
      queryKeys.billboard,
    ]
    const refreshed = [queryKeys.item("series"), queryKeys.children("series"), queryKeys.nextUp("series")]
    seed(...refreshed, ...untouched)
    render(<Bridge />)

    shellEvent({ type: "library-changed", payload: { itemIds: ["episode"], contextIds: ["series"] } })

    for (const queryKey of refreshed) expect(invalidated(queryKey)).toBe(true)
    for (const queryKey of untouched) expect(invalidated(queryKey)).toBe(false)
  })

  test("genuine library-changed after children fetch resolves is not dropped", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: [], totalRecordCount: 0 }), { status: 200 })))
    function SeriesView() {
      useChildren("series-rapid-after")
      return null
    }
    seed(queryKeys.item("series-rapid-after"), queryKeys.nextUp("series-rapid-after"))
    render(
      <QueryClientProvider client={queryClient}>
        <MetadataBridge />
        <SeriesView />
      </QueryClientProvider>,
    )

    await waitFor(() => expect(queryClient.getQueryData(queryKeys.children("series-rapid-after"))).toBeDefined())

    shellEvent({
      type: "library-changed",
      payload: { itemIds: ["season-new"], contextIds: ["series-rapid-after"] },
    })

    expect(invalidated(queryKeys.item("series-rapid-after"))).toBe(true)
    expect(invalidated(queryKeys.children("series-rapid-after"))).toBe(true)
    expect(invalidated(queryKeys.nextUp("series-rapid-after"))).toBe(true)
  })

  test("genuine library-changed while children fetch is in flight is not dropped", async () => {
    let resolveFetch!: (response: Response) => void
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { resolveFetch = resolve })))
    function SeriesView() {
      useChildren("series-inflight")
      return null
    }
    seed(queryKeys.item("series-inflight"), queryKeys.item("other-movie"), queryKeys.status)
    render(
      <QueryClientProvider client={queryClient}>
        <MetadataBridge />
        <SeriesView />
      </QueryClientProvider>,
    )

    await waitFor(() => expect(resolveFetch).toBeTypeOf("function"))

    shellEvent({
      type: "library-changed",
      payload: { itemIds: ["ep-1", "other-movie"], contextIds: ["series-inflight"] },
    })

    expect(invalidated(queryKeys.item("series-inflight"))).toBe(true)
    expect(invalidated(queryKeys.item("other-movie"))).toBe(true)
    expect(invalidated(queryKeys.status)).toBe(true)

    await act(async () => {
      resolveFetch(new Response(JSON.stringify({ items: [], totalRecordCount: 0 }), { status: 200 }))
      await Promise.resolve()
    })
  })

  test("genuine library-changed after navigation and account switch is not dropped", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: [], totalRecordCount: 0 }), { status: 200 })))
    function SeriesView({ show }: { show: boolean }) {
      useChildren("series-switch", show)
      return null
    }
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <MetadataBridge />
        <SeriesView show />
      </QueryClientProvider>,
    )

    await waitFor(() => expect(queryClient.getQueryData(queryKeys.children("series-switch"))).toBeDefined())

    rerender(
      <QueryClientProvider client={queryClient}>
        <MetadataBridge />
        <SeriesView show={false} />
      </QueryClientProvider>,
    )
    removeAccountQueryData(queryClient)
    seed(queryKeys.item("series-switch"), queryKeys.children("series-switch"))

    shellEvent({
      type: "library-changed",
      payload: { itemIds: ["ep-account-b"], contextIds: ["series-switch"] },
    })

    expect(invalidated(queryKeys.item("series-switch"))).toBe(true)
    expect(invalidated(queryKeys.children("series-switch"))).toBe(true)
  })

  test("completed mpv install invalidates settings globally even when PlayerSettings is unmounted", () => {
    seed(queryKeys.settings)
    render(<Bridge />)

    shellEvent({
      type: "mpv-install-progress",
      payload: { requestId: "req-1", state: "downloading", downloaded: 10, total: 100 },
    })
    expect(invalidated(queryKeys.settings)).toBe(false)

    shellEvent({
      type: "mpv-install-progress",
      payload: { requestId: "req-1", state: "completed", path: "C:\\MediaFlick\\mpv\\mpv.exe" },
    })
    expect(invalidated(queryKeys.settings)).toBe(true)
  })
})
