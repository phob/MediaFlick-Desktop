import { render, screen, within } from "@testing-library/react"
import { Route, Routes } from "react-router-dom"
import { afterEach, expect, test, vi } from "vitest"
import { api, type CompanionStatus } from "@/lib/api"
import type { CompanionUpdate, FeatureStatus } from "@/lib/api/wire.gen"
import Settings from "@/routes/Settings"
import { queryKeys } from "@/lib/query-client"
import { appStatus, companionWithSeerr, noCompanion } from "./support/fixtures"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"

afterEach(() => vi.restoreAllMocks())

const PAGE = "/settings/integrations/companion"

function renderSettings(
  companion: CompanionStatus,
  { update = { state: "current" }, administrator = false, path = PAGE }: { update?: CompanionUpdate; administrator?: boolean; path?: string } = {},
) {
  const client = testQueryClient()
  client.setQueryData(queryKeys.status, appStatus({ authenticated: true, userId: "account-1", administrator }))
  vi.spyOn(api.companion, "info").mockResolvedValue(companion)
  const updateCheck = vi.spyOn(api.companion, "update").mockResolvedValue(update)
  vi.spyOn(api.seerr, "status").mockResolvedValue({ linked: true, mapped: true, user: null } as never)
  render(<TestProviders client={client} initialEntries={[path]}>
    <Routes><Route path="/settings/*" element={<Settings />} /></Routes>
  </TestProviders>)
  return updateCheck
}

const features: FeatureStatus[] = [
  { feature: "seerr-future-seasons-v1", state: { kind: "needsService", services: [["seerr"], ["sonarr"]] } },
  { feature: "calendar", state: { kind: "needsService", services: [["sonarr", "radarr"]] } },
  { feature: "living-library-v1", state: { kind: "notForAccount" } },
  { feature: "seerr", state: { kind: "available" } },
  { feature: "seerr-discovery-v6", state: { kind: "needsCompanion", version: "0.3.0" } },
]
const installed = (overrides: Partial<CompanionStatus> = {}): CompanionStatus => ({ ...companionWithSeerr(), features, ...overrides })
const tooOld = installed({ compatible: false, tooOld: true })
const row = async (name: string) => (await screen.findByRole("heading", { name })).closest<HTMLElement>(".settings-row")!
const menuEntry = () => screen.getByRole("link", { name: "MediaFlick Companion" })

test("a server older than Jellyfin 12 says the Companion needs Jellyfin 12.0.0", async () => {
  const updateCheck = renderSettings(noCompanion({ serverTooOld: { version: "10.11.11", minimum: "12.0.0" } }))
  expect(await screen.findByText(
    "Needs Jellyfin 12.0.0 or newer. This server runs Jellyfin 10.11.11.",
  )).toBeTruthy()
  expect(screen.queryByText(/was not found/)).toBeNull()
  expect(updateCheck).not.toHaveBeenCalled()
})

test("a supported server without the plugin keeps the not-found text", async () => {
  renderSettings(noCompanion())
  expect(await screen.findByText("Not found on this server.")).toBeTruthy()
})

test.each([
  [true, "Version 0.3.0 is available. Update it in Jellyfin's dashboard."],
  [false, "Version 0.3.0 is available. Ask your administrator to update it."],
])("a new Companion is announced to everyone (administrator: %s)", async (administrator, text) => {
  renderSettings(installed(), { administrator, update: { state: "available", version: "0.3.0" } })
  expect(await screen.findByText(text)).toBeTruthy()
  const version = await row("Version 0.2.3")
  expect(within(version).queryAllByRole("link", { name: "Companion install guide" })).toHaveLength(administrator ? 1 : 0)
  expect(menuEntry().getAttribute("aria-description")).toBe(text)
  expect(menuEntry().querySelector(".settings-nav-dot")).toBeTruthy()
  expect(screen.queryByText("up to date")).toBeNull()
})

test("only a finished check calls the Companion up to date", async () => {
  renderSettings(installed())
  expect(await within(await row("Version 0.2.3")).findByText("up to date")).toBeTruthy()
  expect(menuEntry().querySelector(".settings-nav-dot")).toBeNull()
})

test("a check without an answer says nothing", async () => {
  const updateCheck = renderSettings(installed(), { update: { state: "unknown" } })
  const version = await row("Version 0.2.3")
  await vi.waitFor(() => expect(updateCheck).toHaveBeenCalled())
  expect(version.textContent).toBe("Version 0.2.3")
  expect(menuEntry().querySelector(".settings-nav-dot")).toBeNull()
})

test("every feature says what it needs, in the page's order", async () => {
  renderSettings(installed())
  await screen.findByText("Features")
  const card = screen.getByText("Features").closest<HTMLElement>("[data-slot=card]")!
  expect([...card.querySelectorAll(".settings-row")].map((entry) => entry.textContent)).toEqual([
    "Release calendarneeds Sonarr or Radarr",
    "Living librarynot available for your account",
    "Discover and requestsavailable",
    "Recommendations and themesneeds Companion 0.3.0",
    "Future seasonsneeds Seerr and Sonarr",
  ])
})

test("a Companion below the minimum asks for the update and shows nothing else", async () => {
  renderSettings(tooOld, { update: { state: "available", version: "0.3.0" } })
  expect(await screen.findByText("Too old for this app. Ask your administrator to update it.")).toBeTruthy()
  expect(menuEntry().querySelector(".settings-nav-dot")).toBeTruthy()
  expect(screen.queryByText("Features")).toBeNull()
  expect(screen.queryByText("Services")).toBeNull()
})

test("a Companion with unknown features asks for a newer MediaFlick", async () => {
  renderSettings(installed({ newerThanApp: true }))
  expect(await screen.findByText(
    "This Companion has features your app does not know yet. Update MediaFlick to use them.",
  )).toBeTruthy()
})

test("AI settings name the Companion that recommendations need", async () => {
  vi.spyOn(api.ai, "settings").mockResolvedValue({
    activeProvider: null,
    providers: [{ kind: "anthropic", configured: false, hasKey: false, model: "", baseUrl: null, webSearch: false, supportsWebSearch: false }],
  } as never)
  renderSettings(installed(), { path: "/settings/integrations/ai" })
  expect(await screen.findByText("Needs MediaFlick Companion 0.3.0 or newer. This server has 0.2.3.")).toBeTruthy()
})
