import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { Route, Routes } from "react-router-dom"
import { afterEach, expect, test, vi } from "vitest"
import { api, type ClientSettings } from "@/lib/api"
import { createQueryClient, queryKeys } from "@/lib/query-client"
import { DEFAULT_VIEWING } from "@/lib/viewing"
import Settings from "@/routes/Settings"
import { appStatus } from "./support/fixtures"
import { clientSettingsFixture } from "./support/settings"
import { TestProviders } from "./test-utils"

const queryClient = createQueryClient()

afterEach(() => { vi.restoreAllMocks(); queryClient.clear() })

function page(route: string, platform: "windows" | "macos" = "windows", cached: (settings: ClientSettings) => ClientSettings = (settings) => settings) {
  const settings = clientSettingsFixture()
  settings.capabilities.platform = platform
  if (platform === "macos") {
    settings.capabilities.libmpv = false
    settings.client.player.playerBackend = "mpv"
    settings.defaults.client.player.playerBackend = "mpv"
  }
  queryClient.setQueryData(queryKeys.status, appStatus({ authenticated: true, serverUrl: "https://jellyfin.example", userId: "user" }))
  queryClient.setQueryData(queryKeys.settings, cached(settings))
  queryClient.setQueryData(queryKeys.viewing("https://jellyfin.example:user"), { ...DEFAULT_VIEWING })
  queryClient.setQueryData(queryKeys.home, { rows: [], continueWatching: [] })
  queryClient.setQueryData(queryKeys.ratingsStatus, { sources: [], selectionEnabled: false })
  render(<TestProviders client={queryClient} initialEntries={[route]}>
    <Routes><Route path="/settings/*" element={<Settings />} /></Routes>
  </TestProviders>)
  return settings
}

test.each([
  ["Subtitle size (%)", 50, 200],
])("%s blocks out-of-range saves and supports Discard", (label, min, max) => {
  page("/settings/audio-subtitles")
  const save = vi.spyOn(api.settingsPatch, "player")
  const input = screen.getByRole("spinbutton", { name: label }) as HTMLInputElement
  const original = input.value
  for (const value of ["", String(min - 1), String(max + 1), "1.5"]) {
    fireEvent.change(input, { target: { value } })
    expect(screen.getByRole("alert").textContent).toContain(`from ${min} to ${max}`)
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true)
  }
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Discard" }))
  expect(input.value).toBe(original)
  expect(screen.queryByRole("alert")).toBeNull()
})

test("visible labels operate switches", () => {
  page("/settings/playback")
  const toggle = screen.getByRole("switch", { name: "Spoiler protection" })
  const original = toggle.getAttribute("aria-checked")
  fireEvent.click(screen.getByText("Spoiler protection"))
  expect(toggle.getAttribute("aria-checked")).not.toBe(original)
})

test("shortcut drafts reject conflicts, Discard restores, and Save and Reset use the shelf workflow", async () => {
  const settings = page("/settings/player")
  const save = vi.spyOn(api.settingsPatch, "player").mockImplementation(async (player) => ({...settings, client:{...settings.client, player:{...settings.client.player, ...player, comfort: player.comfort ?? settings.client.player.comfort}}}))
  const recorder = screen.getByRole("button", {name:"Stop playback key"})
  fireEvent.click(recorder)
  fireEvent.keyDown(recorder, {key:"w"})
  expect(screen.getByRole("alert").textContent).toContain("conflicts")
  expect(screen.getByRole("button", {name:"Save"}).hasAttribute("disabled")).toBe(true)
  fireEvent.click(screen.getByRole("button", {name:"Discard"}))
  expect(recorder.textContent).toBe("Q")
  fireEvent.click(recorder)
  fireEvent.keyDown(recorder, {key:"x", ctrlKey:true})
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", {name:"Save"}))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({comfort:expect.objectContaining({stopKey:"Ctrl+x"})})))
  await waitFor(() => expect(screen.getByRole("button", {name:"Save"}).hasAttribute("disabled")).toBe(true))
  fireEvent.click(screen.getByRole("button", {name:"Restore defaults"}))
  expect(recorder.textContent).toBe("Q")
  expect(save).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole("button", {name:"Discard"}))
  expect(recorder.textContent).toBe("Ctrl + X")
})

