import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { Route, Routes, useLocation } from "react-router-dom"
import { afterEach, expect, test, vi } from "vitest"
import { api, type ViewingSettings } from "@/lib/api"
import { createQueryClient, queryKeys } from "@/lib/query-client"
import { DEFAULT_VIEWING, ViewingContext } from "@/lib/viewing"
import { usePlaybackEventsBridge } from "@/lib/playback-events"
import { MediaCard } from "@/components/MediaCard"
import { ViewingSync } from "@/components/ViewingSync"
import Library from "@/routes/Library"
import Settings from "@/routes/Settings"
import { TestProviders } from "./test-utils"
import { appStatus, itemSummary, librariesResponse, playerSnapshot, SHOWS_LIBRARY_ID } from "./support/fixtures"
import { clientSettingsFixture } from "./support/settings"

const queryClient = createQueryClient()

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); queryClient.clear() })

function seed(viewing: ViewingSettings = DEFAULT_VIEWING) {
  queryClient.setQueryDefaults(queryKeys.status, {staleTime:Infinity})
  queryClient.setQueryDefaults(queryKeys.settings, {staleTime:Infinity})
  queryClient.setQueryDefaults(queryKeys.root("viewing"), {staleTime:Infinity})
  queryClient.setQueryData(queryKeys.status, appStatus({authenticated:true, serverUrl:"server", userId:"user"}))
  queryClient.setQueryData(queryKeys.settings, clientSettingsFixture())
  queryClient.setQueryData(queryKeys.viewing("server:user"), viewing)
}

test("language edits: Discard restores the text and Save persists ordered, normalized codes", async () => {
  seed()
  vi.spyOn(api, "viewing").mockResolvedValue({ ...DEFAULT_VIEWING })
  const save = vi.spyOn(api, "saveViewing").mockImplementation(async (value) => ({...DEFAULT_VIEWING, ...value}))
  render(<TestProviders client={queryClient} initialEntries={["/settings/audio-subtitles"]}>
    <Routes><Route path="/settings/*" element={<Settings />} /></Routes>
  </TestProviders>)
  const input = screen.getByRole("textbox", {name:"Audio languages"})
  fireEvent.change(input, {target:{value:"EN, de"}})
  fireEvent.click(screen.getByRole("button", {name:"Discard"}))
  expect((input as HTMLInputElement).value).toBe("")
  fireEvent.change(input, {target:{value:"EN, de"}})
  fireEvent.click(screen.getByRole("button", {name:"Save"}))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({audioLanguages:["en", "de"]})))
})

test("spoiler protection removes episode titles and image URLs without hiding watched episodes", () => {
  seed()
  const episode = itemSummary({id:"episode", kind:"Episode", name:"The secret twist", primaryImageTag:"spoiler-image"})
  const {container, rerender} = render(<TestProviders client={queryClient}>
    <ViewingContext value={{...DEFAULT_VIEWING, spoilerProtection:true}}><MediaCard item={episode} /></ViewingContext>
  </TestProviders>)
  expect(container.textContent).not.toContain("The secret twist")
  expect(container.querySelector("img")).toBeNull()
  rerender(<TestProviders client={queryClient}>
    <ViewingContext value={{...DEFAULT_VIEWING, spoilerProtection:true}}><MediaCard item={{...episode, played:true}} /></ViewingContext>
  </TestProviders>)
  expect(container.textContent).toContain("The secret twist")
})

function PlaybackBridge() { usePlaybackEventsBridge(); return null }

test("manual playback cancels a pending next-episode countdown", async () => {
  vi.useFakeTimers()
  seed({...DEFAULT_VIEWING, nextEpisode:"ask", countdownSeconds:3})
  vi.spyOn(api, "playbackNeighbors").mockResolvedValue({previous:null, next:itemSummary({id:"next", kind:"Episode", name:"Next"})})
  const next = vi.spyOn(api, "playNext").mockResolvedValue({started:false})
  render(<TestProviders client={queryClient}><PlaybackBridge /></TestProviders>)
  act(() => window.__mediaFlickDesktopPlaybackStopped?.(playerSnapshot({active:false, itemId:"episode", stopReason:"eof"})))
  act(() => window.dispatchEvent(new Event("mediaflick-manual-play")))
  await act(() => vi.advanceTimersByTimeAsync(4000))
  expect(next).not.toHaveBeenCalled()
})

