import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import { DetailActions } from "@/components/detail/DetailActions"
import { api } from "@/lib/api"
import { createQueryClient } from "@/lib/query-client"
import { DEFAULT_VIEWING, ViewingContext } from "@/lib/viewing"
import { TestProviders } from "./test-utils"
import { itemDetail, itemSummary } from "./support/fixtures"

const queryClient = createQueryClient()

afterEach(() => {
  vi.restoreAllMocks()
  queryClient.clear()
})

test("renders secondary Next in order button when distinct from primary target and plays it on click", async () => {
  const play = vi.spyOn(api, "play").mockResolvedValue({ started: true })
  const series = itemDetail({ id: "series-1", kind: "Series", name: "Pioneer One" })
  const unwatched = itemSummary({
    id: "ep-3",
    kind: "Episode",
    name: "Alone in the Night",
    parentIndexNumber: 1,
    indexNumber: 3,
    played: false,
  })
  const sequential = itemSummary({
    id: "ep-2",
    kind: "Episode",
    name: "The Man From Mars",
    parentIndexNumber: 1,
    indexNumber: 2,
    played: true,
    positionTicks: 120_000_000,
  })

  render(
    <TestProviders client={queryClient}>
      <ViewingContext value={DEFAULT_VIEWING}>
        <DetailActions
          item={series}
          playTarget={unwatched}
          playLabel="Play S1E3"
          secondaryPlayTarget={sequential}
        />
      </ViewingContext>
    </TestProviders>,
  )

  expect(screen.getByRole("button", { name: "Play S1E3" })).toBeTruthy()
  const secondary = screen.getByRole("button", { name: "Next in order: S1E2" })
  expect(secondary.getAttribute("title")).toBe("S1E2 · The Man From Mars")
  fireEvent.click(secondary)
  await waitFor(() => expect(play).toHaveBeenCalledWith("ep-2", true, undefined))
})

test("omits secondary button when target matches primary or is null", () => {
  const series = itemDetail({ id: "series-1", kind: "Series", name: "Pioneer One" })
  const episode = itemSummary({
    id: "ep-2",
    kind: "Episode",
    name: "The Man From Mars",
    parentIndexNumber: 1,
    indexNumber: 2,
    played: true,
  })

  const { rerender } = render(
    <TestProviders client={queryClient}>
      <ViewingContext value={DEFAULT_VIEWING}>
        <DetailActions
          item={series}
          playTarget={episode}
          playLabel="Play S1E2"
          secondaryPlayTarget={episode}
        />
      </ViewingContext>
    </TestProviders>,
  )
  expect(screen.queryByRole("button", { name: /Next in order/ })).toBeNull()

  rerender(
    <TestProviders client={queryClient}>
      <ViewingContext value={DEFAULT_VIEWING}>
        <DetailActions
          item={series}
          playTarget={episode}
          playLabel="Play S1E2"
          secondaryPlayTarget={null}
        />
      </ViewingContext>
    </TestProviders>,
  )
  expect(screen.queryByRole("button", { name: /Next in order/ })).toBeNull()
})

test("spoiler protection hides unwatched sequential episode title from button text, aria-label, and tooltip", () => {
  const series = itemDetail({ id: "series-1", kind: "Series", name: "Pioneer One" })
  const primary = itemSummary({
    id: "ep-3",
    kind: "Episode",
    name: "Episode Three",
    parentIndexNumber: 1,
    indexNumber: 3,
    played: false,
  })
  const unwatchedSequential = itemSummary({
    id: "ep-2",
    kind: "Episode",
    name: "Secret Finale Twist",
    parentIndexNumber: 1,
    indexNumber: 2,
    played: false,
  })

  const { container, rerender } = render(
    <TestProviders client={queryClient}>
      <ViewingContext value={{ ...DEFAULT_VIEWING, spoilerProtection: true }}>
        <DetailActions
          item={series}
          playTarget={primary}
          playLabel="Play S1E3"
          secondaryPlayTarget={unwatchedSequential}
        />
      </ViewingContext>
    </TestProviders>,
  )

  const button = screen.getByRole("button", { name: "Next in order: S1E2" })
  expect(container.textContent).not.toContain("Secret Finale Twist")
  expect(button.getAttribute("title")).toBeNull()
  expect(button.getAttribute("aria-label")).toBeNull()

  rerender(
    <TestProviders client={queryClient}>
      <ViewingContext value={{ ...DEFAULT_VIEWING, spoilerProtection: true }}>
        <DetailActions
          item={series}
          playTarget={primary}
          playLabel="Play S1E3"
          secondaryPlayTarget={{ ...unwatchedSequential, played: true }}
        />
      </ViewingContext>
    </TestProviders>,
  )
  expect(screen.getByRole("button", { name: "Next in order: S1E2" }).getAttribute("title")).toBe(
    "S1E2 · Secret Finale Twist",
  )
})
