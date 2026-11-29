import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { ArrivalsIndicator } from "../src/components/living/ArrivalsIndicator"
import { CompanionIntegration } from "../src/routes/settings/CompanionSettings"
import type { CompanionStatus, LivingArrival } from "../src/lib/api"
import type { LivingArrivalsResponse } from "../src/lib/api/wire.gen"
import { queryKeys } from "../src/lib/query-client"
import { appStatus, companionWithSeerr } from "./support/fixtures"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"

function companion(capabilities: string[], livingLibraryRestricted: boolean): CompanionStatus {
  const base = companionWithSeerr()
  return {
    ...base,
    info: base.info ? { ...base.info, capabilities, livingLibraryRestricted } : null,
  }
}

const arrival: LivingArrival = {
  id: "radarr:movie:603",
  kind: "movie",
  title: "The Matrix",
  seriesTitle: null,
  seasonNumber: null,
  episodeNumber: null,
  tmdbId: 603,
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

function arrivals(truncated: boolean): LivingArrivalsResponse {
  const source = { enabled: true, available: true, stale: false, refreshedAt: null, error: null }
  return { available: true, items: [arrival], refreshedAt: null, sources: { radarr: { ...source, truncated }, sonarr: { ...source, truncated: false } } }
}

function renderWith(ui: React.ReactNode, status: CompanionStatus, living?: LivingArrivalsResponse) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://app.test").pathname
    const body = path === "/api/living/arrivals" ? living : path === "/api/companion/info" ? status : {}
    return new Response(JSON.stringify(body ?? {}), { status: 200, headers: { "Content-Type": "application/json" } })
  }))
  const client = testQueryClient()
  client.setQueryData(queryKeys.status, appStatus({ authenticated: true, serverUrl: "http://jellyfin.test", userId: "user" }))
  client.setQueryData(queryKeys.companion, status)
  if (living) client.setQueryData(queryKeys.livingArrivals, living)
  render(<TestProviders client={client}>{ui}</TestProviders>)
  return client
}

describe("living library surfaces", () => {
  afterEach(() => vi.unstubAllGlobals())

  test("Companion settings does not ask a restricted account for a newer plugin", async () => {
    renderWith(<CompanionIntegration />, companion(["calendar", "seerr"], true))
    await screen.findByText("Connection")
    expect(screen.queryByText("Living library")).toBeNull()
  })

  test("Companion settings names the missing living library for an unrestricted account", async () => {
    renderWith(<CompanionIntegration />, companion(["calendar", "seerr"], false))
    expect(await screen.findByText("Living library")).toBeTruthy()
  })

  test("the arrivals popover says when a queue was truncated", async () => {
    renderWith(<ArrivalsIndicator />, companion(["calendar", "seerr", "living-library-v1"], false), arrivals(true))
    fireEvent.click(await screen.findByRole("button", { name: "Downloading · 1" }))
    expect(await screen.findByText("More downloads are queued than this list shows.")).toBeTruthy()
  })

  test("the arrivals popover has no truncation note for a complete queue", async () => {
    renderWith(<ArrivalsIndicator />, companion(["calendar", "seerr", "living-library-v1"], false), arrivals(false))
    fireEvent.click(await screen.findByRole("button", { name: "Downloading · 1" }))
    await screen.findByRole("list", { name: "Live arrivals" })
    expect(screen.queryByText("More downloads are queued than this list shows.")).toBeNull()
  })

  test("cached arrivals disappear when the Companion stops advertising the living library", async () => {
    const client = renderWith(<ArrivalsIndicator />, companion(["calendar", "seerr", "living-library-v1"], false), arrivals(false))
    await screen.findByRole("button", { name: "Downloading · 1" })
    await act(async () => {
      client.setQueryData(queryKeys.companion, companion(["calendar", "seerr"], false))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    await waitFor(() => expect(screen.queryByRole("button", { name: "Downloading · 1" })).toBeNull())
  })
})