test("continuous playback stops at the episode limit while explicit next remains available", async () => {
  seed({...DEFAULT_VIEWING, episodeLimit:1})
  const next = vi.spyOn(api, "playNext").mockResolvedValue({started:false})
  render(<TestProviders client={queryClient}><PlaybackBridge /></TestProviders>)
  act(() => window.__mediaFlickDesktopPlaybackStopped?.(playerSnapshot({active:false, itemId:"episode", stopReason:"eof"})))
  expect(next).not.toHaveBeenCalled()
  act(() => window.__mediaFlickDesktopPlaybackStateChanged?.(playerSnapshot({active:true, itemId:"episode2"})))
  await act(async () => window.__mediaFlickDesktopPlaybackStopped?.(playerSnapshot({active:false, itemId:"episode2", stopReason:"watched-next"})))
  expect(next).toHaveBeenCalledWith("episode2")
})

function LocationProbe() { const location = useLocation(); return <output aria-label="Location">{location.pathname + location.search}</output> }

test.each([
  ["/", `/library/${SHOWS_LIBRARY_ID}`],
  ["/item/explicit", "/item/explicit"],
])("startup selection honors an explicit route: %s", async (initial, expected) => {
  seed({...DEFAULT_VIEWING, startupDestination:{library:SHOWS_LIBRARY_ID}})
  queryClient.setQueryData(queryKeys.browsing("server:user"), {})
  vi.spyOn(api, "browsing").mockResolvedValue({})
  vi.spyOn(api, "saveBrowsing").mockResolvedValue({saved:true})
  render(<TestProviders client={queryClient} initialEntries={[initial]}><ViewingSync /><LocationProbe /></TestProviders>)
  await waitFor(() => expect(screen.getByLabelText("Location").textContent).toBe(expected))
})

test("a library's remembered filters take precedence over the hide-watched default", () => {
  seed({...DEFAULT_VIEWING, rememberFilters:true, hideWatched:true})
  queryClient.setQueryData(queryKeys.libraries, librariesResponse())
  queryClient.setQueryData(queryKeys.browsing("server:user"), {
    [`library:${SHOWS_LIBRARY_ID}`]: `/library/${SHOWS_LIBRARY_ID}?sort=year&watched=watched&filters=true`,
    Series: "/library?kind=Series&sort=rating",
  })
  vi.spyOn(api, "browsing").mockResolvedValue({})
  render(<TestProviders client={queryClient} initialEntries={[`/library/${SHOWS_LIBRARY_ID}`]}>
    <Routes><Route path="/library/:libraryId" element={<Library components={{ItemGrid:({source}) => <output aria-label="Library query">{JSON.stringify(source.scope === "library" ? source.query : null)}</output>}} />} /></Routes>
  </TestProviders>)
  expect(JSON.parse(screen.getByLabelText("Library query").textContent ?? "{}")).toMatchObject({sort:"year", watched:"watched"})
})

test.each([true, false])("countdown only starts another episode when one exists: %s", async (hasNext) => {
  vi.useFakeTimers()
  seed({...DEFAULT_VIEWING, nextEpisode:"ask", countdownSeconds:3})
  vi.spyOn(api, "playbackNeighbors").mockResolvedValue({previous:null, next:hasNext ? itemSummary({id:"next", kind:"Episode", name:"Next"}) : null})
  const next = vi.spyOn(api, "playNext").mockResolvedValue({started:false})
  render(<TestProviders client={queryClient}><PlaybackBridge /></TestProviders>)
  await act(async () => window.__mediaFlickDesktopPlaybackStopped?.(playerSnapshot({active:false, itemId:"episode", stopReason:"eof"})))
  await act(() => vi.advanceTimersByTimeAsync(4000))
  expect(next).toHaveBeenCalledTimes(hasNext ? 1 : 0)
})


test("Playback Reset preserves Appearance-owned preview delay and poster size", async () => {
  let storedViewing: ViewingSettings = { ...DEFAULT_VIEWING, previewDelayMs: 850, posterSize: 200 }
  seed(storedViewing)
  vi.spyOn(api, "viewing").mockImplementation(async () => ({ ...storedViewing }))
  const save = vi.spyOn(api, "saveViewing").mockImplementation(async (value) => {
    storedViewing = { ...storedViewing, ...value }
    return storedViewing
  })
  render(<TestProviders client={queryClient} initialEntries={["/settings/playback"]}>
    <Routes><Route path="/settings/*" element={<Settings />} /></Routes>
  </TestProviders>)
  fireEvent.click(screen.getByRole("switch", { name: "Spoiler protection" }))
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ spoilerProtection: true, previewDelayMs: 850, posterSize: 200 })))
  await waitFor(() => expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true))
  fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ spoilerProtection: false, previewDelayMs: 850, posterSize: 200 })))
})

