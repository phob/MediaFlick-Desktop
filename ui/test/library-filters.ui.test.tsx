import { QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useEffect, useState, type ReactNode } from "react"
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AppSidebar } from "../src/components/AppSidebar"
import { DetailHero } from "../src/components/detail/DetailHero"
import { ItemGrid, type ItemGridProps } from "../src/components/ItemGrid"
import { LibraryFilters } from "../src/components/LibraryFilters"
import { SidebarProvider } from "../src/components/ui/sidebar"
import type { LibraryFilterState } from "../src/lib/library-filters"
import { queryKeys, removeAccountQueryData } from "../src/lib/query-client"
import { api, type ViewingSettings } from "../src/lib/api"
import { DEFAULT_VIEWING } from "../src/lib/viewing"
import {
  appStatus,
  itemDetail,
  itemSummary,
  librariesResponse,
  MOVIE_BROWSE,
  MOVIES_LIBRARY_ID,
  seedSignedInLibraries,
  SHOWS_LIBRARY_ID,
} from "./support/fixtures"
import { testQueryClient } from "./test-query-client"

import Library from "../src/routes/Library"

function QueryProbeGrid({ source }: ItemGridProps) {
  return (
    <output data-library-query>
      {JSON.stringify(source.scope === "titles" || source.scope === "library" ? source.query : null)}
    </output>
  )
}

const EMPTY: LibraryFilterState = {
  sort: "name",
  order: "asc",
  seed: "",
  genre: "",
  studio: "",
  tag: "",
  decade: "",
  watched: "",
  parental: "",
  seriesStatus: "",
  favorite: false,
}

function setTouchInput(touch: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: touch && query.includes("pointer: coarse"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

function Providers({ children }: { children: ReactNode }) {
  const client = testQueryClient()
  seedSignedInLibraries(client)
  client.setQueryData(queryKeys.genres, { genres: ["Action", "Drama"] })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

function FilterHarness({ initial = EMPTY }: { initial?: LibraryFilterState }) {
  const [filters, setFilters] = useState(initial)
  return (
    <>
      <LibraryFilters
        value={filters}
        onChange={(patch) => setFilters((previous) => ({ ...previous, ...patch }))}
        total={123}
        capabilities={MOVIE_BROWSE}
        source={{ scope: "titles", query: { kind: ["Movie"] } }}
      />
      <output data-filter-state>{JSON.stringify(filters)}</output>
    </>
  )
}

function state() {
  return JSON.parse(document.querySelector("[data-filter-state]")?.textContent ?? "{}")
}

beforeEach(() => {
  setTouchInput(false)
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: () => {},
  })
})

describe("consolidated library filters", () => {
  test("touch fallback applies every filter and clears or removes them", () => {
    setTouchInput(true)
    render(<FilterHarness />, { wrapper: Providers })

    fireEvent.click(screen.getByRole("button", { name: "Filters" }))

    fireEvent.click(screen.getByRole("radio", { name: "Action" }))
    expect(state().genre).toBe("Action")
    fireEvent.click(screen.getByRole("radio", { name: "1990s" }))
    expect(state().decade).toBe("1990")
    fireEvent.click(screen.getByRole("radio", { name: "Unwatched" }))
    expect(state().watched).toBe("unwatched")
    fireEvent.click(screen.getByRole("radio", { name: "Favorites only" }))
    expect(state().favorite).toBe(true)

    fireEvent.click(screen.getByRole("button", { name: "Done" }))

    fireEvent.click(screen.getByRole("button", { name: "Remove Released: 1990s filter" }))
    expect(state().decade).toBe("")

    fireEvent.click(screen.getByRole("button", { name: "Clear all" }))
    expect(state()).toEqual(EMPTY)
  })

  test("desktop control uses keyboard-navigable Radix submenus and Escape restores focus", async () => {
    render(<FilterHarness />, { wrapper: Providers })
    const trigger = screen.getByRole("button", { name: "Filters" })

    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" })
    const genre = await screen.findByRole("menuitem", { name: /Genre/ })
    act(() => genre.focus())
    fireEvent.keyDown(genre, { key: "ArrowRight" })

    const action = await screen.findByRole("menuitemradio", { name: "Action" })
    fireEvent.click(action)
    expect(state().genre).toBe("Action")

    const countedTrigger = screen.getByRole("button", { name: "Filters, 1 active" })
    fireEvent.pointerDown(countedTrigger, { button: 0, ctrlKey: false, pointerType: "mouse" })
    expect(await screen.findByRole("menuitem", { name: /Release decade/ })).toBeTruthy()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })

    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    expect(document.activeElement).toBe(countedTrigger)
  })
})

