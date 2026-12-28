import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { Route, Routes, useLocation } from "react-router-dom"
import { toast, Toaster } from "sonner"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { SimilarTitles } from "@/components/detail/SimilarTitles"
import SettingsDraftGuard from "@/components/SettingsDraftGuard"
import {
  api,
  ApiError,
  type AiSettingsView,
  type AskTitle,
  type DiscoveryDetail,
  type DiscoveryTitle,
} from "@/lib/api"
import { queryKeys, removeAccountQueryData } from "@/lib/query-client"
import {
  installDiscoveryDetail,
  useDiscoveryProgressBridge,
} from "@/lib/discovery-queries"
import { getDiscoveryDraft, setDiscoveryDraft } from "@/lib/discovery-state"
import Discover from "@/routes/Discover"
import DiscoveryPage from "@/routes/DiscoveryPage"
import Settings from "@/routes/Settings"
import AiSettings from "@/routes/settings/AiSettings"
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
    voteCount: null,
    status: "unknown",
    status4k: "unknown",
    activity: null,
    activity4k: null,
    libraryItemId: null,
    played: false,
    ...overrides,
  }
}

function aiView(configured: boolean): AiSettingsView {
  return {
    configured,
    activeProvider: configured ? "anthropic" : null,
    providers: [
      {
        kind: "anthropic",
        configured,
        hasKey: configured,
        model: "claude-opus-5-6",
        baseUrl: null,
        webSearch: true,
        supportsWebSearch: true,
      },
      {
        kind: "openai",
        configured: false,
        hasKey: false,
        model: "gpt-5",
        baseUrl: null,
        webSearch: true,
        supportsWebSearch: true,
      },
      {
        kind: "openrouter",
        configured: false,
        hasKey: false,
        model: "anthropic/claude-sonnet-4.5",
        baseUrl: null,
        webSearch: true,
        supportsWebSearch: true,
      },
      {
        kind: "gemini",
        configured: false,
        hasKey: false,
        model: "gemini-2.5-pro",
        baseUrl: null,
        webSearch: false,
        supportsWebSearch: false,
      },
      {
        kind: "custom",
        configured: false,
        hasKey: false,
        model: "",
        baseUrl: "http://localhost:11434/v1",
        webSearch: false,
        supportsWebSearch: false,
      },
    ],
  }
}

function makeDetail(id: string, titles: AskTitle[], overrides: Partial<DiscoveryDetail> = {}): DiscoveryDetail {
  return {
    canUndo: false,
    activeRun: null,
    discovery: {
      id,
      name: "Cozy 80s sci-fi",
      prompts: ["cozy 80s sci-fi underwater"],
      scope: "all",
      usedWebSearch: true,
      usedTaste: false,
      webSearchNote: null,
      seedTitle: null,
      brief: null,
      titles,
      sources: [{ title: "Deep Sea Film List", url: "https://example.com/deep" }],
      saved: false,
      createdAt: 100,
      updatedAt: 100,
    },
    ...overrides,
  }
}

function client(configured: boolean) {
  const queries = testQueryClient()
  const companion = companionWithSeerr()
  companion.info?.capabilities.push(
    "seerr-discovery-v2",
    "seerr-discovery-v4",
    "seerr-discovery-v5",
    "seerr-discovery-v6",
  )
  queries.setQueryData(queryKeys.status, appStatus({ authenticated: true, userId: "u" }))
  queries.setQueryData(queryKeys.companion, companion)
  queries.setQueryData(queryKeys.seerrStatus, { linked: true, mapped: true, capabilities: null })
  queries.setQueryData(queryKeys.aiSettings, aiView(configured))
  return queries
}

function LocationProbe() {
  const location = useLocation()
  return <output aria-label="Location">{location.pathname + location.search}</output>
}

const rail = async (name: string) => (await screen.findAllByRole("region", { name }))[0]

function openDiscover(configured: boolean, entry = "/discover") {
  const queries = client(configured)
  return render(
    <TestProviders client={queries} initialEntries={[entry]}>
      <Routes>
        <Route path="/discover" element={<Discover />} />
        <Route path="/discover/d/:id" element={<DiscoveryPage />} />
      </Routes>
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
  vi.spyOn(api.discovery, "list").mockResolvedValue({ items: [], activeRun: null })
})

