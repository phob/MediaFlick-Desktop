import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { Route, Routes, useLocation } from "react-router-dom"
import { afterEach, describe, expect, test, vi } from "vitest"
import { api, type ClientSettings, type ViewingSettings } from "@/lib/api"
import { createQueryClient, queryKeys } from "@/lib/query-client"
import { DEFAULT_VIEWING } from "@/lib/viewing"
import Settings from "@/routes/Settings"
import { appStatus, librariesResponse } from "./support/fixtures"
import { clientSettingsFixture } from "./support/settings"
import { TestProviders } from "./test-utils"

const ACCOUNT = "https://jellyfin.example:user-1"

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="pathname">{location.pathname}</output>
}

function makeRichSettings(): ClientSettings {
  const base = clientSettingsFixture()
  return {
    ...base,
    client: {
      player: {
        ...base.client.player,
        playerBackend: "libmpv",
        defaultFullscreen: "windowed",
        audioPassthrough: true,
        markWatchedNext: "n",
        comfort: {
          ...base.client.player.comfort,
          subtitleSize: 130,
          subtitleOutline: 4,
          subtitleBackground: 40,
          subtitlePosition: 85,
          seekBackSeconds: 15,
          seekForwardSeconds: 25,
          stopKey: "x",
        },
      },
      playback: {
        streamingQuality: "20_mbps",
        skipIntro: "always",
        skipCredits: "disabled",
        skipRecap: "hidden",
        skipCommercial: "always",
      },
      application: {
        closeBehavior: "minimize_window",
        showScrollbars: true,
        logLevel: "warn",
        language: "en",
      },
    },
    appearance: {
      ...base.appearance,
      accent: "cobalt",
      density: "compact",
      artworkIntensity: 70,
      backdropIntensity: 60,
      reducedMotion: true,
      cardPreviews: false,
      showMediaInfo: false,
      ratingSources: ["imdb"],
    },
  }
}

function makeRichViewing(): ViewingSettings {
  return {
    ...DEFAULT_VIEWING,
    spoilerProtection: true,
    nextEpisode: "ask",
    countdownSeconds: 25,
    episodeLimit: 4,
    resumeRewindSeconds: 10,
    playbackEpisodeOrder: "unwatched",
    seriesNextUpOrder: "sequential",
    audioLanguages: ["ja", "en"],
    subtitleLanguages: ["en"],
    preferOriginalAudio: true,
    subtitleMode: "foreignAudio",
    textScale: 125,
    posterSize: 200,
    previewDelayMs: 900,
    startupDestination: "calendar",
    rememberFilters: false,
    hideWatched: true,
  }
}