test("Audio & Subtitles validates conditional subtitles and language codes inline before Save", async () => {
  seed()
  const save = vi.spyOn(api, "saveViewing")
  render(<TestProviders client={queryClient} initialEntries={["/settings/audio-subtitles"]}>
    <Routes><Route path="/settings/*" element={<Settings />} /></Routes>
  </TestProviders>)

  const saveButton = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement
  fireEvent.pointerDown(screen.getByRole("combobox", { name: "Subtitles" }), { button: 0, ctrlKey: false, pointerType: "mouse" })
  fireEvent.click(await screen.findByRole("option", { name: "When audio differs from preferred languages" }))

  expect(screen.getByRole("alert").textContent).toContain("preferred audio language")
  expect(saveButton.disabled).toBe(true)

  const audioInput = screen.getByRole("textbox", { name: "Audio languages" })
  fireEvent.change(audioInput, { target: { value: "e" } })
  expect(screen.getByRole("alert").textContent).toContain("language codes")
  expect(saveButton.disabled).toBe(true)

  fireEvent.change(audioInput, { target: { value: "en, de, fr, es, it, ja, ko, zh, pt" } })
  expect(screen.getByRole("alert").textContent).toContain("language codes")
  expect(saveButton.disabled).toBe(true)

  fireEvent.change(audioInput, { target: { value: "en, de" } })
  expect(screen.queryByRole("alert")).toBeNull()
  expect(saveButton.disabled).toBe(false)

  const subtitleInput = screen.getByRole("textbox", { name: "Subtitle languages" })
  fireEvent.change(subtitleInput, { target: { value: "en1" } })
  expect(screen.getByRole("alert").textContent).toContain("language codes")
  expect(saveButton.disabled).toBe(true)
  expect(save).not.toHaveBeenCalled()
})

test("episode order settings support Discard, Save with cache invalidation, and Restore defaults", async () => {
  let storedViewing: ViewingSettings = { ...DEFAULT_VIEWING }
  seed(storedViewing)
  queryClient.setQueryData(queryKeys.nextUp("series-1"), { item: null, sequentialNext: null })
  queryClient.setQueryData(queryKeys.playbackNeighbors("episode-1"), { previous: null, next: null })
  vi.spyOn(api, "viewing").mockImplementation(async () => ({ ...storedViewing }))
  const save = vi.spyOn(api, "saveViewing").mockImplementation(async (value) => {
    storedViewing = { ...storedViewing, ...value }
    return storedViewing
  })
  render(<TestProviders client={queryClient} initialEntries={["/settings/playback"]}>
    <Routes><Route path="/settings/*" element={<Settings />} /></Routes>
  </TestProviders>)

  const playbackCombo = screen.getByRole("combobox", { name: "Playback episode order" })
  const nextUpCombo = screen.getByRole("combobox", { name: "Series Next Up order" })
  expect(playbackCombo.textContent).toContain("Next in order")
  expect(nextUpCombo.textContent).toContain("Next unwatched (Jellyfin default)")

  fireEvent.pointerDown(playbackCombo, { button: 0, ctrlKey: false, pointerType: "mouse" })
  fireEvent.click(await screen.findByRole("option", { name: "Next unwatched" }))
  fireEvent.click(screen.getByRole("button", { name: "Discard" }))
  expect(playbackCombo.textContent).toContain("Next in order")
  expect(save).not.toHaveBeenCalled()

  fireEvent.pointerDown(playbackCombo, { button: 0, ctrlKey: false, pointerType: "mouse" })
  fireEvent.click(await screen.findByRole("option", { name: "Next unwatched" }))
  fireEvent.pointerDown(nextUpCombo, { button: 0, ctrlKey: false, pointerType: "mouse" })
  fireEvent.click(await screen.findByRole("option", { name: "Next in order" }))
  fireEvent.click(screen.getByRole("button", { name: "Save" }))

  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    playbackEpisodeOrder: "unwatched",
    seriesNextUpOrder: "sequential",
  })))
  expect(queryClient.getQueryState(queryKeys.nextUp("series-1"))?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(queryKeys.playbackNeighbors("episode-1"))?.isInvalidated).toBe(true)

  await waitFor(() => expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true))
  fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
    playbackEpisodeOrder: "sequential",
    seriesNextUpOrder: "unwatched",
  })))
})
