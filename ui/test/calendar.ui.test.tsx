import { fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import { api, type CalendarEntry, type ReleaseCalendar } from "@/lib/api"
import type { FeatureState } from "@/lib/api/wire.gen"
import { localDate } from "@/lib/local-date"
import Calendar from "@/routes/Calendar"
import { companionWithSeerr } from "./support/fixtures"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"

afterEach(() => vi.restoreAllMocks())

const LIMITED = "Your account is limited, so only upcoming episodes from your libraries appear here."
const NOTHING_FOUND = "Try another month or more release types."

const episode: CalendarEntry = {
  kind: "episode",
  date: localDate(),
  dateKind: "air",
  title: "Sleepytime",
  seriesTitle: "Bluey",
  season: 2,
  episode: 26,
  tmdbId: null,
  tvdbId: null,
  monitored: true,
  hasFile: false,
  libraryItemId: null,
}

function renderCalendar(state: FeatureState, entries: CalendarEntry[] = []) {
  const calendar: ReleaseCalendar = { entries, refreshedAt: null, sources: {}, windowStart: "", windowEnd: "", provider: "metadata" }
  vi.spyOn(api, "calendar").mockResolvedValue(calendar)
  vi.spyOn(api.companion, "info").mockResolvedValue({ ...companionWithSeerr(), features: [{ feature: "calendar", state }] })
  vi.spyOn(api.seerr, "status").mockResolvedValue({ linked: false } as never)
  render(<TestProviders client={testQueryClient()} initialEntries={["/calendar"]}><Calendar /></TestProviders>)
}

test("an empty calendar tells a limited account why, without an error", async () => {
  renderCalendar({ kind: "notForAccount" })
  expect(await screen.findByText(LIMITED)).toBeTruthy()
  expect(screen.queryByText(NOTHING_FOUND)).toBeNull()
  expect(screen.queryByRole("alert")).toBeNull()
})

test("an empty calendar asks an unrestricted account for another month", async () => {
  renderCalendar({ kind: "available" })
  expect(await screen.findByText(NOTHING_FOUND)).toBeTruthy()
  expect(screen.queryByText(LIMITED)).toBeNull()
})

test("a limited account that hides its episodes is asked for more release types", async () => {
  renderCalendar({ kind: "notForAccount" }, [episode])
  await screen.findByText("Bluey · S02E26")
  fireEvent.click(screen.getByRole("button", { name: "Episodes" }))
  expect(await screen.findByText(NOTHING_FOUND)).toBeTruthy()
  expect(screen.queryByText(LIMITED)).toBeNull()
})

test("a limited account still sees the episodes Jellyfin lists for it", async () => {
  renderCalendar({ kind: "notForAccount" }, [episode])
  expect(await screen.findByText("Bluey · S02E26")).toBeTruthy()
  expect(screen.queryByText(LIMITED)).toBeNull()
})
