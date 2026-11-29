import { act, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { ArrivalsWatcher } from "../src/components/living/ArrivalsWatcher"
import { Toaster } from "../src/components/ui/sonner"
import type { CompanionStatus, LivingArrival } from "../src/lib/api"
import { queryKeys } from "../src/lib/query-client"
import { appStatus, companionWithSeerr } from "./support/fixtures"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"

function arrival(id: string): LivingArrival {
  return {
    id,
    kind: "movie",
    title: `Movie ${id}`,
    seriesTitle: null,
    seasonNumber: null,
    episodeNumber: null,
    tmdbId: Number(id.split(":").at(-1)),
    tvdbId: null,
    status: "downloading",
    progress: 0.5,
    etaSeconds: 60,
    quality: null,
    statusHint: null,
    posterPath: null,
    libraryItemId: null,
    seriesLibraryItemId: null,
  }
}

function livingCompanion(): CompanionStatus {
  const companion = companionWithSeerr()
  return {
    ...companion,
    info: companion.info ? { ...companion.info, capabilities: [...companion.info.capabilities, "living-library-v1"] } : null,
  }
}

const status = (userId: string) =>
  appStatus({ authenticated: true, serverUrl: "http://jellyfin.test", userId, userName: userId })

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })

function harness(initial: LivingArrival[]) {
  const state = {
    account: "user-a",
    arrivals: initial,
    landedCalls: [] as string[][],
    release: [] as (() => void)[],
    holdLanded: false,
    landNothing: false,
  }
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://app.test")
    if (url.pathname === "/api/living/arrivals") {
      return json({ available: true, items: state.arrivals, refreshedAt: null, sources: {} })
    }
    if (url.pathname === "/api/living/landed") {
      const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean)
      state.landedCalls.push(ids)
      const answer = json({ items: state.landNothing ? [] : ids.map((id) => ({ id, libraryItemId: `item-${id}`, seriesLibraryItemId: null })) })
      if (!state.holdLanded) return answer
      return new Promise<Response>((resolve) => state.release.push(() => resolve(answer)))
    }
    if (url.pathname === "/api/status") return json(status(state.account))
    if (url.pathname === "/api/companion/info") return json(livingCompanion())
    return json({})
  })
  vi.stubGlobal("fetch", fetchMock)
  const client = testQueryClient()
  client.setQueryData(queryKeys.status, status(state.account))
  client.setQueryData(queryKeys.companion, livingCompanion())
  render(
    <TestProviders client={client}>
      <ArrivalsWatcher />
      <Toaster />
    </TestProviders>,
  )
  const refetchArrivals = () => act(() => client.refetchQueries({ queryKey: queryKeys.livingArrivals }))
  return { state, client, refetchArrivals }
}

describe("arrivals watcher", () => {
  afterEach(() => vi.unstubAllGlobals())

  test("an arrival that leaves the queue and lands announces itself", async () => {
    const { state, refetchArrivals } = harness([arrival("radarr:movie:603")])
    await waitFor(() => expect(state.arrivals.length).toBe(1))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    state.arrivals = []
    await refetchArrivals()

    expect(await screen.findByText("Movie radarr:movie:603 is ready to play")).toBeTruthy()
    expect(state.landedCalls).toEqual([["radarr:movie:603"]])
  })

  test("a landed answer that resolves after an account switch is discarded", async () => {
    const { state, client, refetchArrivals } = harness([arrival("radarr:movie:604"), arrival("radarr:movie:605")])
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    state.holdLanded = true
    state.arrivals = [arrival("radarr:movie:605")]
    await refetchArrivals()
    await waitFor(() => expect(state.landedCalls).toHaveLength(1))

    state.account = "user-b"
    state.arrivals = []
    await act(async () => {
      client.setQueryData(queryKeys.status, status("user-b"))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    await act(async () => {
      for (const release of state.release) release()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    state.holdLanded = false
    await refetchArrivals()
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

    expect(screen.queryByText(/Movie radarr:movie:60[45] is ready to play/)).toBeNull()
    expect(state.landedCalls).toEqual([["radarr:movie:604"]])
  })

  test("more than one hundred vanished arrivals are checked in batches", async () => {
    const many = Array.from({ length: 150 }, (_, index) => arrival(`radarr:movie:${index + 1}`))
    const { state, refetchArrivals } = harness(many)
    state.landNothing = true
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    state.arrivals = []
    await refetchArrivals()

    await waitFor(() => expect(state.landedCalls.map((ids) => ids.length)).toEqual([100, 50]))
    expect(new Set(state.landedCalls.flat()).size).toBe(150)
  })
})