function renderSettings(
  route: string,
  options: {
    authenticated?: boolean
    settings?: ClientSettings
    viewing?: ViewingSettings
  } = {},
) {
  const authenticated = options.authenticated ?? true
  const initialSettings = options.settings ?? makeRichSettings()
  const initialViewing = options.viewing ?? makeRichViewing()
  const client = createQueryClient()
  client.setQueryDefaults(queryKeys.status, { staleTime: Infinity })
  client.setQueryDefaults(queryKeys.settings, { staleTime: Infinity })
  client.setQueryDefaults(queryKeys.root("viewing"), { staleTime: Infinity })
  client.setQueryDefaults(queryKeys.libraries, { staleTime: Infinity })
  client.setQueryData(
    queryKeys.status,
    appStatus(
      authenticated
        ? { authenticated: true, serverUrl: "https://jellyfin.example", userId: "user-1", userName: "Alice" }
        : { authenticated: false, serverUrl: null, userId: null, userName: null },
    ),
  )
  client.setQueryData(queryKeys.settings, initialSettings)
  if (authenticated) {
    client.setQueryData(queryKeys.viewing(ACCOUNT), initialViewing)
    client.setQueryData(queryKeys.libraries, librariesResponse())
    client.setQueryData(queryKeys.home, { rows: [], continueWatching: [] })
    client.setQueryData(queryKeys.ratingsStatus, { sources: [], selectionEnabled: false })
  }
  const rendered = render(
    <TestProviders client={client} initialEntries={[route]}>
      <Routes>
        <Route path="/settings/*" element={<Settings />} />
      </Routes>
      <LocationProbe />
    </TestProviders>,
  )
  return { client, initialSettings, initialViewing, unmount: rendered.unmount }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("Settings information architecture and redirects", () => {
  test("renders 4 intent groups and 9 tabs in order with /settings landing on /settings/playback", () => {
    renderSettings("/settings")
    expect(screen.getByTestId("pathname").textContent).toBe("/settings/playback")
    const nav = screen.getByRole("navigation", { name: "Settings navigation" })
    const groups = [...nav.querySelectorAll(".settings-nav-group")].map((node) => node.textContent)
    expect(groups).toEqual(["Watching", "Interface", "Integrations", "App"])
    const links = within(nav).getAllByRole("link").map((link) => ({
      name: link.textContent,
      href: link.getAttribute("href"),
    }))
    expect(links).toEqual([
      { name: "Playback", href: "/settings/playback" },
      { name: "Audio & Subtitles", href: "/settings/audio-subtitles" },
      { name: "Player & Controls", href: "/settings/player" },
      { name: "Appearance", href: "/settings/appearance" },
      { name: "Home", href: "/settings/home" },
      { name: "Collections", href: "/settings/collections" },
      { name: "MediaFlick Companion", href: "/settings/integrations/companion" },
      { name: "Letterboxd", href: "/settings/integrations/letterboxd" },
      { name: "General", href: "/settings/general" },
    ])
  })

  test.each([
    ["/settings/client/player", "/settings/player"],
    ["/settings/client/playback", "/settings/playback"],
    ["/settings/client/application", "/settings/general"],
    ["/settings/viewing", "/settings/playback"],
  ])("redirects legacy %s to %s", (legacyPath, canonicalPath) => {
    renderSettings(legacyPath)
    expect(screen.getByTestId("pathname").textContent).toBe(canonicalPath)
  })
})

describe("Pre-sign-in accessibility across reorganized Settings", () => {
  test("keeps Playback, Audio & Subtitles, Player & Controls, Appearance, and General enabled while locking account-only tabs", () => {
    renderSettings("/settings", { authenticated: false })
    expect(screen.getByTestId("pathname").textContent).toBe("/settings/playback")
    const nav = screen.getByRole("navigation", { name: "Settings navigation" })
    for (const name of ["Playback", "Audio & Subtitles", "Player & Controls", "Appearance", "General"]) {
      expect(within(nav).getByRole("link", { name }).getAttribute("aria-disabled")).toBeNull()
    }
    for (const name of ["Home", "Collections", "MediaFlick Companion", "Letterboxd"]) {
      expect(within(nav).getByRole("link", { name }).getAttribute("aria-disabled")).toBe("true")
    }
  })

  test("Appearance allows editing and saving Show scrollbars while signed out with an inline account notice", async () => {
    const base = clientSettingsFixture()
    renderSettings("/settings/appearance", { authenticated: false, settings: base })
    expect(screen.queryByText("Sign in required")).toBeNull()
    expect(screen.getByText("Sign in to change these settings.")).toBeTruthy()
    expect(screen.queryByRole("switch", { name: "Reduce motion" })).toBeNull()
    const appSave = vi.spyOn(api.settingsPatch, "application").mockImplementation(async (patch) => ({
      ...base,
      client: { ...base.client, application: { ...base.client.application, ...patch } },
    }))
    const appearanceSave = vi.spyOn(api.settingsPatch, "appearance")
    const viewingSave = vi.spyOn(api, "saveViewing")

    const scrollbars = screen.getByRole("switch", { name: "Show scrollbars" })
    fireEvent.click(scrollbars)
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(appSave).toHaveBeenCalledWith(expect.objectContaining({ showScrollbars: true })))
    expect(appearanceSave).not.toHaveBeenCalled()
    expect(viewingSave).not.toHaveBeenCalled()
  })

  test.each([
    ["/settings/home", "Home"],
    ["/settings/collections", "Collections"],
    ["/settings/integrations/companion", "MediaFlick Companion"],
    ["/settings/integrations/letterboxd", "Letterboxd"],
  ])("shows Sign in required on %s while signed out", (route) => {
    renderSettings(route, { authenticated: false })
    expect(screen.getByText("Sign in required")).toBeTruthy()
  })

  test.each([
    "/settings/playback",
    "/settings/audio-subtitles",
    "/settings/player",
    "/settings/appearance",
    "/settings/general",
  ])("every description a control on %s names is on the page", async (route) => {
    renderSettings(route)
    await waitFor(() => expect(document.querySelectorAll("[aria-describedby]").length).toBeGreaterThan(0))
    const missing = [...document.querySelectorAll("[aria-describedby]")].flatMap((control) =>
      control.getAttribute("aria-describedby")?.split(/\s+/).filter((id) => !document.getElementById(id)) ?? [])
    expect(missing).toEqual([])
  })

  test("Audio & Subtitles shows comma-separated language-code guidance and Player & Controls describes the executable field", async () => {
    const { unmount } = renderSettings("/settings/audio-subtitles")
    const audioInput = screen.getByRole("textbox", { name: "Audio languages" })
    const subtitleInput = screen.getByRole("textbox", { name: "Subtitle languages" })
    expect(audioInput.getAttribute("aria-describedby")).toContain("settings-audio-languages-help")
    expect(subtitleInput.getAttribute("aria-describedby")).toContain("settings-subtitle-languages-help")
    expect(screen.getAllByText(/such as en, de, ja/)).toHaveLength(2)
    unmount()

    renderSettings("/settings/player")
    fireEvent.click(screen.getByRole("combobox", { name: "Player backend" }))
    fireEvent.click(await screen.findByRole("option", { name: "External mpv" }))
    expect(screen.getByRole("textbox", { name: "mpv executable" }).getAttribute("aria-describedby")).toBe("mpv-path-help")
    expect(screen.getByText("Choose mpv.exe or use the installer.").id).toBe("mpv-path-help")
  })
})

