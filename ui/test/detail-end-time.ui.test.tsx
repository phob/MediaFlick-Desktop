import { act, render, screen } from "@testing-library/react"
import { Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { DetailActions } from "@/components/detail/DetailActions"
import { DetailHero } from "@/components/detail/DetailHero"
import { EndTime } from "@/components/detail/EndTime"
import type { ItemDetail, ItemSummary } from "@/lib/api"
import { createQueryClient, queryKeys } from "@/lib/query-client"
import { DEFAULT_VIEWING, ViewingContext } from "@/lib/viewing"
import ItemDetailRoute from "@/routes/ItemDetail"
import { itemDetail, itemSummary } from "./support/fixtures"
import { TestProviders } from "./test-utils"

const MINUTE = 600_000_000
const queryClient = createQueryClient()

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 24, 22, 38, 30))
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  queryClient.clear()
})

function page(item: ItemDetail) {
  return (
    <TestProviders client={queryClient}>
      <ViewingContext value={DEFAULT_VIEWING}>
        <DetailHero item={item} navigationState={{ from: "/", label: "Back" }}>
          <DetailActions item={item} />
        </DetailHero>
      </ViewingContext>
    </TestProviders>
  )
}

function seriesPage(nextUp: ItemSummary) {
  queryClient.setQueryData(queryKeys.item("series"), itemDetail({ id: "series", kind: "Series", name: "Series" }))
  queryClient.setQueryData(queryKeys.nextUp("series"), { item: nextUp, sequentialNext: null })
  return (
    <TestProviders client={queryClient} initialEntries={["/item/series"]}>
      <ViewingContext value={DEFAULT_VIEWING}>
        <Routes><Route path="/item/:id" element={<ItemDetailRoute />} /></Routes>
      </ViewingContext>
    </TestProviders>
  )
}

function textWithout(element: Element, selector: string) {
  const copy = element.cloneNode(true) as Element
  copy.querySelectorAll(selector).forEach((node) => node.remove())
  return copy.textContent
}

const shownTimes = () => screen.queryAllByRole("time").map((element) => textWithout(element, ".sr-only"))
const spokenTimes = () => screen.queryAllByRole("time").map((element) => textWithout(element, "[aria-hidden]"))
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

test("an unstarted movie shows its end time beside the runtime and moves it on by itself", () => {
  render(page(itemDetail({ id: "movie", kind: "Movie", name: "Movie", runtimeTicks: 20 * MINUTE })))

  expect(shownTimes()).toEqual(["22:58"])
  expect(screen.getByRole("time").parentElement?.parentElement?.textContent).toContain("20m")

  advance(29_000)
  expect(shownTimes()).toEqual(["22:58"])
  advance(1_000)
  expect(shownTimes()).toEqual(["22:59"])
  advance(60 * 60_000)
  expect(shownTimes()).toEqual(["23:59"])
  advance(60_000)
  expect(shownTimes()).toEqual(["00:00"])
})

test("a started movie shows one end time, from the resume point, beside the time left", () => {
  const movie = itemDetail({ id: "movie", kind: "Movie", name: "Movie", runtimeTicks: 20 * MINUTE, positionTicks: 11 * MINUTE })
  const { rerender } = render(page(movie))

  expect(shownTimes()).toEqual(["22:47"])
  expect(screen.getByRole("time").parentElement?.textContent).toContain("9m left")

  rerender(page({ ...movie, positionTicks: 15 * MINUTE }))
  expect(shownTimes()).toEqual(["22:43"])
  advance(30_000)
  expect(shownTimes()).toEqual(["22:44"])
})

test("no end time without a runtime or on a series' own facts", () => {
  const { rerender } = render(page(itemDetail({ id: "movie", kind: "Movie", name: "Movie" })))
  expect(shownTimes()).toEqual([])
  rerender(page(itemDetail({ id: "movie", kind: "Movie", name: "Movie", runtimeTicks: 0 })))
  expect(shownTimes()).toEqual([])
  rerender(page(itemDetail({ id: "series", kind: "Series", name: "Series", runtimeTicks: 50 * MINUTE })))
  expect(shownTimes()).toEqual([])
})

test("the tooltip and the text read aloud say what the time means and move on with it", () => {
  render(page(itemDetail({ id: "movie", kind: "Movie", name: "Movie", runtimeTicks: 20 * MINUTE })))
  expect(spokenTimes()).toEqual(["Ends at 22:58"])
  expect(screen.getByTitle("Ends at 22:58").textContent).toBe("22:58")
  expect(screen.getByRole("time").getAttribute("datetime")).toBe(new Date(2026, 11, 24, 22, 58).toISOString())

  advance(30_000)
  expect(spokenTimes()).toEqual(["Ends at 22:59"])
  expect(screen.getByTitle("Ends at 22:59").textContent).toBe("22:59")
  expect(screen.getByRole("time").getAttribute("datetime")).toBe(new Date(2026, 11, 24, 22, 59).toISOString())
})

test("an episode shows its own end time", () => {
  render(page(itemDetail({ id: "episode", kind: "Episode", name: "Episode", parentIndexNumber: 1, indexNumber: 2, runtimeTicks: 20 * MINUTE })))
  expect(shownTimes()).toEqual(["22:58"])
})

test.each([
  { name: "an unstarted episode beside Next up", runtimeTicks: 20 * MINUTE, positionTicks: 0, shown: ["22:58"], beside: "Next up: S1E2" },
  { name: "a started episode beside the time left", runtimeTicks: 20 * MINUTE, positionTicks: 11 * MINUTE, shown: ["22:47"], beside: "9m left" },
  { name: "nothing for an episode too short to show a runtime", runtimeTicks: MINUTE / 4, positionTicks: 0, shown: [], beside: null },
])("a series shows $name", ({ runtimeTicks, positionTicks, shown, beside }) => {
  render(seriesPage(itemSummary({
    id: "episode", kind: "Episode", name: "Episode", parentIndexNumber: 1, indexNumber: 2, runtimeTicks, positionTicks,
  })))
  expect(screen.getByText(/Next up: S1E2/)).toBeTruthy()
  expect(shownTimes()).toEqual(shown)
  if (beside) expect(screen.getByRole("time").parentElement?.textContent).toContain(beside)
})

test("the clock stops when the end time goes away", () => {
  const { unmount } = render(<EndTime remainingTicks={20 * MINUTE} />)
  expect(vi.getTimerCount()).toBe(1)
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})