function RouteProbe() {
  const location = useLocation()
  const navigate = useNavigate()
  return (
    <>
      <output data-location>{location.pathname + location.search}</output>
      <button type="button" onClick={() => navigate(-1)}>Back</button>
      <button type="button" onClick={() => navigate(1)}>Forward</button>
      <Link to="/library?kind=Series">Switch to Series</Link>
    </>
  )
}

function routeLocation() {
  return document.querySelector("[data-location]")?.textContent
}

function routeQuery() {
  return JSON.parse(document.querySelector("[data-library-query]")?.textContent ?? "{}")
}

describe("library filter URL state", () => {
  test("filter removal follows back and forward, and switching kind resets filters", async () => {
    render(
      <Providers>
        <MemoryRouter
          initialEntries={[
            "/library?kind=Movie&genre=Action&decade=1990&watched=unwatched&favorite=true&sort=year",
          ]}
        >
          <Routes>
            <Route path="/library" element={<Library components={{ ItemGrid: QueryProbeGrid }} />} />
          </Routes>
          <RouteProbe />
        </MemoryRouter>
      </Providers>,
    )

    fireEvent.click(screen.getByRole("button", { name: "Remove Genre: Action filter" }))
    expect(routeLocation()).not.toContain("genre=Action")
    expect(routeQuery().genre).toBe("")

    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    await waitFor(() => expect(routeLocation()).toContain("genre=Action"))
    expect(routeQuery().genre).toBe("Action")

    fireEvent.click(screen.getByRole("button", { name: "Forward" }))
    await waitFor(() => expect(routeLocation()).not.toContain("genre=Action"))
    expect(routeQuery().genre).toBe("")

    fireEvent.click(screen.getByRole("link", { name: "Switch to Series" }))
    await waitFor(() => expect(routeLocation()).toBe("/library?kind=Series"))
  })

  test("rapid remembered library filter changes serialize so an older save cannot overwrite a newer one", async () => {
    const client = testQueryClient()
    seedSignedInLibraries(client)
    client.setQueryData(queryKeys.viewing("server:user"), { ...DEFAULT_VIEWING, rememberFilters: true })
    client.setQueryData(queryKeys.libraryOptions(MOVIES_LIBRARY_ID), { genres: ["Action", "Drama"], studios: [], tags: [], officialRatings: [] })

    const deferred: Array<{ route: string; resolve: () => void }> = []
    vi.spyOn(api, "browsing").mockResolvedValue({})
    const save = vi.spyOn(api, "saveBrowsing").mockImplementation((_page, route) => new Promise((resolve) => {
      deferred.push({ route, resolve: () => resolve({ saved: true }) })
    }))

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/library/${MOVIES_LIBRARY_ID}?genre=Action&decade=1990`]}>
          <Routes>
            <Route path="/library/:libraryId" element={<Library components={{ ItemGrid: QueryProbeGrid }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole("button", { name: "Remove Genre: Action filter" }))
    fireEvent.click(screen.getByRole("button", { name: "Remove Released: 1990s filter" }))

    expect(save).toHaveBeenCalledTimes(1)
    expect(deferred[0]?.route).toContain("decade=1990")
    expect(deferred[0]?.route).not.toContain("genre=Action")

    act(() => deferred[0]?.resolve())
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(deferred[1]?.route).not.toContain("genre=Action")
    expect(deferred[1]?.route).not.toContain("decade=1990")

    act(() => deferred[1]?.resolve())
    vi.restoreAllMocks()
  })
})

function seedSidebarClient(browsing: Record<string, string> = {}, viewing: ViewingSettings = { ...DEFAULT_VIEWING, rememberFilters: true }) {
  const client = testQueryClient()
  seedSignedInLibraries(client, browsing)
  client.setQueryData(queryKeys.viewing("server:user"), viewing)
  client.setQueryData(queryKeys.libraryOptions(MOVIES_LIBRARY_ID), { genres: ["Action", "Drama"], studios: [], tags: [], officialRatings: [] })
  client.setQueryData(queryKeys.libraryOptions(SHOWS_LIBRARY_ID), { genres: ["Comedy", "Sci-Fi"], studios: [], tags: [], officialRatings: [] })
  client.setQueryData(queryKeys.companion, { available: false, compatible: false, checked: true, info: null, error: null, supportedApi: { min: 1, max: 1 }, serverTooOld: null })
  client.setQueryData(queryKeys.collectionSettings("server:user"), {
    mode: "jellyfin",
    effectiveMode: "jellyfin",
    canUseMediaFlick: false,
    unavailableReason: null,
    includeUnreleasedFranchises: false,
  })
  return client
}

describe("library filter persistence and UX guardrails", () => {
  afterEach(() => vi.restoreAllMocks())

  test("rememberFilters defaults to true", () => {
    expect(DEFAULT_VIEWING.rememberFilters).toBe(true)
  })

  test("optimistically updates browsing cache so fast tab switches keep filters before save resolves", async () => {
    const client = seedSidebarClient()
    const deferred: Array<() => void> = []
    vi.spyOn(api, "browsing").mockResolvedValue({})
    vi.spyOn(api, "saveBrowsing").mockImplementation(() => new Promise((resolve) => {
      deferred.push(() => resolve({ saved: true }))
    }))

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/library/${MOVIES_LIBRARY_ID}`]}>
          <SidebarProvider open>
            <AppSidebar />
            <Routes>
              <Route path="/library/:libraryId" element={<Library components={{ ItemGrid: QueryProbeGrid }} />} />
            </Routes>
            <RouteProbe />
          </SidebarProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.pointerDown(screen.getByRole("button", { name: "Filters" }), { button: 0, ctrlKey: false, pointerType: "mouse" })
    const watch = await screen.findByRole("menuitem", { name: /Watch status/ })
    act(() => watch.focus())
    fireEvent.keyDown(watch, { key: "ArrowRight" })
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Unwatched" }))

    expect(routeQuery().watched).toBe("unwatched")
    expect(deferred).toHaveLength(1)

    fireEvent.click(screen.getByRole("link", { name: "Shows" }))
    await waitFor(() => expect(routeLocation()).toBe(`/library/${SHOWS_LIBRARY_ID}`))
    expect(routeQuery().watched).toBe("")

    fireEvent.click(screen.getByRole("link", { name: "Films" }))
    await waitFor(() => expect(routeQuery().watched).toBe("unwatched"))
    expect(screen.getByRole("button", { name: "Remove Unwatched filter" })).toBeTruthy()
    act(() => deferred.forEach((resolve) => resolve()))
  })

  test("browser Back cleanly undoes a filter added after reopening a remembered library via sidebar or bare mount", async () => {
    const saved = {
      [`library:${MOVIES_LIBRARY_ID}`]: `/library/${MOVIES_LIBRARY_ID}?watched=unwatched&filters=true`,
    }
    const client = seedSidebarClient(saved)
    vi.spyOn(api, "browsing").mockResolvedValue(saved)
    vi.spyOn(api, "saveBrowsing").mockResolvedValue({ saved: true })

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/library/${SHOWS_LIBRARY_ID}`]}>
          <SidebarProvider open>
            <AppSidebar />
            <Routes>
              <Route path="/library/:libraryId" element={<Library components={{ ItemGrid: QueryProbeGrid }} />} />
            </Routes>
            <RouteProbe />
          </SidebarProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole("link", { name: "Films" }))
    await waitFor(() => expect(routeLocation()).toContain("watched=unwatched"))
    expect(routeQuery().watched).toBe("unwatched")

    fireEvent.pointerDown(screen.getByRole("button", { name: "Filters, 1 active" }), { button: 0, ctrlKey: false, pointerType: "mouse" })
    const genre = await screen.findByRole("menuitem", { name: /Genre/ })
    act(() => genre.focus())
    fireEvent.keyDown(genre, { key: "ArrowRight" })
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Action" }))
    await waitFor(() => expect(routeQuery().genre).toBe("Action"))

    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    await waitFor(() => expect(routeQuery().genre).toBe(""))
    expect(routeQuery().watched).toBe("unwatched")
  })

  test("browser Back undoes a filter added after a bare remembered library mount", async () => {
    const saved = {
      [`library:${MOVIES_LIBRARY_ID}`]: `/library/${MOVIES_LIBRARY_ID}?watched=unwatched&filters=true`,
    }
    const client = seedSidebarClient(saved)
    vi.spyOn(api, "browsing").mockResolvedValue(saved)
    vi.spyOn(api, "saveBrowsing").mockResolvedValue({ saved: true })

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/library/${MOVIES_LIBRARY_ID}`]}>
          <Routes>
            <Route path="/library/:libraryId" element={<Library components={{ ItemGrid: QueryProbeGrid }} />} />
          </Routes>
          <RouteProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    await waitFor(() => expect(routeLocation()).toContain("watched=unwatched"))

    fireEvent.pointerDown(screen.getByRole("button", { name: "Filters, 1 active" }), { button: 0, ctrlKey: false, pointerType: "mouse" })
    const genre = await screen.findByRole("menuitem", { name: /Genre/ })
    act(() => genre.focus())
    fireEvent.keyDown(genre, { key: "ArrowRight" })
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Action" }))
    await waitFor(() => expect(routeQuery().genre).toBe("Action"))

    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    await waitFor(() => expect(routeQuery().genre).toBe(""))
    expect(routeQuery().watched).toBe("unwatched")
  })

  test("first filter added on a fresh bare library is cleanly undone by Browser Back (stateful browsing)", async () => {
    const store: Record<string, string> = {}
    const client = seedSidebarClient({})
    vi.spyOn(api, "browsing").mockImplementation(async () => ({ ...store }))
    vi.spyOn(api, "saveBrowsing").mockImplementation(async (page, route) => {
      store[page] = route
      return { saved: true }
    })

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/library/${MOVIES_LIBRARY_ID}`]}>
          <SidebarProvider open>
            <AppSidebar />
            <Routes>
              <Route path="/library/:libraryId" element={<Library components={{ ItemGrid: QueryProbeGrid }} />} />
            </Routes>
            <RouteProbe />
          </SidebarProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(routeLocation()).toBe(`/library/${MOVIES_LIBRARY_ID}`)
    expect(routeQuery().genre).toBe("")

    fireEvent.pointerDown(screen.getByRole("button", { name: "Filters" }), { button: 0, ctrlKey: false, pointerType: "mouse" })
    const genre = await screen.findByRole("menuitem", { name: /Genre/ })
    act(() => genre.focus())
    fireEvent.keyDown(genre, { key: "ArrowRight" })
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Action" }))
    await waitFor(() => expect(routeQuery().genre).toBe("Action"))
    await waitFor(() => expect(store[`library:${MOVIES_LIBRARY_ID}`]).toContain("genre=Action"))

    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    await waitFor(() => expect(routeLocation()).toBe(`/library/${MOVIES_LIBRARY_ID}`))
    expect(routeQuery().genre).toBe("")
    expect(screen.queryByRole("button", { name: "Remove Genre: Action filter" })).toBeNull()
  })

  test("first filter added with hideWatched enabled and nothing saved is undone by Browser Back while keeping Unwatched", async () => {
    const store: Record<string, string> = {}
    const client = seedSidebarClient({}, { ...DEFAULT_VIEWING, rememberFilters: true, hideWatched: true })
    vi.spyOn(api, "browsing").mockImplementation(async () => ({ ...store }))
    vi.spyOn(api, "saveBrowsing").mockImplementation(async (page, route) => {
      store[page] = route
      return { saved: true }
    })

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/library/${MOVIES_LIBRARY_ID}`]}>
          <Routes>
            <Route path="/library/:libraryId" element={<Library components={{ ItemGrid: QueryProbeGrid }} />} />
          </Routes>
          <RouteProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(routeLocation()).toBe(`/library/${MOVIES_LIBRARY_ID}`)
    expect(routeQuery()).toMatchObject({ watched: "unwatched", genre: "" })

    fireEvent.pointerDown(screen.getByRole("button", { name: "Filters, 1 active" }), { button: 0, ctrlKey: false, pointerType: "mouse" })
    const genre = await screen.findByRole("menuitem", { name: /Genre/ })
    act(() => genre.focus())
    fireEvent.keyDown(genre, { key: "ArrowRight" })
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Action" }))
    await waitFor(() => expect(routeQuery()).toMatchObject({ watched: "unwatched", genre: "Action" }))
    await waitFor(() => expect(store[`library:${MOVIES_LIBRARY_ID}`]).toContain("genre=Action"))

    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    await waitFor(() => expect(routeLocation()).toBe(`/library/${MOVIES_LIBRARY_ID}`))
    expect(routeQuery()).toMatchObject({ watched: "unwatched", genre: "" })
    expect(screen.getByRole("button", { name: "Remove Unwatched filter" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Remove Genre: Action filter" })).toBeNull()
  })

  test("explicit facet deep link stays ephemeral across repeated edits and Back until returning via sidebar", async () => {
    const rememberedRoute = `/library/${MOVIES_LIBRARY_ID}?watched=unwatched&sort=year&filters=true`
    const store: Record<string, string> = { [`library:${MOVIES_LIBRARY_ID}`]: rememberedRoute }
    const client = seedSidebarClient({ ...store })
    vi.spyOn(api, "browsing").mockImplementation(async () => ({ ...store }))
    const save = vi.spyOn(api, "saveBrowsing").mockImplementation(async (page, route) => {
      store[page] = route
      return { saved: true }
    })
    const movie = itemDetail({
      id: "movie-1",
      kind: "Movie",
      name: "Example Movie",
      genres: ["Drama"],
      libraryId: MOVIES_LIBRARY_ID,
    })

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/item/movie-1"]}>
          <SidebarProvider open>
            <AppSidebar />
            <Routes>
              <Route
                path="/item/:id"
                element={<DetailHero item={movie} navigationState={{ from: "/", label: "Back to home" }} />}
              />
              <Route path="/library/:libraryId" element={<Library components={{ ItemGrid: QueryProbeGrid }} />} />
            </Routes>
            <RouteProbe />
          </SidebarProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole("link", { name: "Drama" }))
    await waitFor(() => expect(routeQuery().genre).toBe("Drama"))
    expect(save).not.toHaveBeenCalled()

    fireEvent.pointerDown(screen.getByRole("button", { name: "Filters, 1 active" }), { button: 0, ctrlKey: false, pointerType: "mouse" })
    expect(await screen.findByRole("menuitem", { name: "Temporary view — Settings" })).toBeTruthy()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())

    fireEvent.click(screen.getByRole("button", { name: "Remove Genre: Drama filter" }))
    await waitFor(() => expect(routeQuery().genre).toBe(""))
    expect(save).not.toHaveBeenCalled()

    fireEvent.pointerDown(screen.getByRole("button", { name: "Filters" }), { button: 0, ctrlKey: false, pointerType: "mouse" })
    const watch = await screen.findByRole("menuitem", { name: /Watch status/ })
    act(() => watch.focus())
    fireEvent.keyDown(watch, { key: "ArrowRight" })
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Watched" }))
    await waitFor(() => expect(routeQuery().watched).toBe("watched"))
    expect(save).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    await waitFor(() => expect(routeQuery().watched).toBe(""))
    expect(save).not.toHaveBeenCalled()
    expect(client.getQueryData<Record<string, string>>(queryKeys.browsing("server:user"))?.[`library:${MOVIES_LIBRARY_ID}`]).toBe(rememberedRoute)

    fireEvent.click(screen.getByRole("link", { name: "Films" }))
    await waitFor(() => expect(routeQuery()).toMatchObject({ watched: "unwatched", sort: "year" }))

    fireEvent.pointerDown(screen.getByRole("button", { name: "Filters, 1 active" }), { button: 0, ctrlKey: false, pointerType: "mouse" })
    const genre = await screen.findByRole("menuitem", { name: /Genre/ })
    act(() => genre.focus())
    fireEvent.keyDown(genre, { key: "ArrowRight" })
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Action" }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(save).toHaveBeenCalledWith(`library:${MOVIES_LIBRARY_ID}`, expect.stringContaining("genre=Action"), "server:user")
  })

  test("cross-library rapid saves wait until all in-flight saves settle before invalidating browsing", async () => {
    const store: Record<string, string> = {}
    const client = seedSidebarClient({})
    const browsingReads = vi.spyOn(api, "browsing").mockImplementation(async () => ({ ...store }))
    const pending = new Map<string, () => void>()
    vi.spyOn(api, "saveBrowsing").mockImplementation((page, route) => new Promise((resolve) => {
      pending.set(page, () => {
        store[page] = route
        resolve({ saved: true })
      })
    }))

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/library/${MOVIES_LIBRARY_ID}`]}>
          <SidebarProvider open>
            <AppSidebar />
            <Routes>
              <Route path="/library/:libraryId" element={<Library components={{ ItemGrid: QueryProbeGrid }} />} />
            </Routes>
            <RouteProbe />
          </SidebarProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.pointerDown(screen.getByRole("button", { name: "Filters" }), { button: 0, ctrlKey: false, pointerType: "mouse" })
    const moviesWatch = await screen.findByRole("menuitem", { name: /Watch status/ })
    act(() => moviesWatch.focus())
    fireEvent.keyDown(moviesWatch, { key: "ArrowRight" })
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Unwatched" }))
    await waitFor(() => expect(pending.has(`library:${MOVIES_LIBRARY_ID}`)).toBe(true))

    fireEvent.click(screen.getByRole("link", { name: "Shows" }))
    await waitFor(() => expect(routeLocation()).toBe(`/library/${SHOWS_LIBRARY_ID}`))

    fireEvent.pointerDown(screen.getByRole("button", { name: "Filters" }), { button: 0, ctrlKey: false, pointerType: "mouse" })
    const showsStatus = await screen.findByRole("menuitem", { name: /Series status/ })
    act(() => showsStatus.focus())
    fireEvent.keyDown(showsStatus, { key: "ArrowRight" })
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Ended" }))
    await waitFor(() => expect(pending.has(`library:${SHOWS_LIBRARY_ID}`)).toBe(true))

    const readsBeforeFirstSettle = browsingReads.mock.calls.length
    act(() => { pending.get(`library:${MOVIES_LIBRARY_ID}`)?.() })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    expect(browsingReads.mock.calls.length).toBe(readsBeforeFirstSettle)
    expect(client.getQueryData<Record<string, string>>(queryKeys.browsing("server:user"))?.[`library:${SHOWS_LIBRARY_ID}`]).toContain("seriesStatus=Ended")

    act(() => { pending.get(`library:${SHOWS_LIBRARY_ID}`)?.() })
    await waitFor(() => expect(browsingReads.mock.calls.length).toBeGreaterThan(readsBeforeFirstSettle))
    expect(client.getQueryData<Record<string, string>>(queryKeys.browsing("server:user"))?.[`library:${MOVIES_LIBRARY_ID}`]).toContain("watched=unwatched")
    expect(client.getQueryData<Record<string, string>>(queryKeys.browsing("server:user"))?.[`library:${SHOWS_LIBRARY_ID}`]).toContain("seriesStatus=Ended")
  })

  test("removeAccountQueryData clears viewing and browsing caches", () => {
    const client = seedSidebarClient({
      [`library:${MOVIES_LIBRARY_ID}`]: `/library/${MOVIES_LIBRARY_ID}?watched=unwatched&filters=true`,
    })
    expect(client.getQueryData(queryKeys.viewing("server:user"))).toBeDefined()
    expect(client.getQueryData(queryKeys.browsing("server:user"))).toBeDefined()

    removeAccountQueryData(client)

    expect(client.getQueryData(queryKeys.viewing("server:user"))).toBeUndefined()
    expect(client.getQueryData(queryKeys.browsing("server:user"))).toBeUndefined()
  })

  test("bare library mount waits for viewing and browsing before firing an unfiltered grid query", async () => {
    const client = testQueryClient()
    client.setQueryData(queryKeys.status, appStatus({ authenticated: true, serverUrl: "server", userId: "user" }))
    client.setQueryData(queryKeys.libraries, librariesResponse())
    client.setQueryData(queryKeys.libraryOptions(MOVIES_LIBRARY_ID), { genres: [], studios: [], tags: [], officialRatings: [] })

    let resolveViewing: ((value: ViewingSettings) => void) | null = null
    let resolveBrowsing: ((value: Record<string, string>) => void) | null = null
    vi.spyOn(api, "viewing").mockImplementation(() => new Promise<ViewingSettings>((resolve) => {
      resolveViewing = resolve
    }))
    vi.spyOn(api, "browsing").mockImplementation(() => new Promise<Record<string, string>>((resolve) => {
      resolveBrowsing = resolve
    }))

    const seenQueries: Array<Record<string, unknown>> = []
    function RecordingGrid({ source }: ItemGridProps) {
      useEffect(() => {
        if (source.scope === "library") seenQueries.push({ ...source.query })
      }, [source])
      return <QueryProbeGrid source={source} scroller={null} />
    }

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/library/${MOVIES_LIBRARY_ID}`]}>
          <Routes>
            <Route path="/library/:libraryId" element={<Library components={{ ItemGrid: RecordingGrid }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(seenQueries).toHaveLength(0)

    act(() => resolveViewing?.({ ...DEFAULT_VIEWING, rememberFilters: true }))
    await act(async () => {})
    expect(seenQueries).toHaveLength(0)

    act(() => resolveBrowsing?.({
      [`library:${MOVIES_LIBRARY_ID}`]: `/library/${MOVIES_LIBRARY_ID}?watched=unwatched&sort=year&filters=true`,
    }))

    await waitFor(() => expect(seenQueries.length).toBeGreaterThan(0))
    expect(seenQueries[0]).toMatchObject({ watched: "unwatched", sort: "year" })
    expect(seenQueries.every((entry) => entry.watched === "unwatched" && entry.sort === "year")).toBe(true)
  })

  test("POP onto a remembered library URL with equivalent params in a different query order skips redundant saveBrowsing", async () => {
    const saved = `/library/${MOVIES_LIBRARY_ID}?sort=year&watched=unwatched&filters=true`
    const reordered = `/library/${MOVIES_LIBRARY_ID}?watched=unwatched&filters=true&sort=year`
    const client = seedSidebarClient({ [`library:${MOVIES_LIBRARY_ID}`]: saved })
    vi.spyOn(api, "browsing").mockResolvedValue({ [`library:${MOVIES_LIBRARY_ID}`]: saved })
    const save = vi.spyOn(api, "saveBrowsing").mockResolvedValue({ saved: true })

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[reordered, `/library/${SHOWS_LIBRARY_ID}`]} initialIndex={1}>
          <Routes>
            <Route path="/library/:libraryId" element={<Library components={{ ItemGrid: QueryProbeGrid }} />} />
          </Routes>
          <RouteProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    await waitFor(() => expect(routeLocation()).toBe(reordered))
    expect(routeQuery()).toMatchObject({ watched: "unwatched", sort: "year" })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(save).not.toHaveBeenCalled()
  })

  test("empty filtered library renders inline Clear filters button that resets active filters", async () => {
    const client = seedSidebarClient()
    vi.spyOn(api, "browsing").mockResolvedValue({})
    vi.spyOn(api, "saveBrowsing").mockResolvedValue({ saved: true })
    vi.spyOn(api, "libraryItems").mockImplementation(async (_id, query) => ({
      items: query.genre ? [] : [itemSummary({ id: "movie-1", kind: "Movie", name: "Recovered Movie" })],
      total: query.genre ? 0 : 1,
    }))
    vi.spyOn(api, "libraryLetters").mockResolvedValue({ letters: {} })

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/library/${MOVIES_LIBRARY_ID}?genre=Action&sort=year`]}>
          <Routes>
            <Route path="/library/:libraryId" element={<Library components={{ ItemGrid }} />} />
          </Routes>
          <RouteProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    const clearButton = await screen.findByRole("button", { name: "Clear filters" })
    fireEvent.click(clearButton)

    await waitFor(() => expect(routeLocation()).not.toContain("genre=Action"))
    expect(routeLocation()).toContain("sort=year")
    expect(await screen.findByText("1 item")).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull())
  })

  test("desktop and touch filter menus show remembered status footer linking to /settings/general", async () => {
    const client = seedSidebarClient()
    vi.spyOn(api, "browsing").mockResolvedValue({})

    const { unmount } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/library/${MOVIES_LIBRARY_ID}`]}>
          <Routes>
            <Route path="/library/:libraryId" element={<Library components={{ ItemGrid: QueryProbeGrid }} />} />
            <Route path="/settings/general" element={<p>General settings page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.pointerDown(screen.getByRole("button", { name: "Filters" }), { button: 0, ctrlKey: false, pointerType: "mouse" })
    const desktopLink = await screen.findByRole("menuitem", { name: "Filters remembered — Settings" })
    fireEvent.click(desktopLink)
    expect(await screen.findByText("General settings page")).toBeTruthy()
    unmount()

    setTouchInput(true)
    const disabledClient = seedSidebarClient({}, { ...DEFAULT_VIEWING, rememberFilters: false })
    render(
      <QueryClientProvider client={disabledClient}>
        <MemoryRouter initialEntries={[`/library/${MOVIES_LIBRARY_ID}`]}>
          <Routes>
            <Route path="/library/:libraryId" element={<Library components={{ ItemGrid: QueryProbeGrid }} />} />
            <Route path="/settings/general" element={<p>General settings page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole("button", { name: "Filters" }))
    expect(await screen.findByText(/Filters not remembered/)).toBeTruthy()
    fireEvent.click(screen.getByRole("link", { name: "General settings" }))
    expect(await screen.findByText("General settings page")).toBeTruthy()
  })
})