test.each(["windows", "macos"] as const)("the watched-next recorder saves and clears combinations on %s", async (platform) => {
  const settings = page("/settings/player", platform)
  const save = vi.spyOn(api.settingsPatch, "player").mockImplementation(async (player) => ({...settings, client:{...settings.client, player:{...settings.client.player, ...player, comfort: player.comfort ?? settings.client.player.comfort}}}))
  const recorder = screen.getByRole("button", {name:"Mark watched key"})
  fireEvent.click(recorder)
  fireEvent.keyDown(recorder, {key:"w", metaKey:platform === "macos", ctrlKey:platform === "windows"})
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", {name:"Save"}))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({markWatchedNext:platform === "macos" ? "Meta+w" : "Ctrl+w"})))
  await waitFor(() => expect(screen.getByRole("button", {name:"Save"}).hasAttribute("disabled")).toBe(true))
  fireEvent.click(screen.getByRole("button", {name:"Clear mark watched key"}))
  fireEvent.click(screen.getByRole("button", {name:"Save"}))
  await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({markWatchedNext:null})))
})

test("Player saves a W/stop shortcut swap in one request", async () => {
  const settings = page("/settings/player")
  const save = vi.spyOn(api.settingsPatch, "player").mockImplementation(async (player) => ({...settings, client:{...settings.client, player:{...settings.client.player, ...player, comfort: player.comfort ?? settings.client.player.comfort}}}))
  const playbackSave = vi.spyOn(api.settingsPatch, "playback")
  const watched = screen.getByRole("button", {name:"Mark watched key"})
  const stop = screen.getByRole("button", {name:"Stop playback key"})
  fireEvent.click(watched)
  fireEvent.keyDown(watched, {key:"q"})
  expect(screen.getByRole("button", {name:"Save"}).hasAttribute("disabled")).toBe(true)
  fireEvent.click(stop)
  fireEvent.keyDown(stop, {key:"w"})
  expect(screen.queryByRole("alert")).toBeNull()
  fireEvent.click(screen.getByRole("button", {name:"Save"}))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({markWatchedNext:"q", comfort:expect.objectContaining({stopKey:"w"})})))
  expect(save).toHaveBeenCalledTimes(1)
  expect(playbackSave).not.toHaveBeenCalled()
})

function sortedKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map(sortedKeys) as T
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => [key, sortedKeys(entry)])) as T
}

test("Save clears the draft when the response orders keys differently from the cached settings", async () => {
  const settings = page("/settings/player", "windows", sortedKeys)
  const save = vi.spyOn(api.settingsPatch, "player").mockImplementation(async (player) => ({...settings, client:{...settings.client, player:{...settings.client.player, ...player, comfort:{...settings.client.player.comfort}, playerConfigured: true}}}))
  fireEvent.click(screen.getByRole("combobox", {name:"Player backend"}))
  fireEvent.click(await screen.findByRole("option", {name:"External mpv"}))
  fireEvent.change(screen.getByRole("textbox", {name:"mpv executable"}), {target:{value:"C:\\mpv\\mpv.exe"}})
  fireEvent.click(screen.getByRole("button", {name:"Save"}))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(screen.getByRole("button", {name:"Save"}).hasAttribute("disabled")).toBe(true))
})

test("External mpv shows only the mark-watched shortcut", async () => {
  page("/settings/player")
  fireEvent.click(screen.getByRole("combobox", {name:"Player backend"}))
  fireEvent.click(await screen.findByRole("option", {name:"External mpv"}))
  expect(screen.queryByRole("button", {name:"Stop playback key"})).toBeNull()
  expect(screen.queryByRole("spinbutton", {name:"Seek backward seconds"})).toBeNull()
  expect(screen.getAllByRole("button", {name:/^(?!Clear\b).+ key$/})).toEqual([screen.getByRole("button", {name:"Mark watched key"})])
})

test("the mpv file picker fills only its own request's path into the draft", async () => {
  page("/settings/player")
  fireEvent.click(screen.getByRole("combobox", {name:"Player backend"}))
  fireEvent.click(await screen.findByRole("option", {name:"External mpv"}))
  const picker = vi.spyOn(api.shell, "filePicker").mockImplementation(async (requestId) => ({ requestId, queued: true }))
  const choose = await screen.findByRole("button", {name:"Choose mpv executable"})
  fireEvent.click(choose)
  await waitFor(() => expect(picker).toHaveBeenCalledTimes(1))
  const requestId = picker.mock.calls[0]?.[0]
  const complete = (id: string | undefined, path: string) => window.dispatchEvent(new CustomEvent("mediaflick-desktop-shell", {
    detail: { type: "file-picker-completed", payload: { requestId: id, path, error: null } },
  }))

  complete("another-request", "C:/other/mpv.exe")
  expect((screen.getByRole("textbox", {name:"mpv executable"}) as HTMLInputElement).value).toBe("")
  complete(requestId, "C:/mpv/mpv.exe")

  await waitFor(() => expect((screen.getByRole("textbox", {name:"mpv executable"}) as HTMLInputElement).value).toBe("C:/mpv/mpv.exe"))
})

