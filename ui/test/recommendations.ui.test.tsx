import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { useLocation } from "react-router-dom"
import { Toaster } from "sonner"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { SimilarTitles } from "@/components/detail/SimilarTitles"
import { api, ApiError, type DiscoveryTitle } from "@/lib/api"
import { queryKeys } from "@/lib/query-client"
import Discover from "@/routes/Discover"
import ClaudeSettings from "@/routes/settings/ClaudeSettings"
import { appStatus, companionWithSeerr, itemDetail, itemSummary } from "./support/fixtures"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"

function title(tmdbId: number, name: string, overrides: Partial<DiscoveryTitle> = {}): DiscoveryTitle {
  return {
    mediaType: "movie",
    tmdbId,
    title: name,
    originalTitle: name,
    year: 1989,
    overview: null,
    posterPath: null,
    backdropPath: null,
    voteAverage: null,
    status: "unknown",
    status4k: "unknown",
    activity: null,
    activity4k: null,
    libraryItemId: null,
    ...overrides,
  }
}

function client(configured: boolean) {
  const queries = testQueryClient()
  const companion = companionWithSeerr()
  companion.info?.capabilities.push("seerr-discovery-v2", "seerr-discovery-v4", "seerr-discovery-v5", "seerr-discovery-v6")
  queries.setQueryData(queryKeys.status, appStatus({ authenticated: true, userId: "u" }))
  queries.setQueryData(queryKeys.companion, companion)
  queries.setQueryData(queryKeys.seerrStatus, { linked: true, mapped: true, capabilities: null })
  queries.setQueryData(queryKeys.discoveryClaude, { configured })
  return queries
}

function LocationProbe() {
  const location = useLocation()
  return <output aria-label="Location">{location.pathname + location.search}</output>
}

const rail = async (name: string) => (await screen.findAllByRole("region", { name }))[0]

function openDiscover(configured: boolean, entry = "/discover") {
  return render(
    <TestProviders client={client(configured)} initialEntries={[entry]}>
      <Discover />
      <LocationProbe />
      <Toaster />
    </TestProviders>,
  )
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(api.discovery, "forYou").mockResolvedValue({
    rows: [
      { reason: "picked", because: null, titles: [title(1, "Cocoon"), title(2, "Explorers")] },
      { reason: "liked", because: "The Abyss", titles: [title(3, "Leviathan")] },
      { reason: "watched", because: "Innerspace", titles: [title(4, "Enemy Mine")] },
    ],
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test("Discover opens on For you and says why each row is there", async () => {
  openDiscover(false)

  expect(await rail("Picked for you")).toBeTruthy()
  expect((await rail("Because you liked The Abyss")).textContent).toContain("Leviathan")
  expect((await rail("Because you watched Innerspace")).textContent).toContain("Enemy Mine")
  expect(screen.getByRole("tab", { name: "For you" }).getAttribute("aria-selected")).toBe("true")
  expect(screen.queryByRole("button", { name: "Ask Claude" })).toBeNull()
})

test("Not for me hides a title, and Undo brings it back", async () => {
  const dismiss = vi.spyOn(api.discovery, "dismiss").mockImplementation(async (_type, _id, dismissed) => ({ dismissed }))
  openDiscover(false)

  fireEvent.click(await screen.findByRole("button", { name: "Not for me: Cocoon" }))
  await waitFor(() => expect(screen.queryByText("Cocoon")).toBeNull())
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }))

  expect((await screen.findAllByText("Cocoon")).length).toBeGreaterThan(0)
  expect(dismiss.mock.calls).toEqual([["movie", 1, true], ["movie", 1, false]])
})

test("a title that could not be hidden stays", async () => {
  vi.spyOn(api.discovery, "dismiss").mockRejectedValue(new ApiError("could not save discovery settings", 500))
  openDiscover(false)

  fireEvent.click(await screen.findByRole("button", { name: "Not for me: Cocoon" }))

  await screen.findByText("could not save discovery settings")
  expect(screen.getByRole("button", { name: "Not for me: Cocoon" })).toBeTruthy()
})

test("a follow-up sends the whole conversation and what was already suggested", async () => {
  const ask = vi.spyOn(api.discovery, "ask")
    .mockResolvedValueOnce({ titles: [{ ...title(1, "Cocoon", { year: 1985 }), reason: "Warm and gentle." }] })
    .mockResolvedValueOnce({ titles: [{ ...title(2, "Explorers"), reason: "All wonder." }] })
  openDiscover(true)

  fireEvent.change(screen.getByRole("textbox", { name: "Search Seerr" }), { target: { value: "cozy 80s" } })
  await waitFor(() => expect(screen.getByLabelText("Location").textContent).toBe("/discover?q=cozy+80s"))
  fireEvent.change(screen.getByRole("textbox", { name: "Search Seerr" }), { target: { value: "cozy 80s sci-fi" } })
  fireEvent.click(screen.getByRole("button", { name: "Ask Claude" }))
  expect(await screen.findByText("Warm and gentle.")).toBeTruthy()
  expect(screen.getByLabelText("Location").textContent).toBe("/discover?view=ask")
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Search Seerr" }).value).toBe("")
  expect(ask).toHaveBeenCalledTimes(1)

  fireEvent.change(screen.getByRole("textbox", { name: "Change these suggestions" }), { target: { value: "less sad" } })
  fireEvent.click(screen.getByRole("button", { name: "Change" }))
  expect(await screen.findByText("All wonder.")).toBeTruthy()

  expect(ask.mock.calls.map(([prompts, previous]) => [prompts, previous])).toEqual([
    [["cozy 80s sci-fi"], []],
    [["cozy 80s sci-fi", "less sad"], ["Cocoon (1985)"]],
  ])
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(await screen.findByRole("tab", { name: "For you" })).toBeTruthy()
})

