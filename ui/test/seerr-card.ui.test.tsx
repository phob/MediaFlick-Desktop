import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { useLocation } from "react-router-dom"
import { afterEach, describe, expect, test, vi } from "vitest"
import { NotInYourLibrary } from "../src/components/seerr/NotInYourLibrary"
import { SeerrCard } from "../src/components/seerr/SeerrCard"
import ratingIdentities from "../../fixtures/ratings/discovery-identities.json"
import { discoveryRatingId } from "../src/lib/api"
import type {
  CompanionFeature,
  CompanionStatus,
  SeerrCapabilities,
  SeerrResult,
  SeerrStatusInfo,
} from "../src/lib/api"
import { createStaticRatingsContext, RatingsContext } from "../src/lib/rating-context"
import { useSeriesRequests } from "../src/lib/seerr-queries"
import { canQuickRequest } from "../src/lib/seerr-request"
import { queryKeys } from "../src/lib/query-client"
import { appStatus, companionWithSeerr } from "./support/fixtures"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"

const capabilities: SeerrCapabilities = {
  movie: { request: true, autoApprove: false },
  tv: { request: true, autoApprove: false },
  movie4k: { request: false, autoApprove: false },
  tv4k: { request: false, autoApprove: false },
  advancedRequest: false,
}

const movie: SeerrResult = {
  mediaType: "movie",
  tmdbId: 603,
  title: "The Matrix",
  year: 1999,
  overview: null,
  posterPath: null,
  backdropPath: null,
  voteAverage: 8.2,
  status: "unknown",
  status4k: "unknown",
  libraryItemId: null,
}

const status: SeerrStatusInfo = {
  linked: true,
  mapped: true,
  instance: {
    movie4kEnabled: false,
    series4kEnabled: false,
    partialRequestsEnabled: true,
  },
  user: { id: 1, name: "Neo", avatar: null, jellyfinUserId: "neo" },
  capabilities,
  quota: {
    movie: { days: null, limit: null, used: 0, remaining: null, restricted: false },
    tv: { days: null, limit: null, used: 0, remaining: null, restricted: false },
  },
}

function LocationProbe() {
  const location = useLocation()
  return <output data-location>{location.pathname + location.search}</output>
}

function Providers({ children }: { children: ReactNode }) {
  const client = testQueryClient()
  client.setQueryData(queryKeys.seerrStatus, status)
  client.setQueryData(queryKeys.companion, companionWithSeerr())

  return (
    <TestProviders client={client} initialEntries={["/discover?row=movies"]}>
        {children}
        <LocationProbe />
    </TestProviders>
  )
}

function renderCard() {
  return render(<SeerrCard result={movie} capabilities={capabilities} />, {
    wrapper: Providers,
  })
}