afterEach(() => {
  toast.dismiss()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test("Discover opens on For you and offers a dedicated Ask tab without cluttering title search", async () => {
  openDiscover(false)

  expect(await rail("Picked for you")).toBeTruthy()
  expect((await rail("Because you liked The Abyss")).textContent).toContain("Leviathan")
  expect(screen.getByRole("tab", { name: "For you" }).getAttribute("aria-selected")).toBe("true")
  expect(screen.getByRole("tab", { name: "Ask" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Ask Claude" })).toBeNull()
})

test("Ask tab unmounts title search and starts a saved discovery on Enter", async () => {
  const detail = makeDetail("disc-1", [
    { ...title(1, "Cocoon", { year: 1985, voteAverage: 7.4, voteCount: 1200 }), reason: "Warm and gentle.", fit: 5 },
  ])
  const start = vi.spyOn(api.discovery, "start").mockResolvedValue(detail)
  const get = vi.spyOn(api.discovery, "get").mockResolvedValue(detail)
  const search = vi.spyOn(api.seerr, "search")

  openDiscover(true, "/discover?row=ask")

  expect(screen.queryByRole("textbox", { name: "Search Seerr" })).toBeNull()
  const composer = await screen.findByRole("textbox", { name: "Describe what you want to watch" })
  fireEvent.change(composer, { target: { value: "cozy 80s sci-fi underwater" } })
  fireEvent.keyDown(composer, { key: "Enter" })

  await waitFor(() => expect(screen.getByLabelText("Location").textContent).toBe("/discover/d/disc-1"))
  expect(await screen.findByText("Warm and gentle.")).toBeTruthy()
  expect(start).toHaveBeenCalledWith({
    prompt: "cozy 80s sci-fi underwater",
    scope: "all",
    webSearch: true,
    useTaste: false,
    seedTitle: null,
  })
  expect(search).not.toHaveBeenCalled()
  expect(get).not.toHaveBeenCalled()
})

test("Discovery page filters, sorts, reveals sources, refines and undoes cleanly", async () => {
  const initial = makeDetail("disc-2", [
    { ...title(1, "Low Rated", { year: 1984, voteAverage: 5.5, voteCount: 500 }), reason: "Okay fit.", fit: 3 },
    { ...title(2, "Classic Gem", { year: 1989, voteAverage: 8.1, voteCount: 4000, libraryItemId: "lib-2" }), reason: "Great fit.", fit: 5 },
    { ...title(3, "Already Watched", { year: 1986, voteAverage: 8.8, voteCount: 3000, played: true }), reason: "Watched.", fit: 5 },
  ])
  const refined = makeDetail(
    "disc-2",
    [{ ...title(2, "Classic Gem", { year: 1989, voteAverage: 8.1, voteCount: 4000 }), reason: "Great fit.", fit: 5 }],
    { canUndo: true },
  )
  vi.spyOn(api.discovery, "get").mockResolvedValue(initial)
  const refine = vi.spyOn(api.discovery, "refine").mockResolvedValue(refined)
  const undo = vi.spyOn(api.discovery, "undo").mockResolvedValue(initial)

  openDiscover(true, "/discover/d/disc-2")

  expect((await screen.findAllByText("Classic Gem")).length).toBeGreaterThan(0)
  expect(screen.queryByText("Already Watched")).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Watched hidden" }))
  expect((await screen.findAllByText("Already Watched")).length).toBeGreaterThan(0)

  fireEvent.click(screen.getByRole("button", { name: "Sources (1)" }))
  expect(screen.getByRole("link", { name: "Deep Sea Film List" }).getAttribute("href")).toBe("https://example.com/deep")

  fireEvent.change(screen.getByRole("textbox", { name: "Refine this discovery" }), { target: { value: "less drama" } })
  fireEvent.click(screen.getByRole("button", { name: "Refine" }))
  await waitFor(() => expect(refine).toHaveBeenCalledWith("disc-2", { change: "less drama", webSearch: null }))
  expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: "Undo" }))
  await waitFor(() => expect(undo).toHaveBeenCalledWith("disc-2"))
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

test("More like this mixes requestable and owned titles, and themes replace them", async () => {
  const queries = client(true)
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
    keywords: [
      ...Array.from({ length: 13 }, (_, index) => ({ id: index + 1, name: `theme ${index + 1}` })),
      { id: 14785, name: "underwater" },
    ],
  } as never)
  const discover = vi.spyOn(api.seerr, "discover").mockResolvedValue({
    page: 1,
    totalPages: 1,
    totalResults: 2,
    results: [title(2756, "The Abyss"), title(6, "Splash")],
  })
  render(
    <TestProviders client={queries}>
      <SimilarTitles
        item={itemDetail({
          id: "abyss",
          kind: "Movie",
          name: "The Abyss",
          providerIds: { tmdb: "2756", imdb: null, tvdb: null },
        })}
      />
    </TestProviders>,
  )

  const more = await rail("More like this")
  await waitFor(() => expect(more.textContent).toContain("DeepStar Six"))
  expect(more.textContent).toContain("Sphere")
  expect(screen.getByRole("button", { name: "Like this, but…" })).toBeTruthy()
  expect(within(more).getAllByRole("link", { name: "Open details for Leviathan" })).toHaveLength(1)

  fireEvent.click(await screen.findByRole("button", { name: "underwater" }))
  await waitFor(() => expect(more.textContent).toContain("Splash"))
  expect(more.textContent).not.toContain("DeepStar Six")
  expect(discover.mock.calls[0]?.slice(0, 2)).toEqual(["movies", { keyword: { id: 14785, name: "underwater" } }])
})

test("AI settings loads models, keeps rejected keys with reason, saves and removes cleanly", async () => {
  const models = vi.spyOn(api.ai, "models").mockResolvedValue({
    models: [
      { id: "claude-opus-5-6", label: "Claude Opus 5.6", supportsWebSearch: true },
      { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", supportsWebSearch: true },
    ],
  })
  const save = vi.spyOn(api.ai, "save")
    .mockRejectedValueOnce(new ApiError("The provider did not accept this API key.", 400))
    .mockResolvedValueOnce(aiView(true))
  const remove = vi.spyOn(api.ai, "remove").mockResolvedValue(aiView(false))

  render(<TestProviders client={client(false)}><AiSettings /></TestProviders>)
  const keyField = () => screen.getByLabelText<HTMLInputElement>("API key")

  fireEvent.change(keyField(), { target: { value: " sk-ant-test " } })
  fireEvent.click(screen.getByRole("button", { name: "Load models" }))
  expect(await screen.findByRole("option", { name: /Claude Sonnet 5\.6/ })).toBeTruthy()
  fireEvent.click(screen.getByRole("option", { name: /Claude Sonnet 5\.6/ }))
  expect(screen.getByRole("listbox", { name: "Model" })).toBeTruthy()
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole("listbox", { name: "Model" })).toBeNull()
  fireEvent.focus(screen.getByLabelText("Model"))
  expect(screen.getByRole("listbox", { name: "Model" })).toBeTruthy()
  fireEvent.keyDown(document, { key: "Escape" })
  expect(screen.queryByRole("listbox", { name: "Model" })).toBeNull()
  expect(models).toHaveBeenCalledWith({ provider: "anthropic", apiKey: "sk-ant-test", baseUrl: null })

  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  expect((await screen.findByRole("alert")).textContent).toBe("The provider did not accept this API key.")
  expect(keyField().type).toBe("password")

  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(keyField().placeholder).toBe("Saved"))
  expect(save).toHaveBeenCalledTimes(2)

  fireEvent.click(screen.getByRole("button", { name: "Remove" }))
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(remove).toHaveBeenCalledWith("anthropic"))
})

