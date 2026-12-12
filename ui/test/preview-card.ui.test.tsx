import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { useState, type ReactNode } from "react"
import { useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { MediaCard } from "../src/components/MediaCard"
import { PreviewProvider, type PreviewDependencies } from "../src/components/PreviewCard"
import type {
  ItemRatings,
  ItemSummary,
  MediaStream,
  RatingSourceDefinition,
} from "../src/lib/api"
import { createStaticRatingsContext, RatingsContext } from "../src/lib/rating-context"
import { createStaticTechnicalContext, TechnicalContext } from "../src/lib/technical-context"
import { itemDetail, requireElement } from "./support/fixtures"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"

const mutations = {
  favorite: vi.fn<(input: { id: string; favorite: boolean }) => void>(),
  play: vi.fn<(input: { id: string; resume: boolean }) => void>(),
  played: vi.fn<(input: { id: string; played: boolean; context?: string | null }) => void>(),
}

const dependencies: PreviewDependencies = {
  item: (id) => ({
    data: id
      ? itemDetail({
          id,
          name: id === "movie-2" ? "Blade Runner" : "The Matrix",
          kind: "Movie",
          genres: ["Science Fiction"],
        })
      : undefined,
  }),
  nextUp: () => ({ data: undefined }),
  play: () => ({ isPending: false, mutate: mutations.play }),
  favorite: () => ({ isPending: false, mutate: mutations.favorite }),
  played: () => ({ isPending: false, mutate: mutations.played }),
}

const client = testQueryClient()

function stream(overrides: Partial<MediaStream>): MediaStream {
  return {
    index: 0,
    type: null,
    codec: null,
    profile: null,
    language: null,
    title: null,
    displayTitle: null,
    width: null,
    height: null,
    channels: null,
    audioSpatialFormat: null,
    videoRange: null,
    videoRangeType: null,
    bitDepth: null,
    isDefault: false,
    isForced: false,
    isHearingImpaired: false,
    isExternal: false,
    ...overrides,
  }
}

const letterboxd: RatingSourceDefinition = {
  id: "letterboxd",
  label: "Letterboxd",
  shortLabel: "LB",
  scaleMax: 5,
  format: "stars",
  known: true,
}

const movieRatings: ItemRatings = {
  id: "movie-1",
  ratings: [{
    sourceId: "letterboxd",
    value: 4.2,
    score: 84,
    votes: 1_000,
    scaleMax: 5,
  }],
  origin: "plugin",
  fetchedAt: 1,
  sourceUpdatedAt: null,
  stale: false,
  schemaVersion: 1,
}

const movie: ItemSummary = {
  id: "movie-1",
  kind: "Movie",
  name: "The Matrix",
  year: 1999,
  runtimeTicks: 81600000000,
  communityRating: 8.2,
  officialRating: "R",
  seriesId: null,
  seriesName: null,
  indexNumber: null,
  parentIndexNumber: null,
  primaryImageTag: null,
  thumbImageTag: null,
  logoImageTag: null,
  backdropImageTag: null,
  childCount: null,
  premiereDate: null,
  seasonId: null,
  played: false,
  playCount: 0,
  positionTicks: 0,
  favorite: false,
  unplayedCount: null,
  primaryAspect: null,
}

const secondMovie: ItemSummary = {
  ...movie,
  id: "movie-2",
  name: "Blade Runner",
  year: 1982,
}

const movieStreams: MediaStream[] = [
  stream({ type: "Video", codec: "hevc", width: 3840, height: 1608, videoRangeType: "DOVI" }),
  stream({ index: 1, type: "Audio", codec: "truehd", channels: 8, audioSpatialFormat: "DolbyAtmos" }),
]

function LocationProbe() {
  const location = useLocation()
  return <output data-location>{location.pathname}</output>
}

function ProviderTree({
  children,
  previewsEnabled,
}: {
  children: ReactNode
  previewsEnabled: boolean
}) {
  return (
    <TestProviders client={client} initialEntries={["/home"]}>
        <RatingsContext.Provider value={createStaticRatingsContext(
          new Map([[movie.id, movieRatings]]),
          [letterboxd.id],
          new Map([[letterboxd.id, letterboxd]]),
        )}>
          <TechnicalContext.Provider value={createStaticTechnicalContext(
            new Map([[movie.id, movieStreams]]),
          )}>
            <PreviewProvider dependencies={dependencies} enabled={previewsEnabled}>
              {children}
            </PreviewProvider>
            <LocationProbe />
          </TechnicalContext.Provider>
        </RatingsContext.Provider>
    </TestProviders>
  )
}

function Providers({ children }: { children: ReactNode }) {
  return <ProviderTree previewsEnabled>{children}</ProviderTree>
}

function InlineProviders({ children }: { children: ReactNode }) {
  return <ProviderTree previewsEnabled={false}>{children}</ProviderTree>
}

function location() {
  return document.querySelector("[data-location]")?.textContent
}

function hoverWithMouse(element: Element, init?: MouseEventInit) {
  const event = new MouseEvent("pointerover", { bubbles: true, ...init })
  Object.defineProperty(event, "pointerType", { value: "mouse" })
  fireEvent(element, event)
}

function leaveWithMouse(element: Element, init?: MouseEventInit) {
  const event = new MouseEvent("pointerout", { bubbles: true, ...init })
  Object.defineProperty(event, "pointerType", { value: "mouse" })
  fireEvent(element, event)
}

function renderOpenPreview() {
  render(<MediaCard item={movie} />, { wrapper: Providers })
  const card = screen.getAllByRole("link")[0]
  if (!card) throw new Error("Expected a media-card link")

  act(() => {
    hoverWithMouse(card)
    vi.advanceTimersByTime(550)
  })

  return requireElement(
    document.querySelector<HTMLElement>(".preview-panel"),
    "expanded media-card preview",
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  client.clear()
  mutations.favorite.mockReset()
  mutations.play.mockReset()
  mutations.played.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("expanded media-card details target", () => {
  test("carries the configured rating and technical media facts into the larger preview", () => {
    const panel = renderOpenPreview()

    expect(within(panel).getByLabelText("Letterboxd rating 4.2 out of 5")).toBeTruthy()
    expect(within(panel).getByLabelText(/Technical media information/)).toBeTruthy()
  })

  test("treats a release from a press that began on the card as the card click", () => {
    const panel = renderOpenPreview()

    fireEvent.pointerUp(panel, { button: 0 })

    expect(location()).toBe("/item/movie-1")
  })

  test("does not arm the preview under a pointer that is mid-drag", () => {
    render(<MediaCard item={movie} />, { wrapper: Providers })
    const card = screen.getAllByRole("link")[0]
    if (!card) throw new Error("Expected a media-card link")

    act(() => {
      hoverWithMouse(card, { buttons: 1 })
      vi.advanceTimersByTime(550)
    })

    expect(document.querySelector(".preview-panel")).toBeNull()
  })

  test("does not open the expanded preview when previews are disabled", () => {
    render(<MediaCard item={movie} />, { wrapper: InlineProviders })
    const details = screen.getByRole("link", { name: "Open details for The Matrix" })

    act(() => {
      hoverWithMouse(details)
      vi.advanceTimersByTime(550)
    })

    expect(document.querySelector(".preview-panel")).toBeNull()
  })

  test("runs direct movie-card actions without opening details", async () => {
    vi.useRealTimers()
    const requests: Array<{ path: string; body: unknown }> = []
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      requests.push({
        path,
        body: JSON.parse(String(init?.body ?? "null")),
      })
      const payload = path === "/api/play" ? { playMethod: "mpv" } : {}
      return new Response(JSON.stringify(payload), { status: 200 })
    }))
    render(<MediaCard item={movie} />, { wrapper: InlineProviders })

    fireEvent.click(screen.getByRole("button", { name: "Play" }))
    fireEvent.click(screen.getByRole("button", { name: "Add to favorites" }))
    fireEvent.click(screen.getByRole("button", { name: "Mark watched" }))

    await waitFor(() => expect(requests).toHaveLength(3))
    expect(requests).toEqual(expect.arrayContaining([
      { path: "/api/play", body: { itemId: "movie-1", resume: false } },
      { path: "/api/item/movie-1/favorite", body: { favorite: true } },
      { path: "/api/item/movie-1/played", body: { played: true } },
    ]))
    expect(location()).toBe("/home")
  })

  test("keeps each action control isolated from details navigation", () => {
    renderOpenPreview()

    fireEvent.click(screen.getByRole("button", { name: "Play" }))
    fireEvent.click(screen.getByRole("button", { name: "Add to favorites" }))
    fireEvent.click(screen.getByRole("button", { name: "Mark watched" }))

    expect(mutations.play).toHaveBeenCalledWith({ id: "movie-1", resume: false })
    expect(mutations.favorite).toHaveBeenCalledWith({ id: "movie-1", favorite: true })
    expect(mutations.played).toHaveBeenCalledWith({
      id: "movie-1",
      played: true,
      context: null,
    })
    expect(location()).toBe("/home")
  })
})

