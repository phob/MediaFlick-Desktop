import { act, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { queryKeys } from "@/lib/query-client"
import { itemSummary, requireElement } from "./support/fixtures"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"

import Home from "@/routes/Home"

const item = (id: string, name: string, kind: "Movie" | "Series") =>
  itemSummary({ id, name, kind })

function isoDate(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function dateFromToday(days: number) {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return isoDate(date)
}

function renderHome(error: Error | null = null) {
  const client = testQueryClient()
  client.setQueryData(queryKeys.home, {
    configuration: {
      billboard: true,
      watching: { continueWatching: true, nextUp: true, combine: true },
      hideWatched: { recentlyAdded: false, recentlyAddedShows: false },
      elements: [
        { kind: "builtIn", id: "recentlyAdded", enabled: true, label: "Recently Added Movies", available: true, category: "Built-in" },
        { kind: "builtIn", id: "recentlyAddedShows", enabled: true, label: "Recently Added Shows", available: true, category: "Built-in" },
        { kind: "builtIn", id: "upcoming", enabled: true, label: "Releases", available: true, category: "Built-in" },
        { kind: "builtIn", id: "latestMovies", enabled: true, label: "Latest Movies", available: true, category: "Built-in" },
        { kind: "builtIn", id: "latestShows", enabled: true, label: "Latest Shows", available: true, category: "Built-in" },
      ],
    },
    continueWatching: [],
    rows: [
      { kind: "builtIn", id: "recentlyAdded", title: "Recently Added Movies", items: [item("recent", "Recent", "Movie")] },
      {
        kind: "builtIn",
        id: "recentlyAddedShows",
        title: "Recently Added Shows",
        items: [itemSummary({ id: "new-episode", name: "Half Loop", kind: "Episode", seriesId: "sev", seriesName: "Severance", parentIndexNumber: 1, indexNumber: 2 })],
      },
      { kind: "builtIn", id: "latestMovies", title: "Latest Movies", items: [item("movie", "Movie", "Movie")] },
      { kind: "builtIn", id: "latestShows", title: "Latest Series", items: [item("show", "Series", "Series")] },
    ],
  })
  client.setQueryData(queryKeys.homeResume, { continueWatching: [], nextUp: [] })
  client.setQueryData(queryKeys.billboard, { items: [] })
  client.setQueryData(queryKeys.items({ favorite: true, sort: "added", limit: 24 }), { items: [] })
  client.setQueryData(queryKeys.genres, { genres: [] })
  client.setQueryData(queryKeys.calendar(dateFromToday(-30), dateFromToday(90)), {
    entries: [
      {
        kind: "episode",
        date: dateFromToday(4),
        dateKind: "air",
        title: "Season Premiere",
        seriesTitle: "Northstar",
        season: 2,
        episode: 1,
        tmdbId: 101,
        tvdbId: null,
        seriesTmdbId: 100,
        seriesTvdbId: null,
        monitored: true,
        hasFile: false,
        posterPath: null,
        libraryItemId: null,
        seriesLibraryItemId: "northstar",
      },
      {
        kind: "episode",
        date: dateFromToday(4),
        dateKind: "air",
        title: "Second Episode",
        seriesTitle: "Northstar",
        season: 2,
        episode: 2,
        tmdbId: 102,
        tvdbId: null,
        seriesTmdbId: 100,
        seriesTvdbId: null,
        monitored: true,
        hasFile: false,
        posterPath: null,
        libraryItemId: null,
        seriesLibraryItemId: "northstar",
      },
      {
        kind: "movie",
        date: dateFromToday(9),
        dateKind: "digital",
        title: "Digital Movie",
        seriesTitle: null,
        season: null,
        episode: null,
        tmdbId: 200,
        tvdbId: null,
        monitored: true,
        hasFile: false,
        posterPath: null,
        libraryItemId: null,
      },
      {
        kind: "episode",
        date: dateFromToday(11),
        dateKind: "air",
        title: "Third Episode",
        seriesTitle: "Northstar",
        season: 2,
        episode: 3,
        tmdbId: 103,
        tvdbId: null,
        seriesTmdbId: 100,
        seriesTvdbId: null,
        monitored: true,
        hasFile: false,
        posterPath: null,
        libraryItemId: null,
        seriesLibraryItemId: "northstar",
      },
      {
        kind: "movie",
        date: dateFromToday(10),
        dateKind: "cinema",
        title: "Cinema Movie",
        seriesTitle: null,
        season: null,
        episode: null,
        tmdbId: 201,
        tvdbId: null,
        monitored: true,
        hasFile: false,
        posterPath: null,
        libraryItemId: null,
      },
      {
        kind: "movie",
        date: dateFromToday(12),
        dateKind: "physical",
        title: "Physical Movie",
        seriesTitle: null,
        season: null,
        episode: null,
        tmdbId: 202,
        tvdbId: null,
        monitored: true,
        hasFile: false,
        posterPath: null,
        libraryItemId: null,
      },
    ],
    refreshedAt: null,
    sources: {},
    windowStart: dateFromToday(-30),
    windowEnd: dateFromToday(90),
    provider: "plugin",
  })
  if (error) {
    const query = client.getQueryCache().find({ queryKey: queryKeys.home })
    if (!query) throw new Error("Expected the seeded Home query")
    query.setState({ ...query.state, error, status: "error" })
  }
  return render(
    <TestProviders client={client}>
        <Home />
    </TestProviders>,
  )
}

function shelf(title: string) {
  const section = screen.getByRole("heading", { name: title }).closest("section")
  return within(requireElement(section, `${title} shelf`))
}

describe("home latest shelves", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test("links cached shelves to their full library views", () => {
    renderHome()

    expect(shelf("Recently Added Movies").getByRole("link", { name: "All" }).getAttribute("href"))
      .toBe("/library?kind=Movie&sort=added")
    expect(shelf("Latest Movies").getByRole("link", { name: "All" }).getAttribute("href"))
      .toBe("/library?kind=Movie&sort=year")
    expect(shelf("Latest Series").getByRole("link", { name: "All" }).getAttribute("href"))
      .toBe("/library?kind=Series&sort=year")
  })

  test("conceals upcoming episode names on the Releases shelf", () => {
    renderHome()

    const upcoming = shelf("Releases")
    expect(upcoming.queryByText("Third Episode")).toBeNull()
    expect(upcoming.getByText("S02E03")).toBeTruthy()
  })

  test("keeps valid cached shelves visible when a background refresh fails", () => {
    renderHome(new Error("offline"))

    expect(screen.getByRole("heading", { name: "Recently Added Movies" })).toBeTruthy()
  })

  test("keeps an already-revealed shelf mounted and focused when a shelf inserts above it", async () => {
    class InertIntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    let nextRaf: FrameRequestCallback | null = null
    let nextIdle: (() => void) | null = null
    vi.stubGlobal("IntersectionObserver", InertIntersectionObserver)
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      nextRaf = cb
      return 1
    })
    vi.stubGlobal("cancelAnimationFrame", () => {
      nextRaf = null
    })
    vi.stubGlobal("requestIdleCallback", (cb: () => void) => {
      nextIdle = cb
      return 1
    })
    vi.stubGlobal("cancelIdleCallback", () => {
      nextIdle = null
    })

    const client = testQueryClient()
    const baseHome = {
      configuration: {
        billboard: false,
        watching: { continueWatching: true, nextUp: true, combine: false },
        hideWatched: { recentlyAdded: false, recentlyAddedShows: false },
        elements: [
          { kind: "builtIn", id: "watching", enabled: true, label: "Watching", available: true, category: "Built-in" },
          { kind: "builtIn", id: "recentlyAdded", enabled: true, label: "Recently Added Movies", available: true, category: "Built-in" },
          { kind: "builtIn", id: "recentlyAddedShows", enabled: true, label: "Recently Added Shows", available: true, category: "Built-in" },
          { kind: "builtIn", id: "latestMovies", enabled: true, label: "Latest Movies", available: true, category: "Built-in" },
          { kind: "builtIn", id: "myList", enabled: true, label: "Favorites", available: true, category: "Built-in" },
          { kind: "builtIn", id: "latestShows", enabled: true, label: "Latest Series", available: true, category: "Built-in" },
        ],
      },
      continueWatching: [],
      rows: [
        { kind: "builtIn", id: "recentlyAdded", title: "Recently Added Movies", items: [item("r1", "Recent One", "Movie")] },
        { kind: "builtIn", id: "recentlyAddedShows", title: "Recently Added Shows", items: [item("r2", "Recent Show", "Series")] },
        { kind: "builtIn", id: "latestMovies", title: "Latest Movies", items: [item("r3", "Latest Movie", "Movie")] },
        { kind: "builtIn", id: "myList", title: "Favorites", items: [item("r4", "Favorite Film", "Movie")] },
        { kind: "builtIn", id: "latestShows", title: "Latest Series", items: [item("r5", "Target Series", "Series")] },
      ],
    }
    client.setQueryData(queryKeys.home, baseHome)
    client.setQueryData(queryKeys.homeResume, { continueWatching: [], nextUp: [] })
    client.setQueryData(queryKeys.billboard, { items: [] })

    render(
      <TestProviders client={client}>
        <Home />
      </TestProviders>,
    )

    expect(screen.queryByRole("heading", { name: "Latest Series" })).toBeNull()

    act(() => {
      const raf = nextRaf
      nextRaf = null
      raf?.(16)
      const idle = nextIdle
      nextIdle = null
      idle?.()
    })

    const targetLink = shelf("Latest Series").getByRole("link", { name: "Open details for Target Series" })
    targetLink.focus()
    expect(document.activeElement).toBe(targetLink)

    await act(async () => {
      client.setQueryData(queryKeys.homeResume, {
        continueWatching: [item("cw1", "In Progress Movie", "Movie")],
        nextUp: [],
      })
      client.setQueryData(queryKeys.home, {
        ...baseHome,
        continueWatching: [item("cw1", "In Progress Movie", "Movie")],
      })
    })

    await waitFor(() => expect(screen.getByRole("heading", { name: /Continue Watching/i })).toBeTruthy())
    expect(targetLink.isConnected).toBe(true)
    expect(document.activeElement).toBe(targetLink)
  })
})
