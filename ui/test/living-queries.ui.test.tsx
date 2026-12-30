import { act, renderHook, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { CompanionFeature, CompanionStatus } from "../src/lib/api"
import { useLivingSeries, useLivingTitle } from "../src/lib/living-queries"
import { queryKeys } from "../src/lib/query-client"
import { appStatus, companionWithSeerr } from "./support/fixtures"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"

function companion(capabilities: CompanionFeature[]): CompanionStatus {
  const base = companionWithSeerr()
  return { ...base, info: base.info ? { ...base.info, capabilities, livingLibraryRestricted: false } : null }
}

const LIVING: CompanionFeature[] = ["calendar", "seerr", "living-library-v1"]

function setup() {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://app.test").pathname
    const body = path === "/api/living/arrivals" ? { available: true, items: [], refreshedAt: null, sources: {} } : {}
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
  }))
  const client = testQueryClient()
  client.setQueryData(queryKeys.status, appStatus({ authenticated: true, serverUrl: "http://jellyfin.test", userId: "user" }))
  client.setQueryData(queryKeys.companion, companion(LIVING))
  client.setQueryData(queryKeys.livingSeries(81189, null), {
    tracked: true, tmdbId: 1396, tvdbId: 81189, seriesStatus: "continuing", nextAiringUtc: null, seasons: [], refreshedAt: null,
  })
  client.setQueryData(queryKeys.livingMovie(603), {
    tracked: true, tmdbId: 603, monitored: true, hasFile: true, releaseStatus: "released", inCinemas: null, digitalRelease: null,
    physicalRelease: null, arrival: null, refreshedAt: null, libraryItemId: "movie-603",
  })
  const wrapper = ({ children }: { children: ReactNode }) => <TestProviders client={client}>{children}</TestProviders>
  const withdraw = () => act(async () => {
    client.setQueryData(queryKeys.companion, companion(["calendar", "seerr"]))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  return { wrapper, withdraw }
}

describe("living library queries", () => {
  afterEach(() => vi.unstubAllGlobals())

  test("a cached series answer is hidden once the capability disappears", async () => {
    const { wrapper, withdraw } = setup()
    const { result } = renderHook(() => useLivingSeries(81189, null), { wrapper })
    await waitFor(() => expect(result.current.data?.tracked).toBe(true))
    await withdraw()
    await waitFor(() => expect(result.current.data).toBeUndefined())
  })

  test("a cached movie answer stops naming a library item once the capability disappears", async () => {
    const { wrapper, withdraw } = setup()
    const { result } = renderHook(() => useLivingTitle("movie", 603), { wrapper })
    await waitFor(() => expect(result.current.libraryItemId).toBe("movie-603"))
    await withdraw()
    await waitFor(() => expect(result.current.libraryItemId).toBeNull())
  })
})
