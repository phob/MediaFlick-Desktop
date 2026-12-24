import { act, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { DetailActions } from "@/components/detail/DetailActions"
import { DetailHero } from "@/components/detail/DetailHero"
import type { ItemDetail } from "@/lib/api"
import { createQueryClient } from "@/lib/query-client"
import { DEFAULT_VIEWING, ViewingContext } from "@/lib/viewing"
import { itemDetail } from "./support/fixtures"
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

const shownTimes = () => screen.queryAllByRole("time").map((element) => element.textContent)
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
  rerender(page(itemDetail({ id: "series", kind: "Series", name: "Series", runtimeTicks: 50 * MINUTE })))
  expect(shownTimes()).toEqual([])
})
