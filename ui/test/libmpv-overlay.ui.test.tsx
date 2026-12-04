import { act, fireEvent, render, screen } from "@testing-library/react"
import { useEffect } from "react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { AppShell } from "@/components/AppShell"
import type { PlayerState } from "@/lib/api"
import { IRIS_ENTER_MS, IRIS_EXIT_MS, IRIS_FALLBACK_BUFFER_MS } from "@/lib/playback-iris"
import { queryKeys } from "@/lib/query-client"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"
import { playerSnapshot, requireElement } from "./support/fixtures"
import { clientSettingsFixture } from "./support/settings"

const IDLE_MS = 10_000

function stubMatchMedia(reducedMotion = false) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reducedMotion && query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })),
  )
}

function dispatchAnimationEnd(element: Element, animationName: string) {
  const eventType = "AnimationEvent" in window ? "animationend" : "webkitAnimationEnd"
  const event = new Event(eventType, { bubbles: true })
  Object.defineProperty(event, "animationName", { value: animationName })
  fireEvent(element, event)
}

function MountTracker({ onMount, label }: { onMount: () => void; label: string }) {
  useEffect(() => {
    onMount()
  }, [onMount])
  return <div>{label}</div>
}

function updatePlayerState(client: ReturnType<typeof testQueryClient>, state: PlayerState) {
  act(() => {
    client.setQueryData<PlayerState>(queryKeys.playerState, state)
    vi.advanceTimersByTime(0)
  })
}

function seedIntegratedClient(options: {
  active: boolean
  integratedLibmpvOverlay?: boolean
  reducedMotion?: boolean
  nowPlaying?: PlayerState["nowPlaying"]
}) {
  const settings = clientSettingsFixture()
  const client = testQueryClient()
  client.setQueryData(queryKeys.settings, {
    ...settings,
    appearance: {
      ...settings.appearance,
      reducedMotion: options.reducedMotion ?? false,
    },
    capabilities: {
      ...settings.capabilities,
      integratedLibmpvOverlay: options.integratedLibmpvOverlay ?? true,
    },
  })
  client.setQueryData<PlayerState>(
    queryKeys.playerState,
    playerSnapshot({
      active: options.active,
      playbackId: options.active ? 1 : null,
      positionMs: options.active ? 12_000 : 0,
      durationMs: options.active ? 120_000 : null,
      paused: false,
      nowPlaying: options.nowPlaying ?? (options.active ? { kind: "video" } : null),
    }),
  )
  return client
}