describe("expanded media-card preview closing", () => {
  test("closes once the pointer leaves after a click on one of its controls", () => {
    const panel = renderOpenPreview()
    const favorite = within(panel).getByRole("button", { name: "Add to favorites" })

    fireEvent.pointerEnter(panel)
    fireEvent.pointerDown(favorite, { button: 0 })
    act(() => favorite.focus())
    fireEvent.pointerUp(favorite, { button: 0 })
    fireEvent.click(favorite)
    fireEvent.pointerLeave(panel)
    act(() => {
      vi.advanceTimersByTime(140)
    })

    expect(document.querySelector(".preview-panel")).toBeNull()
  })

  test("stays open after the pointer leaves while keyboard focus is inside it", () => {
    const panel = renderOpenPreview()

    fireEvent.pointerEnter(panel)
    act(() => within(panel).getByRole("link", { name: "Open details for The Matrix" }).focus())
    fireEvent.pointerLeave(panel)
    act(() => {
      vi.advanceTimersByTime(140)
    })

    expect(document.querySelector(".preview-panel")).toBe(panel)
  })

  test("closes after leaving a panel and briefly brushing a neighboring card", () => {
    render(
      <div>
        <MediaCard item={movie} />
        <MediaCard item={secondMovie} />
      </div>,
      { wrapper: Providers },
    )
    const firstCard = screen.getByRole("link", { name: "Open details for The Matrix" })
    const secondCard = screen.getByRole("link", { name: "Open details for Blade Runner" })

    act(() => {
      hoverWithMouse(firstCard)
      vi.advanceTimersByTime(550)
    })
    const panel = requireElement(
      document.querySelector<HTMLElement>(".preview-panel"),
      "expanded preview for The Matrix",
    )

    fireEvent.pointerEnter(panel)
    fireEvent.pointerLeave(panel)
    act(() => {
      vi.advanceTimersByTime(30)
      hoverWithMouse(secondCard)
      vi.advanceTimersByTime(30)
      leaveWithMouse(secondCard)
      vi.advanceTimersByTime(80)
    })

    expect(document.querySelector(".preview-panel")).toBeNull()

    act(() => {
      vi.advanceTimersByTime(550)
    })

    expect(document.querySelector(".preview-panel")).toBeNull()
  })

  test("closes the first panel at 140ms and opens the second at 550ms when moving onto another card", () => {
    render(
      <div>
        <MediaCard item={movie} />
        <MediaCard item={secondMovie} />
      </div>,
      { wrapper: Providers },
    )
    const firstCard = screen.getByRole("link", { name: "Open details for The Matrix" })
    const secondCard = screen.getByRole("link", { name: "Open details for Blade Runner" })

    act(() => {
      hoverWithMouse(firstCard)
      vi.advanceTimersByTime(550)
    })
    const firstPanel = requireElement(
      document.querySelector<HTMLElement>(".preview-panel"),
      "expanded preview for The Matrix",
    )

    fireEvent.pointerEnter(firstPanel)
    fireEvent.pointerLeave(firstPanel)
    act(() => {
      hoverWithMouse(secondCard)
      vi.advanceTimersByTime(140)
    })

    expect(document.querySelector(".preview-panel")).toBeNull()

    act(() => {
      vi.advanceTimersByTime(410)
    })

    const secondPanel = requireElement(
      document.querySelector<HTMLElement>(".preview-panel"),
      "expanded preview for Blade Runner",
    )
    expect(within(secondPanel).getByRole("link", { name: "Open details for Blade Runner" })).toBeTruthy()
  })

  test("closes after leaving the anchor card without ever entering the panel", () => {
    render(<MediaCard item={movie} />, { wrapper: Providers })
    const card = screen.getByRole("link", { name: "Open details for The Matrix" })

    act(() => {
      hoverWithMouse(card)
      vi.advanceTimersByTime(550)
    })
    expect(document.querySelector(".preview-panel")).not.toBeNull()

    act(() => {
      leaveWithMouse(card)
      vi.advanceTimersByTime(140)
    })

    expect(document.querySelector(".preview-panel")).toBeNull()
  })

  test("holds the panel open when re-entering its own anchor card, then closes on leave", () => {
    render(<MediaCard item={movie} />, { wrapper: Providers })
    const card = screen.getByRole("link", { name: "Open details for The Matrix" })

    act(() => {
      hoverWithMouse(card)
      vi.advanceTimersByTime(550)
    })
    const panel = requireElement(
      document.querySelector<HTMLElement>(".preview-panel"),
      "expanded preview for The Matrix",
    )

    fireEvent.pointerEnter(panel)
    fireEvent.pointerLeave(panel)
    act(() => {
      vi.advanceTimersByTime(50)
      hoverWithMouse(card)
      vi.advanceTimersByTime(140)
    })

    expect(document.querySelector(".preview-panel")).toBe(panel)

    act(() => {
      leaveWithMouse(card)
      vi.advanceTimersByTime(140)
    })

    expect(document.querySelector(".preview-panel")).toBeNull()
  })

  test("moves the preview to a second card sharing the same item id instead of pinning at the first", () => {
    render(
      <div>
        <MediaCard item={movie} />
        <MediaCard item={movie} />
      </div>,
      { wrapper: Providers },
    )
    const cards = screen.getAllByRole("link", { name: "Open details for The Matrix" })
    const firstCard = requireElement(cards[0], "first duplicate card")
    const secondCard = requireElement(cards[1], "second duplicate card")
    const firstArticle = requireElement(firstCard.closest("article"), "first duplicate article")
    const secondArticle = requireElement(secondCard.closest("article"), "second duplicate article")
    vi.spyOn(firstArticle, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 60, 168, 306))
    vi.spyOn(secondArticle, "getBoundingClientRect").mockReturnValue(new DOMRect(520, 60, 168, 306))

    act(() => {
      hoverWithMouse(firstCard)
      vi.advanceTimersByTime(550)
    })
    const firstPanel = requireElement(
      document.querySelector<HTMLElement>(".preview-panel"),
      "preview opened from first copy",
    )
    const firstLeft = firstPanel.style.left

    fireEvent.pointerEnter(firstPanel)
    fireEvent.pointerLeave(firstPanel)
    act(() => {
      vi.advanceTimersByTime(30)
      hoverWithMouse(secondCard)
      vi.advanceTimersByTime(110)
    })

    expect(document.querySelector(".preview-panel")).toBeNull()

    act(() => {
      vi.advanceTimersByTime(440)
    })

    const secondPanel = requireElement(
      document.querySelector<HTMLElement>(".preview-panel"),
      "preview reopened from second copy",
    )
    expect(secondPanel.style.left).not.toBe(firstLeft)
  })

  test("dismisses immediately on pointerdown outside the panel but stays open on pointerdown inside", () => {
    render(
      <div>
        <button type="button">Filters</button>
        <MediaCard item={movie} />
      </div>,
      { wrapper: Providers },
    )
    const card = screen.getByRole("link", { name: "Open details for The Matrix" })
    const filtersButton = screen.getByRole("button", { name: "Filters" })

    act(() => {
      hoverWithMouse(card)
      vi.advanceTimersByTime(550)
    })
    const panel = requireElement(
      document.querySelector<HTMLElement>(".preview-panel"),
      "expanded preview for The Matrix",
    )
    const playButton = within(panel).getByRole("button", { name: "Play" })

    fireEvent.pointerDown(playButton, { button: 0 })
    expect(document.querySelector(".preview-panel")).toBe(panel)

    fireEvent.pointerDown(filtersButton, { button: 0 })
    expect(document.querySelector(".preview-panel")).toBeNull()
  })

  test("cancels a pending preview when scrolling before the open delay elapses", () => {
    render(
      <div data-testid="scroller">
        <MediaCard item={movie} />
      </div>,
      { wrapper: Providers },
    )
    const card = screen.getByRole("link", { name: "Open details for The Matrix" })
    const scroller = screen.getByTestId("scroller")

    act(() => {
      hoverWithMouse(card)
      vi.advanceTimersByTime(200)
      fireEvent.scroll(scroller)
      vi.advanceTimersByTime(550)
    })

    expect(document.querySelector(".preview-panel")).toBeNull()
  })

  test("does not open a ghost panel when the anchor unmounts mid-delay", () => {
    function ToggleableCard() {
      const [shown, setShown] = useState(true)
      return (
        <div>
          <button type="button" onClick={() => setShown(false)}>
            Hide
          </button>
          {shown && <MediaCard item={movie} />}
        </div>
      )
    }

    render(<ToggleableCard />, { wrapper: Providers })
    const card = screen.getByRole("link", { name: "Open details for The Matrix" })

    act(() => {
      hoverWithMouse(card)
      vi.advanceTimersByTime(200)
    })
    fireEvent.click(screen.getByRole("button", { name: "Hide" }))
    act(() => {
      vi.advanceTimersByTime(550)
    })

    expect(document.querySelector(".preview-panel")).toBeNull()
  })

  test("cancels a pending preview on window blur", () => {
    render(<MediaCard item={movie} />, { wrapper: Providers })
    const card = screen.getByRole("link", { name: "Open details for The Matrix" })

    act(() => {
      hoverWithMouse(card)
      vi.advanceTimersByTime(200)
      fireEvent(window, new Event("blur"))
      vi.advanceTimersByTime(550)
    })

    expect(document.querySelector(".preview-panel")).toBeNull()
  })

  test("dismisses on window blur unconditionally and on viewport mouseleave when focus is not inside", () => {
    const firstPanel = renderOpenPreview()
    fireEvent.pointerEnter(firstPanel)
    act(() => within(firstPanel).getByRole("link", { name: "Open details for The Matrix" }).focus())
    fireEvent.mouseLeave(document.documentElement)
    expect(document.querySelector(".preview-panel")).toBe(firstPanel)

    fireEvent(window, new Event("blur"))
    expect(document.querySelector(".preview-panel")).toBeNull()

    const card = screen.getByRole("link", { name: "Open details for The Matrix" })
    act(() => {
      hoverWithMouse(card)
      vi.advanceTimersByTime(550)
    })
    expect(document.querySelector(".preview-panel")).not.toBeNull()

    fireEvent.mouseLeave(document.documentElement)
    expect(document.querySelector(".preview-panel")).toBeNull()
  })
})
