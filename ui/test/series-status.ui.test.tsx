import { act, cleanup, render, screen } from "@testing-library/react"
import { readFileSync } from "node:fs"
import { Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AppearanceSync } from "@/components/AppearanceSync"
import { MediaCard } from "@/components/MediaCard"
import type { ItemDetail, SeerrMediaDetail, SeerrStatusInfo } from "@/lib/api"
import type { LivingEpisode, LivingSeriesResponse } from "@/lib/api/wire.gen"
import { queryKeys } from "@/lib/query-client"
import { DEFAULT_VIEWING, ViewingContext } from "@/lib/viewing"
import ItemDetailRoute from "@/routes/ItemDetail"
import { companionWithSeerr, itemDetail, itemSummary, requireElement } from "./support/fixtures"
import { clientSettingsFixture } from "./support/settings"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"

const TMDB = 1396
const TVDB = 81189
const NOW = new Date(2026, 11, 28, 12, 0, 0)

const seerrStatus: SeerrStatusInfo = {
  linked: true,
  mapped: true,
  instance: { movie4kEnabled: false, series4kEnabled: false, partialRequestsEnabled: true },
  user: null,
  capabilities: null,
  quota: null,
}

function seerrMedia(overrides: Partial<SeerrMediaDetail>): SeerrMediaDetail {
  return {
    mediaType: "tv", tmdbId: TMDB, title: "Series", year: null, overview: null, posterPath: null, backdropPath: null,
    voteAverage: null, status: "available", status4k: "unknown", libraryItemId: null, runtimeMinutes: null, genres: [],
    seasons: [], tagline: null, originalTitle: null, voteCount: null, releaseDate: null, firstAirDate: null,
    lastAirDate: null, productionStatus: null, inProduction: false, seriesType: null, numberOfSeasons: null,
    numberOfEpisodes: null, originalLanguage: null, homepage: null, externalLinks: [], budget: null, revenue: null,
    studios: [], networks: [], productionCountries: [], spokenLanguages: [], cast: [], trailer: null, releaseDates: [],
    contentRatings: [], nextEpisode: null,
    ...overrides,
  }
}

function upcoming(episodeNumber: number, airDate: Date): LivingEpisode {
  return {
    seasonNumber: 2, episodeNumber, title: "Secret title", overview: null, airDate: null, airDateUtc: airDate.toISOString(),
    monitored: false, hasFile: false, state: "unmonitored", arrival: null,
  }
}

function sonarr(episodes: LivingEpisode[]): LivingSeriesResponse {
  return {
    tracked: true, tmdbId: TMDB, tvdbId: TVDB, seriesStatus: "continuing", nextAiringUtc: null, refreshedAt: null,
    seasons: [{
      seasonNumber: 2, monitored: false, episodeCount: episodes.length, availableCount: 0, downloadingCount: 0,
      missingCount: 0, upcomingCount: 0, nextAirDateUtc: null, episodes,
    }],
  }
}

function renderSeries({ item, companion, living, media }: {
  item?: Partial<ItemDetail>
  companion?: string[]
  living?: LivingSeriesResponse
  media?: SeerrMediaDetail
}) {
  const client = testQueryClient()
  const base = companionWithSeerr()
  client.setQueryData(queryKeys.companion, {
    ...base,
    available: Boolean(companion),
    compatible: Boolean(companion),
    info: companion && base.info ? { ...base.info, capabilities: companion } : null,
  })
  client.setQueryData(queryKeys.item("series"), itemDetail({
    id: "series", kind: "Series", name: "Series", year: 2019,
    providerIds: { tmdb: String(TMDB), tvdb: String(TVDB), imdb: null }, ...item,
  }))
  if (companion) client.setQueryData(queryKeys.seerrStatus, seerrStatus)
  if (living) client.setQueryData(queryKeys.livingSeries(TVDB, TMDB), living)
  if (media) client.setQueryData(queryKeys.seerrMedia("tv", TMDB), media)
  render(
    <TestProviders client={client} initialEntries={["/item/series"]}>
      <ViewingContext value={DEFAULT_VIEWING}>
        <Routes><Route path="/item/:id" element={<ItemDetailRoute />} /></Routes>
      </ViewingContext>
    </TestProviders>,
  )
  return client
}

const hero = () => screen.getByTestId("detail-hero-layout").textContent
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(20) })

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("series page", () => {
  test("shows Jellyfin's status without the Companion and claims nothing about airing", () => {
    renderSeries({ item: { seriesStatus: "Ended" } })
    expect(hero()).toContain("2019/Ended")
    expect(hero()).not.toContain("Next airing")
  })

  test("holds Ended back until Seerr answers, then shows Cancelled", async () => {
    const client = renderSeries({ item: { seriesStatus: "Ended" }, companion: ["seerr"] })
    await settle()
    expect(hero()).not.toContain("Ended")
    act(() => { client.setQueryData(queryKeys.seerrMedia("tv", TMDB), seerrMedia({ productionStatus: "Canceled" })) })
    await settle()
    expect(hero()).toContain("Cancelled")
    expect(hero()).not.toContain("Ended")
  })

  test("falls back to Ended when Seerr fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/api/seerr/media") ? new Response("{}", { status: 502 }) : new Promise<Response>(() => {})))
    renderSeries({ item: { seriesStatus: "Ended" }, companion: ["seerr"] })
    await settle()
    expect(hero()).toContain("Ended")
  })

  test("shows Continuing while Seerr is still loading", () => {
    renderSeries({ item: { seriesStatus: "Continuing" }, companion: ["seerr"] })
    expect(hero()).toContain("Continuing")
  })

  test("shows Sonarr's next episode in local time and moves on once it airs", () => {
    renderSeries({
      companion: ["living-library-v1"],
      living: sonarr([upcoming(5, new Date(2026, 11, 28, 12, 2, 30)), upcoming(6, new Date(2027, 0, 4, 21, 0))]),
    })
    expect(hero()).toContain("Continuing/Next airing: S2E5 · December 28, 2026 · 12:02")
    expect(hero()).not.toContain("Secret title")
    act(() => { vi.advanceTimersByTime(150_000) })
    expect(hero()).toContain("Next airing: S2E6 · January 4, 2027 · 21:00")
  })

  test("shows Seerr's air day without a time", () => {
    renderSeries({
      companion: ["seerr"],
      media: seerrMedia({
        productionStatus: "Returning Series",
        nextEpisode: { name: "Secret title", airDate: "2026-12-28", seasonNumber: 3, episodeNumber: 1 },
      }),
    })
    expect(hero()).toContain("Next airing: S3E1 · December 28, 2026")
    expect(hero()).not.toContain("December 28, 2026 ·")
    expect(hero()).not.toContain("Secret title")
  })
})