test("Ask tab keeps saved discoveries visible when no AI provider is configured", async () => {
  vi.spyOn(api.discovery, "list").mockResolvedValue({
    items: [
      {
        id: "saved-1",
        name: "Cozy 80s Sci-Fi",
        prompt: "cozy 80s sci-fi",
        scope: "all",
        titleCount: 12,
        saved: true,
        artworkPaths: [],
        updatedAt: 200,
      },
    ],
    activeRun: null,
  })

  openDiscover(false, "/discover?row=ask")

  expect(await screen.findByRole("link", { name: "Set up AI" })).toBeTruthy()
  expect(await screen.findByRole("heading", { name: "Your discoveries" })).toBeTruthy()
  expect(await screen.findByText("Cozy 80s Sci-Fi")).toBeTruthy()
})

test("Discovery page sorts while streaming and ignores stale or superseded run events", async () => {
  const initial = makeDetail(
    "disc-live",
    [
      { ...title(1, "Lower Rated", { year: 1984, voteAverage: 6.2, voteCount: 500 }), reason: "Okay fit.", fit: 4 },
      { ...title(2, "Higher Rated", { year: 1989, voteAverage: 8.4, voteCount: 4000 }), reason: "Great fit.", fit: 5 },
    ],
    {
      activeRun: {
        discoveryId: "disc-live",
        runId: "run-2",
        sequence: 2,
        phase: "researching",
        statusQuery: null,
        checked: 2,
        confirmed: 2,
        error: null,
        webSearchNote: null,
      },
    },
  )
  vi.spyOn(api.discovery, "get").mockResolvedValue(initial)

  function Bridge() {
    useDiscoveryProgressBridge()
    return null
  }

  const queries = client(true)
  render(
    <TestProviders client={queries} initialEntries={["/discover/d/disc-live"]}>
      <Bridge />
      <Routes>
        <Route path="/discover/d/:id" element={<DiscoveryPage />} />
      </Routes>
    </TestProviders>,
  )

  const cardOrder = () =>
    screen
      .getAllByRole("button", { name: /^Not for me:/ })
      .map((button) => button.getAttribute("aria-label"))

  await waitFor(() => expect(cardOrder()).toEqual([
    "Not for me: Higher Rated",
    "Not for me: Lower Rated",
  ]))

  const dispatchProgress = (payload: Record<string, unknown>) => {
    window.dispatchEvent(
      new CustomEvent("mediaflick-desktop-shell", {
        detail: { type: "discovery-progress", payload },
      }),
    )
  }

  dispatchProgress({
    discoveryId: "disc-live",
    runId: "run-1",
    sequence: 3,
    phase: "researching",
    name: "Wrong Run",
    brief: null,
    statusQuery: null,
    checked: 3,
    confirmed: 3,
    additions: [{ ...title(9, "Stale From Old Run"), reason: "Old.", fit: 5 }],
    dropped: [],
    sources: [],
    webSearchNote: null,
    error: null,
  })
  dispatchProgress({
    discoveryId: "disc-live",
    runId: "run-2",
    sequence: 1,
    phase: "researching",
    name: "Out Of Order",
    brief: null,
    statusQuery: null,
    checked: 1,
    confirmed: 1,
    additions: [{ ...title(10, "Stale Sequence"), reason: "Old seq.", fit: 5 }],
    dropped: [],
    sources: [],
    webSearchNote: null,
    error: null,
  })
  dispatchProgress({
    discoveryId: "disc-live",
    runId: "run-2",
    sequence: 3,
    phase: "researching",
    name: null,
    brief: null,
    statusQuery: null,
    checked: 3,
    confirmed: 3,
    additions: [{ ...title(11, "Fresh Addition", { year: 1988, voteAverage: 9.1, voteCount: 5000 }), reason: "New.", fit: 5 }],
    dropped: [],
    sources: [],
    webSearchNote: null,
    error: null,
  })

  await waitFor(() => expect(cardOrder()).toEqual([
    "Not for me: Fresh Addition",
    "Not for me: Higher Rated",
    "Not for me: Lower Rated",
  ]))
  expect(screen.queryByText("Stale From Old Run")).toBeNull()
  expect(screen.queryByText("Stale Sequence")).toBeNull()
})