describe("integrated libmpv overlay", () => {
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value() {},
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    document.documentElement.removeAttribute("data-libmpv-playback")
    document.documentElement.removeAttribute("data-libmpv-cursor-hidden")
  })

  it("replaces library chrome with auto-hiding controls", () => {
    vi.useFakeTimers()
    stubMatchMedia(false)
    const client = seedIntegratedClient({ active: true })

    render(
      <TestProviders client={client}>
        <AppShell>
          <div>Library chrome</div>
        </AppShell>
      </TestProviders>,
    )

    expect(screen.queryByText("Library chrome")).toBeNull()
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy()

    fireEvent.mouseMove(window, { clientX: 500, clientY: 300 })
    act(() => vi.advanceTimersByTime(IDLE_MS))
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull()

    fireEvent.mouseMove(window, { clientX: window.innerWidth / 2, clientY: window.innerHeight - 1 })
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy()
  })

  it("runs radial iris enter without remounting browse shell, keeps controls clickable, and unmounts on animation end", () => {
    vi.useFakeTimers()
    stubMatchMedia(false)
    const pausedState = playerSnapshot({
      active: true,
      playbackId: 1,
      positionMs: 1_000,
      durationMs: 120_000,
      paused: true,
    })
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify(pausedState), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    )
    vi.stubGlobal("fetch", fetchMock)
    const client = seedIntegratedClient({ active: false })
    const onMount = vi.fn()

    render(
      <TestProviders client={client}>
        <AppShell>
          <MountTracker onMount={onMount} label="Library chrome" />
        </AppShell>
      </TestProviders>,
    )

    expect(onMount).toHaveBeenCalledTimes(1)
    expect(document.documentElement.hasAttribute("data-libmpv-playback")).toBe(false)
    expect(document.querySelector("[data-playback-iris]")).toBeNull()

    updatePlayerState(
      client,
      playerSnapshot({ active: true, playbackId: 1, positionMs: 1_000, durationMs: 120_000 }),
    )

    expect(onMount).toHaveBeenCalledTimes(1)
    expect(document.documentElement.hasAttribute("data-libmpv-playback")).toBe(true)
    const shell = requireElement(
      document.querySelector<HTMLDivElement>('[data-playback-iris="entering"]'),
      "entering iris shell",
    )
    expect(shell.hasAttribute("inert")).toBe(true)
    expect(screen.getByText("Library chrome")).toBeTruthy()

    const overlay = requireElement(
      document.querySelector<HTMLElement>('.libmpv-overlay[data-iris-phase="entering"]'),
      "entering overlay",
    )
    expect(overlay).toBeTruthy()
    const pauseButton = screen.getByRole("button", { name: "Pause" })
    fireEvent.click(pauseButton)
    expect(fetchMock).toHaveBeenCalled()

    const child = screen.getByText("Library chrome")
    act(() => {
      dispatchAnimationEnd(child, "playback-iris-enter")
      dispatchAnimationEnd(shell, "unrelated-animation")
      dispatchAnimationEnd(shell, "playback-iris-exit")
    })
    expect(document.querySelector('[data-playback-iris="entering"]')).not.toBeNull()

    act(() => {
      dispatchAnimationEnd(shell, "playback-iris-enter")
    })

    expect(screen.queryByText("Library chrome")).toBeNull()
    expect(document.querySelector("[data-playback-iris]")).toBeNull()
    expect(document.querySelector('.libmpv-overlay[data-iris-phase="active"]')).not.toBeNull()
    expect(document.documentElement.hasAttribute("data-libmpv-playback")).toBe(true)
  })

  it("runs radial iris exit via fallback timer and keeps browse shell mounted when settling to idle", () => {
    vi.useFakeTimers()
    stubMatchMedia(false)
    const client = seedIntegratedClient({ active: true })
    const onMount = vi.fn()

    render(
      <TestProviders client={client}>
        <AppShell>
          <MountTracker onMount={onMount} label="Library chrome" />
        </AppShell>
      </TestProviders>,
    )

    expect(onMount).toHaveBeenCalledTimes(0)
    expect(document.documentElement.hasAttribute("data-libmpv-playback")).toBe(true)

    updatePlayerState(client, playerSnapshot({ active: false }))

    expect(onMount).toHaveBeenCalledTimes(1)
    expect(document.documentElement.hasAttribute("data-libmpv-playback")).toBe(true)
    expect(document.querySelector(".libmpv-overlay")).toBeNull()
    const shell = requireElement(
      document.querySelector<HTMLDivElement>('[data-playback-iris="exiting"]'),
      "exiting iris shell",
    )
    expect(shell.hasAttribute("inert")).toBe(true)

    act(() => {
      vi.advanceTimersByTime(IRIS_EXIT_MS + IRIS_FALLBACK_BUFFER_MS)
    })

    expect(onMount).toHaveBeenCalledTimes(1)
    expect(document.documentElement.hasAttribute("data-libmpv-playback")).toBe(false)
    expect(document.querySelector("[data-playback-iris]")).toBeNull()
    const settledShell = requireElement(
      document.querySelector<HTMLDivElement>(".playback-iris-shell"),
      "settled browse shell",
    )
    expect(settledShell.hasAttribute("inert")).toBe(false)
    expect(screen.getByText("Library chrome")).toBeTruthy()
  })

  it("recovers cleanly across rapid play -> stop -> play interruptions without stuck masks", () => {
    vi.useFakeTimers()
    stubMatchMedia(false)
    const client = seedIntegratedClient({ active: false })

    render(
      <TestProviders client={client}>
        <AppShell>
          <div>Library chrome</div>
        </AppShell>
      </TestProviders>,
    )

    updatePlayerState(
      client,
      playerSnapshot({ active: true, playbackId: 1, positionMs: 500, durationMs: 60_000 }),
    )
    const enteringShell = requireElement(
      document.querySelector<HTMLDivElement>('[data-playback-iris="entering"]'),
      "initial entering iris shell",
    )
    expect(enteringShell.style.animationDelay).toBe("")

    act(() => {
      vi.advanceTimersByTime(250)
    })
    updatePlayerState(client, playerSnapshot({ active: false }))
    const exitingShell = requireElement(
      document.querySelector<HTMLDivElement>('[data-playback-iris="exiting"]'),
      "reversed exiting iris shell",
    )
    expect(Number.parseFloat(exitingShell.style.animationDelay)).toBeLessThan(0)
    expect(document.documentElement.hasAttribute("data-libmpv-playback")).toBe(true)

    act(() => {
      vi.advanceTimersByTime(250)
    })
    updatePlayerState(
      client,
      playerSnapshot({ active: true, playbackId: 2, positionMs: 500, durationMs: 60_000 }),
    )
    const reEnteringShell = requireElement(
      document.querySelector<HTMLDivElement>('[data-playback-iris="entering"]'),
      "re-entering iris shell",
    )
    const reEnterDelayMs = Number.parseFloat(reEnteringShell.style.animationDelay)
    expect(reEnterDelayMs).toBeLessThan(0)

    const remainingFallbackMs = Math.round(IRIS_ENTER_MS + reEnterDelayMs) + IRIS_FALLBACK_BUFFER_MS
    act(() => {
      vi.advanceTimersByTime(remainingFallbackMs - 100)
    })
    expect(document.querySelector('[data-playback-iris="entering"]')).not.toBeNull()

    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(document.querySelector("[data-playback-iris]")).toBeNull()
    expect(screen.queryByText("Library chrome")).toBeNull()
    expect(document.querySelector('.libmpv-overlay[data-iris-phase="active"]')).not.toBeNull()

    updatePlayerState(client, playerSnapshot({ active: false }))
    const finalExitShell = requireElement(
      document.querySelector<HTMLDivElement>('[data-playback-iris="exiting"]'),
      "fresh exiting iris shell",
    )
    expect(finalExitShell.style.animationDelay).toBe("")
    act(() => {
      vi.advanceTimersByTime(IRIS_EXIT_MS + IRIS_FALLBACK_BUFFER_MS)
    })
    expect(document.documentElement.hasAttribute("data-libmpv-playback")).toBe(false)
    expect(document.querySelector("[data-playback-iris]")).toBeNull()
    expect(screen.getByText("Library chrome")).toBeTruthy()
  })

  it("cuts instantly without iris when appearance reducedMotion is enabled", () => {
    vi.useFakeTimers()
    stubMatchMedia(false)
    const client = seedIntegratedClient({ active: false, reducedMotion: true })

    render(
      <TestProviders client={client}>
        <AppShell>
          <div>Library chrome</div>
        </AppShell>
      </TestProviders>,
    )

    updatePlayerState(
      client,
      playerSnapshot({ active: true, playbackId: 1, positionMs: 500, durationMs: 60_000 }),
    )

    expect(document.querySelector("[data-playback-iris]")).toBeNull()
    expect(screen.queryByText("Library chrome")).toBeNull()
    expect(document.querySelector('.libmpv-overlay[data-iris-phase="active"]')).not.toBeNull()
    expect(document.documentElement.hasAttribute("data-libmpv-playback")).toBe(true)

    updatePlayerState(client, playerSnapshot({ active: false }))

    expect(document.querySelector("[data-playback-iris]")).toBeNull()
    expect(document.documentElement.hasAttribute("data-libmpv-playback")).toBe(false)
    expect(screen.getByText("Library chrome")).toBeTruthy()
  })

  it("cuts instantly without iris when prefers-reduced-motion matches", () => {
    vi.useFakeTimers()
    stubMatchMedia(true)
    const client = seedIntegratedClient({ active: false, reducedMotion: false })

    render(
      <TestProviders client={client}>
        <AppShell>
          <div>Library chrome</div>
        </AppShell>
      </TestProviders>,
    )

    updatePlayerState(
      client,
      playerSnapshot({ active: true, playbackId: 1, positionMs: 500, durationMs: 60_000 }),
    )

    expect(document.querySelector("[data-playback-iris]")).toBeNull()
    expect(screen.queryByText("Library chrome")).toBeNull()
    expect(document.querySelector('.libmpv-overlay[data-iris-phase="active"]')).not.toBeNull()
  })

  it("leaves external mpv and audio-only playback unaffected", () => {
    vi.useFakeTimers()
    stubMatchMedia(false)
    const externalClient = seedIntegratedClient({ active: false, integratedLibmpvOverlay: false })

    const externalRender = render(
      <TestProviders client={externalClient}>
        <AppShell>
          <div>External browse chrome</div>
        </AppShell>
      </TestProviders>,
    )

    updatePlayerState(
      externalClient,
      playerSnapshot({ active: true, playbackId: 1, positionMs: 1_000, durationMs: 60_000 }),
    )

    expect(screen.getByText("External browse chrome")).toBeTruthy()
    expect(document.documentElement.hasAttribute("data-libmpv-playback")).toBe(false)
    expect(document.querySelector("[data-playback-iris]")).toBeNull()
    expect(document.querySelector(".libmpv-overlay")).toBeNull()
    externalRender.unmount()

    const audioClient = seedIntegratedClient({ active: false, integratedLibmpvOverlay: true })
    render(
      <TestProviders client={audioClient}>
        <AppShell>
          <div>Audio browse chrome</div>
        </AppShell>
      </TestProviders>,
    )

    updatePlayerState(
      audioClient,
      playerSnapshot({
        active: true,
        playbackId: 2,
        positionMs: 1_000,
        durationMs: 180_000,
        nowPlaying: {
          kind: "audio",
          mediaKind: "music",
          current: {
            itemId: "track-1",
            title: "Test Track",
            artists: ["Test Artist"],
            album: "Test Album",
            albumId: "album-1",
            artwork: null,
            discNumber: 1,
            trackNumber: 1,
            runtimeTicks: 1_800_000_000,
          },
          next: null,
          playlistItemId: "pl-1",
          index: 0,
          length: 1,
          canPrevious: false,
          canNext: false,
          phase: "playing",
        },
      }),
    )

    expect(screen.getByText("Audio browse chrome")).toBeTruthy()
    expect(document.documentElement.hasAttribute("data-libmpv-playback")).toBe(false)
    expect(document.querySelector("[data-playback-iris]")).toBeNull()
    expect(document.querySelector(".libmpv-overlay")).toBeNull()
  })
})