test("Playback Reset restores original streaming quality and saves it", async () => {
  const settings = page("/settings/playback", "windows", (cached) => ({
    ...cached,
    client: { ...cached.client, playback: { ...cached.client.playback, streamingQuality: "20_mbps" } },
  }))
  const save = vi.spyOn(api.settingsPatch, "playback").mockImplementation(async (playback) => ({ ...settings, client: { ...settings.client, playback: { ...settings.client.playback, ...playback } } }))
  fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ streamingQuality: "original" })))
})

test("Player Reset loads server-provided defaults rather than hardcoded constants", async () => {
  const settings = page("/settings/player", "windows", (cached) => ({
    ...cached,
    defaults: {
      ...cached.defaults,
      client: {
        ...cached.defaults.client,
        player: {
          ...cached.defaults.client.player,
          defaultFullscreen: "windowed",
          markWatchedNext: "n",
          comfort: { ...cached.defaults.client.player.comfort, stopKey: "z" },
        },
      },
    },
  }))
  const save = vi.spyOn(api.settingsPatch, "player").mockImplementation(async (player) => ({
    ...settings,
    client: { ...settings.client, player: { ...settings.client.player, ...player, comfort: player.comfort ?? settings.client.player.comfort } },
  }))
  fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
  expect(save).not.toHaveBeenCalled()
  expect(screen.getByRole("button", { name: "Mark watched key" }).textContent).toBe("N")
  expect(screen.getByRole("button", { name: "Stop playback key" }).textContent).toBe("Z")
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    defaultFullscreen: "fullscreen",
    markWatchedNext: "n",
    comfort: expect.objectContaining({ stopKey: "z" }),
  })))
})

test("Playback Reset loads server-provided defaults rather than hardcoded constants", async () => {
  const settings = page("/settings/playback", "windows", (cached) => ({
    ...cached,
    defaults: {
      ...cached.defaults,
      client: {
        ...cached.defaults.client,
        playback: {
          ...cached.defaults.client.playback,
          streamingQuality: "10_mbps",
          skipIntro: "always",
        },
      },
    },
  }))
  const save = vi.spyOn(api.settingsPatch, "playback").mockImplementation(async (playback) => ({
    ...settings,
    client: { ...settings.client, playback: { ...settings.client.playback, ...playback } },
  }))
  fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    streamingQuality: "10_mbps",
    skipIntro: "always",
  })))
})

test("General Reset loads server-provided defaults without touching Appearance-owned showScrollbars", async () => {
  const settings = page("/settings/general", "windows", (cached) => ({
    ...cached,
    client: {
      ...cached.client,
      application: { ...cached.client.application, showScrollbars: false },
    },
    defaults: {
      ...cached.defaults,
      client: {
        ...cached.defaults.client,
        application: {
          closeBehavior: "minimize_window",
          showScrollbars: true,
          logLevel: "warn",
          language: null,
        },
      },
    },
  }))
  const save = vi.spyOn(api.settingsPatch, "application").mockImplementation(async (application) => ({
    ...settings,
    client: { ...settings.client, application: { ...settings.client.application, ...application } },
  }))
  fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    closeBehavior: "minimize_window",
    showScrollbars: false,
    logLevel: "warn",
    language: null,
  }))
})

test("Appearance Reset loads server-provided defaults rather than hardcoded constants", async () => {
  const settings = page("/settings/appearance", "windows", (cached) => ({
    ...cached,
    defaults: {
      ...cached.defaults,
      appearance: {
        ...cached.defaults.appearance,
        accent: "amber",
        density: "compact",
        artworkIntensity: 75,
        reducedMotion: true,
      },
    },
  }))
  const save = vi.spyOn(api.settingsPatch, "appearance").mockImplementation(async (appearance) => ({
    ...settings,
    appearance: { ...settings.appearance, ...appearance },
  }))
  fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
  expect(save).not.toHaveBeenCalled()
  expect((screen.getByRole("spinbutton", { name: "Artwork intensity" }) as HTMLInputElement).value).toBe("75")
  expect(screen.getByRole("switch", { name: "Reduce motion" }).getAttribute("aria-checked")).toBe("true")
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    accent: "amber",
    density: "compact",
    artworkIntensity: 75,
    reducedMotion: true,
  })))
})

