import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClientProvider } from "@tanstack/react-query"
import { Route, Routes } from "react-router-dom"
import { afterEach, describe, expect, test, vi } from "vitest"
import { toast } from "sonner"
import { api, type LocaleOverride } from "@/lib/api"
import { I18nProvider, useI18n } from "@/lib/i18n"
import { queryKeys } from "@/lib/query-client"
import Settings from "@/routes/Settings"
import { appStatus } from "./support/fixtures"
import { clientSettingsFixture } from "./support/settings"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"

function Probe() {
  const { locale, t, tPlural } = useI18n()
  return (
    <div>
      <span data-testid="locale">{locale}</span>
      <span data-testid="title">{t("settings.application.language.rowTitle")}</span>
      <span data-testid="fallback">{t("settings.application.language.systemDefault")}</span>
      <span data-testid="plural">{tPlural("common.itemCount", 1)}</span>
    </div>
  )
}

function inactiveOverride(): LocaleOverride {
  return {
    active: false,
    sourceLabel: null,
    locale: null,
    entries: {},
    parseError: null,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  document.documentElement.lang = "en"
})

describe("I18nProvider", () => {
  test("renders no preview badge when no override is active", async () => {
    const client = testQueryClient()
    client.setQueryData(queryKeys.settings, clientSettingsFixture())
    vi.spyOn(api.i18n, "override").mockResolvedValue(inactiveOverride())

    render(
      <QueryClientProvider client={client}>
        <I18nProvider>
          <Probe />
        </I18nProvider>
      </QueryClientProvider>,
    )

    await waitFor(() => expect(screen.getByTestId("title").textContent).toBe("Display language"))
    expect(document.documentElement.lang).toBe("en")
    expect(screen.queryByRole("region", { name: "Locale preview" })).toBeNull()
  })

  test("applies active override, updates html lang, falls back per-key, and reloads live via button and shortcut", async () => {
    const client = testQueryClient()
    client.setQueryData(queryKeys.settings, clientSettingsFixture())
    const overrideSpy = vi
      .spyOn(api.i18n, "override")
      .mockResolvedValueOnce({
        active: true,
        sourceLabel: "zh-CN.json",
        locale: "zh-CN",
        entries: {
          "settings.application.language.rowTitle": "界面语言",
          "common.itemCount_other": "{{count}} 个项目",
        },
        parseError: null,
      })
      .mockResolvedValueOnce({
        active: true,
        sourceLabel: "zh-CN.json",
        locale: "zh-CN",
        entries: {
          "settings.application.language.rowTitle": "界面显示语言",
          "common.itemCount_other": "{{count}} 项",
        },
        parseError: null,
      })
      .mockResolvedValueOnce({
        active: true,
        sourceLabel: "zh-CN.json",
        locale: "zh-CN",
        entries: {
          "settings.application.language.rowTitle": "快捷键更新",
        },
        parseError: null,
      })

    render(
      <QueryClientProvider client={client}>
        <I18nProvider>
          <Probe />
        </I18nProvider>
      </QueryClientProvider>,
    )

    await waitFor(() => expect(screen.getByTestId("title").textContent).toBe("界面语言"))
    expect(screen.getByTestId("locale").textContent).toBe("zh-CN")
    expect(document.documentElement.lang).toBe("zh-CN")
    expect(screen.getByTestId("fallback").textContent).toBe("System / Default (English)")
    expect(screen.getByTestId("plural").textContent).toBe("1 个项目")

    fireEvent.click(screen.getByRole("button", { name: "Reload locale override file" }))
    await waitFor(() => expect(screen.getByTestId("title").textContent).toBe("界面显示语言"))
    expect(screen.getByTestId("plural").textContent).toBe("1 项")

    fireEvent.keyDown(window, { key: "R", code: "KeyR", altKey: true, shiftKey: true })
    await waitFor(() => expect(screen.getByTestId("title").textContent).toBe("快捷键更新"))
    expect(screen.getByTestId("plural").textContent).toBe("1 item")
    expect(overrideSpy).toHaveBeenCalledTimes(3)
  })

  test("warns via toast on parse errors and placeholder mismatches while falling back to English", async () => {
    const client = testQueryClient()
    client.setQueryData(queryKeys.settings, clientSettingsFixture())
    const warning = vi.spyOn(toast, "warning").mockImplementation(() => "")
    vi.spyOn(api.i18n, "override")
      .mockResolvedValueOnce({
        active: true,
        sourceLabel: "broken.json",
        locale: null,
        entries: {},
        parseError: "Invalid JSON: EOF",
      })
      .mockResolvedValueOnce({
        active: true,
        sourceLabel: "broken.json",
        locale: "zh-CN",
        entries: {
          "common.itemCount_other": "{{wrong}} 项",
        },
        parseError: null,
      })

    render(
      <QueryClientProvider client={client}>
        <I18nProvider>
          <Probe />
        </I18nProvider>
      </QueryClientProvider>,
    )

    await waitFor(() => expect(warning).toHaveBeenCalledWith(
      "Locale override file could not be loaded",
      expect.objectContaining({ description: "Invalid JSON: EOF" }),
    ))
    expect(screen.getByTestId("title").textContent).toBe("Display language")
    expect(document.documentElement.lang).toBe("en")

    fireEvent.click(screen.getByRole("button", { name: "Reload locale override file" }))
    await waitFor(() => expect(warning).toHaveBeenCalledWith(
      "Locale override placeholder warning",
      expect.objectContaining({ description: expect.stringContaining("common.itemCount_other") }),
    ))
  })

  test("ApplicationSettings language selector uses Save, Discard, and Restore defaults workflow", async () => {
    const client = testQueryClient()
    const settings = clientSettingsFixture()
    client.setQueryData(queryKeys.status, appStatus({ authenticated: true, serverUrl: "https://jellyfin.example", userId: "user" }))
    client.setQueryData(queryKeys.settings, settings)
    vi.spyOn(api.i18n, "override").mockResolvedValue(inactiveOverride())
    const save = vi.spyOn(api.settingsPatch, "application").mockImplementation(async (patch) => ({
      ...settings,
      client: {
        ...settings.client,
        application: { ...settings.client.application, ...patch },
      },
    }))

    render(
      <TestProviders client={client} initialEntries={["/settings/client/application"]}>
        <Routes>
          <Route path="/settings/*" element={<Settings />} />
        </Routes>
      </TestProviders>,
    )

    const trigger = screen.getByRole("combobox", { name: "Display language" })
    expect(trigger.textContent).toContain("System / Default (English)")
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true)

    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole("option", { name: "English" }))
    expect(trigger.textContent).toContain("English")
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(false)

    fireEvent.click(screen.getByRole("button", { name: "Discard" }))
    expect(trigger.textContent).toContain("System / Default (English)")
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true)

    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole("option", { name: "English" }))
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ language: "en" })))
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true))

    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }))
    expect(trigger.textContent).toContain("System / Default (English)")
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ language: null })))
  })
})