describe("Strict scoped Save and Reset across split stores", () => {
  test("Playback Reset + Save preserves Audio & Subtitles, Player & Controls, Appearance, and General fields", async () => {
    const { initialSettings, initialViewing } = renderSettings("/settings/playback")
    let currentSettings = initialSettings
    let currentViewing = initialViewing
    const playbackPatch = vi.spyOn(api.settingsPatch, "playback").mockImplementation(async (patch) => {
      currentSettings = { ...currentSettings, client: { ...currentSettings.client, playback: { ...patch } } }
      return currentSettings
    })
    const playerPatch = vi.spyOn(api.settingsPatch, "player").mockImplementation(async (patch) => {
      currentSettings = {
        ...currentSettings,
        client: {
          ...currentSettings.client,
          player: {
            ...currentSettings.client.player,
            ...patch,
            comfort: patch.comfort ?? currentSettings.client.player.comfort,
          },
        },
      }
      return currentSettings
    })
    const appPatch = vi.spyOn(api.settingsPatch, "application")
    const appearancePatch = vi.spyOn(api.settingsPatch, "appearance")
    vi.spyOn(api, "viewing").mockImplementation(async () => ({ ...currentViewing }))
    const viewingPatch = vi.spyOn(api, "saveViewing").mockImplementation(async (patch) => {
      currentViewing = { ...currentViewing, ...patch }
      return currentViewing
    })

    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
    fireEvent.click(screen.getByRole("button", { name: "Save" }))

    await waitFor(() => expect(playbackPatch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(playerPatch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(viewingPatch).toHaveBeenCalledTimes(1))
    expect(appPatch).not.toHaveBeenCalled()
    expect(appearancePatch).not.toHaveBeenCalled()

    expect(playerPatch).toHaveBeenCalledWith(expect.objectContaining({
      defaultFullscreen: "fullscreen",
      audioPassthrough: true,
      markWatchedNext: "n",
      comfort: expect.objectContaining({
        subtitleSize: 130,
        seekBackSeconds: 15,
        stopKey: "x",
      }),
    }))
    expect(viewingPatch).toHaveBeenCalledWith(expect.objectContaining({
      spoilerProtection: false,
      nextEpisode: "auto",
      countdownSeconds: 10,
      episodeLimit: 0,
      resumeRewindSeconds: 0,
      playbackEpisodeOrder: "sequential",
      seriesNextUpOrder: "unwatched",
      audioLanguages: ["ja", "en"],
      subtitleLanguages: ["en"],
      preferOriginalAudio: true,
      subtitleMode: "foreignAudio",
      textScale: 125,
      posterSize: 200,
      previewDelayMs: 900,
      rememberFilters: false,
      hideWatched: true,
    }))
    expect(viewingPatch.mock.calls[0]?.[0]).not.toHaveProperty("startupDestination")
  })

  test("Audio & Subtitles Reset + Save preserves Playback, Player & Controls, Appearance, and General fields", async () => {
    const { initialSettings, initialViewing } = renderSettings("/settings/audio-subtitles")
    let currentSettings = initialSettings
    let currentViewing = initialViewing
    const playerPatch = vi.spyOn(api.settingsPatch, "player").mockImplementation(async (patch) => {
      currentSettings = {
        ...currentSettings,
        client: {
          ...currentSettings.client,
          player: {
            ...currentSettings.client.player,
            ...patch,
            comfort: patch.comfort ?? currentSettings.client.player.comfort,
          },
        },
      }
      return currentSettings
    })
    const playbackPatch = vi.spyOn(api.settingsPatch, "playback")
    const appPatch = vi.spyOn(api.settingsPatch, "application")
    vi.spyOn(api, "viewing").mockImplementation(async () => ({ ...currentViewing }))
    const viewingPatch = vi.spyOn(api, "saveViewing").mockImplementation(async (patch) => {
      currentViewing = { ...currentViewing, ...patch }
      return currentViewing
    })

    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
    fireEvent.click(screen.getByRole("button", { name: "Save" }))

    await waitFor(() => expect(playerPatch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(viewingPatch).toHaveBeenCalledTimes(1))
    expect(playbackPatch).not.toHaveBeenCalled()
    expect(appPatch).not.toHaveBeenCalled()

    expect(playerPatch).toHaveBeenCalledWith(expect.objectContaining({
      audioPassthrough: false,
      defaultFullscreen: "windowed",
      markWatchedNext: "n",
      comfort: expect.objectContaining({
        subtitleSize: 100,
        subtitleOutline: 3,
        subtitleBackground: 0,
        subtitlePosition: 100,
        seekBackSeconds: 15,
        seekForwardSeconds: 25,
        stopKey: "x",
      }),
    }))
    expect(viewingPatch).toHaveBeenCalledWith(expect.objectContaining({
      audioLanguages: [],
      subtitleLanguages: [],
      preferOriginalAudio: false,
      subtitleMode: "server",
      spoilerProtection: true,
      episodeLimit: 4,
      textScale: 125,
      posterSize: 200,
      previewDelayMs: 900,
      hideWatched: true,
    }))
  })

  test("Player & Controls Reset + Save preserves Playback defaultFullscreen and Audio & Subtitles comfort + passthrough", async () => {
    const { initialSettings } = renderSettings("/settings/player")
    let currentSettings = initialSettings
    const playerPatch = vi.spyOn(api.settingsPatch, "player").mockImplementation(async (patch) => {
      currentSettings = {
        ...currentSettings,
        client: {
          ...currentSettings.client,
          player: {
            ...currentSettings.client.player,
            ...patch,
            comfort: patch.comfort ?? currentSettings.client.player.comfort,
          },
        },
      }
      return currentSettings
    })

    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
    fireEvent.click(screen.getByRole("button", { name: "Save" }))

    await waitFor(() => expect(playerPatch).toHaveBeenCalledTimes(1))
    expect(playerPatch).toHaveBeenCalledWith(expect.objectContaining({
      defaultFullscreen: "windowed",
      audioPassthrough: true,
      markWatchedNext: "w",
      comfort: expect.objectContaining({
        subtitleSize: 130,
        subtitleOutline: 4,
        subtitleBackground: 40,
        subtitlePosition: 85,
        seekBackSeconds: 10,
        seekForwardSeconds: 30,
        stopKey: "q",
      }),
    }))
  })

  test("Appearance Reset + Save preserves General application fields and non-Appearance viewing fields", async () => {
    const { initialSettings, initialViewing } = renderSettings("/settings/appearance")
    let currentSettings = initialSettings
    let currentViewing = initialViewing
    const appearancePatch = vi.spyOn(api.settingsPatch, "appearance").mockImplementation(async (patch) => {
      currentSettings = { ...currentSettings, appearance: { ...patch } }
      return currentSettings
    })
    const appPatch = vi.spyOn(api.settingsPatch, "application").mockImplementation(async (patch) => {
      currentSettings = { ...currentSettings, client: { ...currentSettings.client, application: { ...patch } } }
      return currentSettings
    })
    vi.spyOn(api, "viewing").mockImplementation(async () => ({ ...currentViewing }))
    const viewingPatch = vi.spyOn(api, "saveViewing").mockImplementation(async (patch) => {
      currentViewing = { ...currentViewing, ...patch }
      return currentViewing
    })

    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
    fireEvent.click(screen.getByRole("button", { name: "Save" }))

    await waitFor(() => expect(appearancePatch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(appPatch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(viewingPatch).toHaveBeenCalledTimes(1))

    expect(appPatch).toHaveBeenCalledWith({
      showScrollbars: false,
      closeBehavior: "minimize_window",
      logLevel: "warn",
      language: "en",
    })
    expect(viewingPatch).toHaveBeenCalledWith(expect.objectContaining({
      textScale: 100,
      posterSize: 168,
      previewDelayMs: 550,
      spoilerProtection: true,
      audioLanguages: ["ja", "en"],
      hideWatched: true,
      rememberFilters: false,
    }))
    expect(viewingPatch.mock.calls[0]?.[0]).not.toHaveProperty("startupDestination")
  })

  test("General Reset + Save preserves Appearance showScrollbars and non-General viewing fields", async () => {
    const { initialSettings, initialViewing } = renderSettings("/settings/general")
    let currentSettings = initialSettings
    let currentViewing = initialViewing
    const appPatch = vi.spyOn(api.settingsPatch, "application").mockImplementation(async (patch) => {
      currentSettings = { ...currentSettings, client: { ...currentSettings.client, application: { ...patch } } }
      return currentSettings
    })
    vi.spyOn(api, "viewing").mockImplementation(async () => ({ ...currentViewing }))
    const viewingPatch = vi.spyOn(api, "saveViewing").mockImplementation(async (patch) => {
      currentViewing = { ...currentViewing, ...patch }
      return currentViewing
    })

    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
    fireEvent.click(screen.getByRole("button", { name: "Save" }))

    await waitFor(() => expect(appPatch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(viewingPatch).toHaveBeenCalledTimes(1))

    expect(appPatch).toHaveBeenCalledWith({
      showScrollbars: true,
      closeBehavior: "exit_app",
      logLevel: "debug",
      language: null,
    })
    expect(viewingPatch).toHaveBeenCalledWith(expect.objectContaining({
      startupDestination: "home",
      rememberFilters: true,
      hideWatched: false,
      spoilerProtection: true,
      audioLanguages: ["ja", "en"],
      textScale: 125,
      posterSize: 200,
      previewDelayMs: 900,
    }))
  })

  test("General save preserves server startupDestination when cached viewing is stale", async () => {
    const staleViewing: ViewingSettings = { ...makeRichViewing(), startupDestination: "home" }
    const serverViewing: ViewingSettings = { ...staleViewing, startupDestination: { library: "movies-lib" } }
    const { client } = renderSettings("/settings/general", { viewing: staleViewing })
    client.setQueryData(queryKeys.libraries, {
      libraries: [
        {
          id: "movies-lib",
          name: "Movies",
          kind: "movies",
          membershipPending: false,
          browse: { sorts: ["name"], filters: [], letterIndex: true },
        },
      ],
    })
    let currentViewing = serverViewing
    vi.spyOn(api, "viewing").mockImplementation(async () => ({ ...currentViewing }))
    const viewingPatch = vi.spyOn(api, "saveViewing").mockImplementation(async (patch) => {
      currentViewing = { ...currentViewing, ...patch }
      return currentViewing
    })

    fireEvent.click(screen.getByRole("switch", { name: "Hide watched by default" }))
    fireEvent.click(screen.getByRole("button", { name: "Save" }))

    await waitFor(() => expect(viewingPatch).toHaveBeenCalledTimes(1))
    expect(viewingPatch.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ hideWatched: false }))
    expect(viewingPatch.mock.calls[0]?.[0]).not.toHaveProperty("startupDestination")
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Startup destination" }).textContent).toContain("Movies"),
    )
  })
})