test("switching to External mpv ignores hidden built-in shortcut conflicts and invalid hidden comfort numbers on Save", async () => {
  const settings = page("/settings/player")
  const save = vi.spyOn(api.settingsPatch, "player").mockImplementation(async (player) => ({
    ...settings,
    client: {
      ...settings.client,
      player: {
        ...settings.client.player,
        playerBackend: player.playerBackend ?? settings.client.player.playerBackend,
        mpvPath: player.mpvPath,
        defaultFullscreen: player.defaultFullscreen ?? settings.client.player.defaultFullscreen,
        markWatchedNext: player.markWatchedNext,
        comfort: player.comfort ?? settings.client.player.comfort,
        audioPassthrough: player.audioPassthrough ?? settings.client.player.audioPassthrough,
      },
    },
  }))

  const stopRecorder = screen.getByRole("button", { name: "Stop playback key" })
  fireEvent.click(stopRecorder)
  fireEvent.keyDown(stopRecorder, { key: "k" })
  fireEvent.change(screen.getByRole("spinbutton", { name: "Seek backward seconds" }), { target: { value: "0" } })
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true)

  fireEvent.click(screen.getByRole("combobox", { name: "Player backend" }))
  fireEvent.click(await screen.findByRole("option", { name: "External mpv" }))

  const saveButton = screen.getByRole("button", { name: "Save" })
  expect(saveButton.hasAttribute("disabled")).toBe(false)
  fireEvent.click(saveButton)

  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    playerBackend: "mpv",
    comfort: null,
  }))
})

test("General preserves recovery and restart-required notices across Save and unrelated saves", async () => {
  const recoveries = [{ area: "Application settings", restoredBackup: true }]
  const initial = page("/settings/general", "windows", (cached) => ({
    ...cached,
    recoveries,
  }))
  const save = vi.spyOn(api.settingsPatch, "application").mockImplementation(async (application) => ({
    ...initial,
    client: { ...initial.client, application: { ...initial.client.application, ...application } },
    recoveries,
    restartRequired: { logLevel: application.logLevel !== "debug", playerBackend: false },
  }))

  expect(screen.getByText(/Application settings: the last valid backup was restored\./)).toBeTruthy()

  fireEvent.click(screen.getByRole("combobox", { name: "Log level" }))
  fireEvent.click(await screen.findByRole("option", { name: "Warn" }))
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true))
  expect(screen.getByText("Log-level changes apply after restarting MediaFlick.")).toBeTruthy()
  expect(screen.getByText(/Application settings: the last valid backup was restored\./)).toBeTruthy()

  fireEvent.click(screen.getByRole("combobox", { name: "Close behavior" }))
  fireEvent.click(await screen.findByRole("option", { name: "Minimize window" }))
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  expect(screen.getByText("Log-level changes apply after restarting MediaFlick.")).toBeTruthy()
  expect(screen.getByText(/Application settings: the last valid backup was restored\./)).toBeTruthy()

  fireEvent.click(screen.getByRole("combobox", { name: "Log level" }))
  fireEvent.click(await screen.findByRole("option", { name: "Debug" }))
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(3))
  await waitFor(() => expect(screen.queryByText("Log-level changes apply after restarting MediaFlick.")).toBeNull())
})

test("Player settings displays detected libmpv version only when built-in libmpv is selected and detected", async () => {
  page("/settings/player", "windows", (cached) => ({
    ...cached,
    capabilities: { ...cached.capabilities, libmpv: true, libmpvVersion: "0.42.0" },
    client: { ...cached.client, player: { ...cached.client.player, playerBackend: "libmpv", mpvVersion: "0.41.0" } },
  }))

  expect(screen.getByText("libmpv version")).toBeTruthy()
  expect(screen.getByText("0.42.0")).toBeTruthy()
  expect(screen.queryByText("mpv version")).toBeNull()

  fireEvent.click(screen.getByRole("combobox", { name: "Player backend" }))
  fireEvent.click(await screen.findByRole("option", { name: "External mpv" }))

  expect(screen.queryByText("libmpv version")).toBeNull()
  expect(screen.getByText("mpv version")).toBeTruthy()
  expect(screen.getByText("0.41.0")).toBeTruthy()
})