test("Fast completion before start response does not leave a stuck active spinner", async () => {
  const queries = client(true)
  const finished = makeDetail("disc-fast", [
    { ...title(20, "Done Fast", { year: 1989, voteAverage: 8.0, voteCount: 1000 }), reason: "Fast.", fit: 5 },
  ])
  vi.spyOn(api.discovery, "get").mockResolvedValue(finished)

  function Bridge() {
    useDiscoveryProgressBridge()
    return null
  }

  render(
    <TestProviders client={queries} initialEntries={["/discover/d/disc-fast"]}>
      <Bridge />
      <Routes>
        <Route path="/discover/d/:id" element={<DiscoveryPage />} />
      </Routes>
    </TestProviders>,
  )

  window.dispatchEvent(
    new CustomEvent("mediaflick-desktop-shell", {
      detail: {
        type: "discovery-progress",
        payload: {
          discoveryId: "disc-fast",
          runId: "run-fast",
          sequence: 1,
          phase: "completed",
          name: "Cozy 80s sci-fi",
          brief: null,
          statusQuery: null,
          checked: 1,
          confirmed: 1,
          additions: [],
          dropped: [],
          sources: [],
          webSearchNote: null,
          error: null,
        },
      },
    }),
  )

  installDiscoveryDetail(
    queries,
    makeDetail("disc-fast", [], {
      activeRun: {
        discoveryId: "disc-fast",
        runId: "run-fast",
        sequence: 0,
        phase: "planning",
        statusQuery: null,
        checked: 0,
        confirmed: 0,
        error: null,
        webSearchNote: null,
      },
    }),
  )

  expect(queries.getQueryData<DiscoveryDetail>(queryKeys.discoveryDetail("disc-fast"))?.activeRun).toBeNull()
  expect((await screen.findAllByText("Done Fast")).length).toBeGreaterThan(0)
})