function location() {
  return document.querySelector("[data-location]")?.textContent
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("discovery card ratings", () => {
  test.each(ratingIdentities)("reuses selected ratings for $ratingId", (identity) => {
    const result: SeerrResult = {
      ...movie,
      mediaType: identity.mediaType === "tv" ? "tv" : "movie",
      tmdbId: identity.tmdbId,
      libraryItemId: identity.libraryItemId,
    }
    expect(discoveryRatingId(result)).toBe(identity.ratingId)
    render(
      <RatingsContext.Provider value={createStaticRatingsContext(
        new Map([[identity.ratingId, {
          id: identity.ratingId,
          ratings: [
            { sourceId: "imdb", value: 8.7, score: 87, votes: 100, scaleMax: 10 },
            { sourceId: "tmdb", value: 8.2, score: 82, votes: 100, scaleMax: 10 },
          ],
          origin: "plugin", fetchedAt: 1, sourceUpdatedAt: null, stale: false, schemaVersion: 1,
        }]]),
        ["imdb"],
        new Map([
          ["imdb", { id: "imdb", label: "IMDb", shortLabel: "IMDb", scaleMax: 10, format: "decimal", known: true }],
          ["tmdb", { id: "tmdb", label: "TMDB", shortLabel: "TMDB", scaleMax: 10, format: "decimal", known: true }],
        ]),
      )}>
        <SeerrCard result={result} capabilities={capabilities} />
      </RatingsContext.Provider>,
      { wrapper: Providers },
    )
    expect(screen.getByLabelText("IMDb rating 8.7 out of 10")).toBeTruthy()
  })
})

describe("discovery quick request", () => {
  test("keeps the rest of the card linked to discovery details", () => {
    renderCard()

    fireEvent.click(screen.getByRole("link"))

    expect(location()).toBe("/discover/movie/603?row=movies")
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  test("closing and submitting never activate the detail route", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 12,
          status: "approved",
          mediaType: "movie",
          tmdbId: 603,
          is4k: false,
          createdAt: null,
          updatedAt: null,
          mediaStatus: "pending",
          seasons: [],
          libraryItemId: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    )
    renderCard()

    fireEvent.click(screen.getByRole("button", { name: "Request The Matrix" }))
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(location()).toBe("/discover?row=movies")

    fireEvent.click(screen.getByRole("button", { name: "Request The Matrix" }))
    fireEvent.click(screen.getByRole("button", { name: "Request" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/seerr/request",
      expect.objectContaining({ method: "POST" }),
    )
    expect(location()).toBe("/discover?row=movies")
  })

  test("shows only statuses with a real regular, partial-series, or 4K path", () => {
    const noFourK = capabilities
    const withFourK = {
      ...capabilities,
      movie4k: { request: true, autoApprove: false },
      tv4k: { request: true, autoApprove: false },
    }
    const fullyAvailable = { ...movie, status: "available", status4k: "available" } as const
    const fullyRequested = { ...movie, status: "pending", status4k: "processing" } as const
    const ownedWithFourKPath = {
      ...movie,
      status: "available",
      status4k: "unknown",
      libraryItemId: "local-movie",
    } as const
    const partialSeries = {
      ...movie,
      mediaType: "tv",
      status: "partial",
      status4k: "available",
      libraryItemId: "local-series",
    } as const
    const ownedButUnknownToSeerr = {
      ...movie,
      status: "unknown",
      status4k: "available",
      libraryItemId: "local-movie",
    } as const

    expect(canQuickRequest(fullyAvailable, withFourK)).toBe(false)
    expect(canQuickRequest(fullyRequested, withFourK)).toBe(false)
    expect(canQuickRequest(ownedButUnknownToSeerr, noFourK)).toBe(false)
    expect(canQuickRequest(ownedWithFourKPath, noFourK)).toBe(false)
    expect(canQuickRequest(ownedWithFourKPath, withFourK)).toBe(true)
    expect(canQuickRequest(partialSeries, capabilities)).toBe(true)
  })
})

describe("seerr companion capability gating", () => {
  function companionStatus(caps: CompanionFeature[]): CompanionStatus {
    const base = companionWithSeerr()
    return {
      ...base,
      info: base.info ? { ...base.info, capabilities: caps } : null,
    }
  }

  function makeFetchMock() {
    return vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://app.test").pathname
      if (path === "/api/seerr/status") {
        return new Response(
          JSON.stringify(status),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )
      }
      if (path.startsWith("/api/seerr/search")) {
        return new Response(
          JSON.stringify({ page: 1, totalPages: 1, totalResults: 0, results: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } })
    })
  }

  function seedClient(caps: CompanionFeature[]) {
    const client = testQueryClient()
    client.setQueryData(queryKeys.status, appStatus({ authenticated: true }))
    client.setQueryData(queryKeys.companion, companionStatus(caps))
    return client
  }

  function requestedPaths(fetchMock: ReturnType<typeof makeFetchMock>) {
    return fetchMock.mock.calls.map(([input]) => new URL(String(input), "http://app.test").pathname)
  }

  async function flushQueries(client: ReturnType<typeof testQueryClient>) {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    })
    await waitFor(() => expect(client.isFetching()).toBe(0))
  }

  function expectSeerrStatusNotFetched(
    client: ReturnType<typeof testQueryClient>,
    fetchMock: ReturnType<typeof makeFetchMock>,
  ) {
    expect(client.isFetching()).toBe(0)
    expect(requestedPaths(fetchMock)).not.toContain("/api/seerr/status")
    const state = client.getQueryState(queryKeys.seerrStatus)
    expect(state?.fetchStatus ?? "idle").toBe("idle")
    expect(state?.data).toBeUndefined()
    expect(state?.dataUpdatedAt ?? 0).toBe(0)
  }

  test("skips /api/seerr/status in useSeriesRequests when companion lacks seerr", async () => {
    const fetchMock = makeFetchMock()
    vi.stubGlobal("fetch", fetchMock)
    const client = seedClient(["calendar"])
    const wrapper = ({ children }: { children: ReactNode }) => <TestProviders client={client}>{children}</TestProviders>

    renderHook(() => useSeriesRequests(1396), { wrapper })
    await flushQueries(client)

    expectSeerrStatusNotFetched(client, fetchMock)
  })

  test("skips /api/seerr/status in NotInYourLibrary when companion lacks seerr", async () => {
    const fetchMock = makeFetchMock()
    vi.stubGlobal("fetch", fetchMock)
    const client = seedClient(["calendar"])
    const wrapper = ({ children }: { children: ReactNode }) => <TestProviders client={client}>{children}</TestProviders>

    render(<NotInYourLibrary term="Matrix" />, { wrapper })
    await flushQueries(client)

    expectSeerrStatusNotFetched(client, fetchMock)
  })

  test("fetches /api/seerr/status in useSeriesRequests when companion advertises seerr", async () => {
    const fetchMock = makeFetchMock()
    vi.stubGlobal("fetch", fetchMock)
    const client = seedClient(["calendar", "seerr"])
    const wrapper = ({ children }: { children: ReactNode }) => <TestProviders client={client}>{children}</TestProviders>

    renderHook(() => useSeriesRequests(1396), { wrapper })

    await waitFor(() => {
      expect(requestedPaths(fetchMock)).toContain("/api/seerr/status")
      expect(client.getQueryState<SeerrStatusInfo>(queryKeys.seerrStatus)?.data?.linked).toBe(true)
    })
  })

  test("fetches /api/seerr/status in NotInYourLibrary when companion advertises seerr", async () => {
    const fetchMock = makeFetchMock()
    vi.stubGlobal("fetch", fetchMock)
    const client = seedClient(["calendar", "seerr"])
    const wrapper = ({ children }: { children: ReactNode }) => <TestProviders client={client}>{children}</TestProviders>

    render(<NotInYourLibrary term="Matrix" />, { wrapper })

    await waitFor(() => {
      expect(requestedPaths(fetchMock)).toContain("/api/seerr/status")
      expect(client.getQueryState<SeerrStatusInfo>(queryKeys.seerrStatus)?.data?.linked).toBe(true)
    })
  })
})