test("Player settings hides version rows when versions are null", async () => {
  page("/settings/player", "windows", (cached) => ({
    ...cached,
    capabilities: { ...cached.capabilities, libmpv: true, libmpvVersion: null },
    client: { ...cached.client, player: { ...cached.client.player, playerBackend: "libmpv", mpvVersion: null } },
  }))

  expect(screen.queryByText("libmpv version")).toBeNull()
  fireEvent.click(screen.getByRole("combobox", { name: "Player backend" }))
  fireEvent.click(await screen.findByRole("option", { name: "External mpv" }))
  expect(screen.queryByText("mpv version")).toBeNull()
})

test("Player settings hides stale external mpv version while mpvPath draft is unsaved and updates after save", async () => {
  const initial = page("/settings/player", "windows", (cached) => ({
    ...cached,
    client: {
      ...cached.client,
      player: {
        ...cached.client.player,
        playerBackend: "mpv",
        mpvPath: "/usr/bin/mpv",
        mpvVersion: "0.41.0",
      },
    },
  }))
  const save = vi.spyOn(api.settingsPatch, "player").mockImplementation(async (player) => ({
    ...initial,
    client: {
      ...initial.client,
      player: {
        ...initial.client.player,
        ...player,
        comfort: player.comfort ?? initial.client.player.comfort,
        mpvVersion: "0.42.0-custom",
      },
    },
  }))

  expect(screen.getByText("mpv version")).toBeTruthy()
  expect(screen.getByText("0.41.0")).toBeTruthy()

  fireEvent.change(screen.getByRole("textbox", { name: "mpv executable" }), {
    target: { value: "/opt/mpv/bin/mpv" },
  })
  expect(screen.queryByText("mpv version")).toBeNull()
  expect(screen.queryByText("0.41.0")).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  expect(await screen.findByText("mpv version")).toBeTruthy()
  expect(screen.getByText("0.42.0-custom")).toBeTruthy()
})

test("Player settings renders libmpv build flags collapsed by default, toggles cleanly without dirtying the form, and hides for external mpv", async () => {
  const flags = "-Dlibmpv=true -Dvulkan=enabled -Dcuda-hwaccel=enabled"
  page("/settings/player", "windows", (cached) => ({
    ...cached,
    capabilities: {
      ...cached.capabilities,
      libmpv: true,
      libmpvVersion: "0.42.0",
      libmpvBuildFlags: flags,
    },
    client: { ...cached.client, player: { ...cached.client.player, playerBackend: "libmpv" } },
  }))

  const toggle = screen.getByRole("button", { name: "Build flags" })
  expect(toggle.getAttribute("aria-expanded")).toBe("false")
  expect(toggle.getAttribute("aria-controls")).toBe("libmpv-build-flags")
  expect(document.getElementById("libmpv-build-flags")).toBeNull()
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true)

  fireEvent.click(toggle)
  expect(toggle.getAttribute("aria-expanded")).toBe("true")
  const panel = document.getElementById("libmpv-build-flags")
  expect(panel).not.toBeNull()
  expect(panel?.textContent).toBe(flags)
  const tokens = [...(panel?.querySelectorAll("span") ?? [])]
  expect(tokens.map((node) => node.textContent)).toEqual(flags.split(" "))
  for (const token of tokens) {
    expect(token.className).toContain("inline-block")
    expect(token.className).toContain("max-w-full")
    expect(token.className).toMatch(/wrap-anywhere|\[overflow-wrap:anywhere\]/)
  }
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true)

  fireEvent.click(toggle)
  expect(toggle.getAttribute("aria-expanded")).toBe("false")
  expect(document.getElementById("libmpv-build-flags")).toBeNull()
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true)

  fireEvent.click(screen.getByRole("combobox", { name: "Player backend" }))
  fireEvent.click(await screen.findByRole("option", { name: "External mpv" }))
  expect(screen.queryByRole("button", { name: "Build flags" })).toBeNull()
})

test("Player settings hides libmpv build flags when null or libmpv is unavailable", () => {
  page("/settings/player", "windows", (cached) => ({
    ...cached,
    capabilities: { ...cached.capabilities, libmpv: true, libmpvVersion: "0.42.0", libmpvBuildFlags: null },
    client: { ...cached.client, player: { ...cached.client.player, playerBackend: "libmpv" } },
  }))
  expect(screen.queryByRole("button", { name: "Build flags" })).toBeNull()
  queryClient.clear()

  page("/settings/player", "macos", (cached) => ({
    ...cached,
    capabilities: { ...cached.capabilities, libmpv: false, libmpvVersion: null, libmpvBuildFlags: "-Dlibmpv=true" },
  }))
  expect(screen.queryByRole("button", { name: "Build flags" })).toBeNull()
})