describe("cards", () => {
  function statusRules() {
    const css = readFileSync("src/app.css", "utf8")
    const rules = [...css.matchAll(/[^{}]*\{[^{}]*\}/g)]
      .map((match) => match[0])
      .filter((block) => block.includes("card-series-status"))
    expect(rules.length).toBeGreaterThan(0)
    const style = document.createElement("style")
    style.textContent = rules.join("\n")
    return style
  }

  function renderCard(item: Parameters<typeof itemSummary>[0], showSeriesStatus: boolean, sonarrStatus?: string, nextAiring?: Date) {
    const client = testQueryClient()
    if (sonarrStatus) {
      const base = companionWithSeerr()
      client.setQueryData(queryKeys.companion, {
        ...base, info: base.info && { ...base.info, capabilities: ["living-series-statuses-v1"] },
      })
      client.setQueryData(queryKeys.livingSeriesStatuses, { items: [{ libraryItemId: "s", status: sonarrStatus, nextAiringUtc: nextAiring?.toISOString() ?? null }] })
    }
    const settings = clientSettingsFixture()
    client.setQueryData(queryKeys.settings, { ...settings, appearance: { ...settings.appearance, showSeriesStatus } })
    document.head.append(statusRules())
    render(<TestProviders client={client}><AppearanceSync /><MediaCard item={itemSummary(item)} /></TestProviders>)
  }

  afterEach(() => {
    document.head.replaceChildren()
    delete document.documentElement.dataset.seriesStatus
  })

  const series = { id: "s", kind: "Series", name: "Severance", childCount: 2 }
  const statusDisplayOf = (text: string) => {
    const label = requireElement(screen.getByText(text), text)
    return getComputedStyle(requireElement(label.closest(".card-series-status"), "status wrapper")).display
  }
  const displayOf = (text: string) => getComputedStyle(requireElement(screen.getByText(text), text)).display

  test.each(["Continuing", "Ended"])("a series card says %s beside its seasons", (seriesStatus) => {
    renderCard({ ...series, seriesStatus }, true)
    expect(statusDisplayOf(seriesStatus)).toBe("inline-flex")
    expect(screen.getByText("2 seasons")).toBeTruthy()
  })

  test("Sonarr's status replaces an outdated one from Jellyfin", () => {
    renderCard({ ...series, seriesStatus: "Ended" }, true, "continuing")
    expect(statusDisplayOf("Continuing")).toBe("inline-flex")
    expect(screen.queryByText("Ended")).toBeNull()
  })

  test("a known next airing replaces Continuing with its local date", () => {
    renderCard({ ...series, seriesStatus: "Continuing" }, true, "continuing", new Date(2027, 1, 24, 0, 30))
    expect(statusDisplayOf("Feb 24")).toBe("inline-flex")
    expect(screen.getByText("Next airing: February 24, 2027")).toBeTruthy()
    expect(screen.queryByText("Continuing")).toBeNull()
  })

  test("an airing that has passed or belongs to an ended series leaves the status", () => {
    renderCard({ ...series, seriesStatus: "Continuing" }, true, "continuing", NOW)
    expect(statusDisplayOf("Continuing")).toBe("inline-flex")
    cleanup()
    renderCard({ ...series, seriesStatus: "Continuing" }, true, "ended", new Date(2027, 1, 24))
    expect(statusDisplayOf("Ended")).toBe("inline-flex")
  })

  test("a series Sonarr calls upcoming is not shown as Continuing", () => {
    renderCard({ ...series, seriesStatus: "Continuing" }, true, "upcoming")
    expect(document.querySelector(".card-series-status")).toBeNull()
  })

  test("the setting hides the status and keeps the seasons", () => {
    renderCard({ ...series, seriesStatus: "Ended" }, false)
    expect(statusDisplayOf("Ended")).toBe("none")
    expect(displayOf("2 seasons")).not.toBe("none")
  })

  test("the settings preview shows the status while the saved setting still hides it", () => {
    renderCard({ ...series, seriesStatus: "Ended" }, false)
    requireElement(screen.getByRole("article").parentElement, "card parent").dataset.seriesStatus = "true"
    expect(statusDisplayOf("Ended")).toBe("inline-flex")
  })

  test.each([
    { ...series, seriesStatus: "Unreleased" },
    series,
    { id: "m", kind: "Movie", name: "Film", year: 1999, seriesStatus: "Ended" },
  ])("no status on $kind $seriesStatus", (item) => {
    renderCard(item, true)
    expect(document.querySelector(".card-series-status")).toBeNull()
  })
})