test("Undoing the first of two dismissals keeps the second title dismissed", async () => {
  const dismissedIds = new Set<number>()
  vi.spyOn(api.discovery, "forYou").mockImplementation(async () => ({
    rows: [
      {
        reason: "picked",
        because: null,
        titles: [title(1, "Cocoon"), title(2, "Explorers")].filter((item) => !dismissedIds.has(item.tmdbId)),
      },
    ],
  }))
  vi.spyOn(api.discovery, "dismiss").mockImplementation(async (_type, tmdbId, dismissed) => {
    if (dismissed) dismissedIds.add(tmdbId)
    else dismissedIds.delete(tmdbId)
    return { dismissed }
  })

  openDiscover(false)

  fireEvent.click(await screen.findByRole("button", { name: "Not for me: Cocoon" }))
  await waitFor(() => expect(screen.queryByText("Cocoon")).toBeNull())
  fireEvent.click(await screen.findByRole("button", { name: "Not for me: Explorers" }))
  await waitFor(() => expect(screen.queryByText("Explorers")).toBeNull())

  const cocoonToast = await screen.findByText(/Cocoon/)
  const toastItem = cocoonToast.closest("li")
  expect(toastItem).toBeTruthy()
  if (toastItem) fireEvent.click(within(toastItem).getByRole("button", { name: "Undo" }))

  expect((await screen.findAllByText("Cocoon")).length).toBeGreaterThan(0)
  expect(screen.queryByText("Explorers")).toBeNull()
})

test("Account switch clears unsent Ask drafts", () => {
  const queries = client(true)
  setDiscoveryDraft({ prompt: "private mood prompt", seedTitle: "The Abyss", scope: "library" })
  expect(getDiscoveryDraft().prompt).toBe("private mood prompt")

  removeAccountQueryData(queries)
  expect(getDiscoveryDraft()).toEqual({ prompt: "", seedTitle: null, scope: "all" })
})

test("AI Settings guards unsaved edits with SettingsDraftGuard on navigation", async () => {
  const queries = client(false)
  render(
    <TestProviders client={queries} initialEntries={["/settings/integrations/ai"]}>
      <SettingsDraftGuard>
        <Routes>
          <Route path="/settings/*" element={<Settings />} />
        </Routes>
      </SettingsDraftGuard>
      <LocationProbe />
    </TestProviders>,
  )

  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-unsaved" } })
  fireEvent.click(screen.getByRole("link", { name: "General" }))

  expect(await screen.findByRole("dialog", { name: "Leave without saving?" })).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }))
  expect(screen.getByLabelText<HTMLInputElement>("API key").value).toBe("sk-unsaved")

  fireEvent.click(screen.getByRole("link", { name: "General" }))
  fireEvent.click(await screen.findByRole("button", { name: "Discard and leave" }))
  await waitFor(() => expect(screen.getByLabelText("Location").textContent).toBe("/settings/general"))
})