test("a question asked before the live search picks it up is not searched afterwards", async () => {
  vi.spyOn(api.discovery, "ask").mockResolvedValue({ titles: [{ ...title(1, "Cocoon"), reason: "Warm and gentle." }] })
  openDiscover(true)

  fireEvent.change(screen.getByRole("textbox", { name: "Search Seerr" }), { target: { value: "cozy 80s sci-fi" } })
  fireEvent.click(screen.getByRole("button", { name: "Ask Claude" }))
  expect(await screen.findByText("Warm and gentle.")).toBeTruthy()
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(screen.getByLabelText("Location").textContent).toBe("/discover?view=ask")
})

test("reopening the remembered page never asks Claude again on its own", async () => {
  const ask = vi.spyOn(api.discovery, "ask")
  openDiscover(true, "/discover?view=ask")

  expect(await rail("Picked for you")).toBeTruthy()
  expect(ask).not.toHaveBeenCalled()
})

test("More like this mixes requestable and owned titles, and a theme replaces them", async () => {
  const queries = client(false)
  queries.setQueryData(queryKeys.similar("abyss"), {
    items: [
      itemSummary({ id: "sphere", kind: "Movie", name: "Sphere" }),
      itemSummary({ id: "leviathan", kind: "Movie", name: "Leviathan" }),
    ],
  })
  vi.spyOn(api.discovery, "related").mockResolvedValue({
    titles: [title(3, "Leviathan", { libraryItemId: "leviathan" }), title(5, "DeepStar Six")],
  })
  vi.spyOn(api.seerr, "media").mockResolvedValue({
    keywords: [...Array.from({ length: 13 }, (_, index) => ({ id: index + 1, name: `theme ${index + 1}` })), { id: 14785, name: "underwater" }],
  } as never)
  const discover = vi.spyOn(api.seerr, "discover").mockResolvedValue({
    page: 1, totalPages: 1, totalResults: 2, results: [title(2756, "The Abyss"), title(6, "Splash")],
  })
  render(
    <TestProviders client={queries}>
      <SimilarTitles
        item={itemDetail({ id: "abyss", kind: "Movie", name: "The Abyss", providerIds: { tmdb: "2756", imdb: null, tvdb: null } })}
      />
    </TestProviders>,
  )

  const more = await rail("More like this")
  await waitFor(() => expect(more.textContent).toContain("DeepStar Six"))
  expect(more.textContent).toContain("Sphere")
  expect(within(more).getAllByRole("link", { name: "Open details for Leviathan" })).toHaveLength(1)
  expect(within(more).getAllByRole("link").some((link) => link.getAttribute("href") === "/discover/movie/3")).toBe(false)

  fireEvent.click(await screen.findByRole("button", { name: "underwater" }))
  await waitFor(() => expect(more.textContent).toContain("Splash"))
  expect(more.textContent).not.toContain("DeepStar Six")
  expect(more.textContent).not.toContain("The Abyss")
  expect(discover.mock.calls[0]?.slice(0, 2)).toEqual(["movies", { keyword: { id: 14785, name: "underwater" } }])
  expect(screen.getByRole("link", { name: "All" }).getAttribute("href"))
    .toBe("/discover?row=movies&keyword=14785&keywordName=underwater")
})

test("a rejected Claude key stays in the field with the reason, and a saved one can be removed", async () => {
  const save = vi.spyOn(api.discovery, "saveClaudeKey")
    .mockRejectedValueOnce(new ApiError("Claude did not accept this key.", 400))
    .mockResolvedValueOnce({ configured: true })
  const remove = vi.spyOn(api.discovery, "removeClaudeKey").mockResolvedValue({ configured: false })
  render(<TestProviders client={client(false)}><ClaudeSettings /></TestProviders>)
  const field = () => screen.getByLabelText<HTMLInputElement>("Claude API key")

  fireEvent.change(field(), { target: { value: " sk-ant-test " } })
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  expect((await screen.findByRole("alert")).textContent).toBe("Claude did not accept this key.")
  expect(field().type).toBe("password")

  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(field().placeholder).toBe("Saved"))
  expect(field().value).toBe("")
  expect(save.mock.calls).toEqual([["sk-ant-test"], ["sk-ant-test"]])

  fireEvent.click(screen.getByRole("button", { name: "Remove" }))
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(remove).toHaveBeenCalledTimes(1))
})
