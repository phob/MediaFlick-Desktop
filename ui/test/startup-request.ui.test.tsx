import { render, waitFor } from "@testing-library/react"
import { QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterEach, describe, expect, test, vi } from "vitest"
import { I18nProvider } from "@/lib/i18n"
import PlayerSettings from "@/routes/settings/PlayerSettings"
import { api, type StartupResponse } from "../src/lib/api"
import { accountKey } from "../src/lib/session-queries"
import { primeStartupQueries } from "../src/lib/startup-queries"
import { createQueryClient, queryKeys } from "../src/lib/query-client"
import { appStatus } from "./support/fixtures"
import { clientSettingsFixture } from "./support/settings"

const queryClient = createQueryClient()

const status = appStatus({
  authenticated: true,
  serverUrl: "https://jellyfin.example",
  userId: "user-1",
})

function startup(overrides: Partial<StartupResponse> = {}): StartupResponse {
  return {
    status,
    settings: clientSettingsFixture(),
    viewing: null,
    browsing: { last: "/library" },
    home: { configuration: { elements: [] } as never, continueWatching: [], rows: [] },
    billboard: { items: [] },
    ...overrides,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  queryClient.clear()
})

describe("startup request", () => {
  test("seeds every answered first-frame query from one request", async () => {
    vi.spyOn(api, "startup").mockResolvedValue(startup())
    const statusRequest = vi.spyOn(api, "status")

    await primeStartupQueries(queryClient, "/")

    expect(statusRequest).not.toHaveBeenCalled()
    expect(queryClient.getQueryData(queryKeys.status)).toEqual(status)
    expect(queryClient.getQueryData(queryKeys.home)).toEqual(startup().home)
    expect(queryClient.getQueryData(queryKeys.billboard)).toEqual({ items: [] })
    expect(queryClient.getQueryData(queryKeys.settings)).toEqual(startup().settings)
    expect(queryClient.getQueryState(queryKeys.viewing(accountKey(status)))).toBeUndefined()
  })

  test("refetches full settings in PlayerSettings when startup returned unprobed versions", async () => {
    const base = clientSettingsFixture()
    const unprobed = {
      ...base,
      client: {
        ...base.client,
        player: { ...base.client.player, mpvVersion: null },
      },
      capabilities: {
        ...base.capabilities,
        libmpv: true,
        libmpvVersion: null,
        libmpvBuildFlags: null,
      },
    }
    const probed = {
      ...base,
      client: {
        ...base.client,
        player: { ...base.client.player, mpvVersion: "0.41.0" },
      },
      capabilities: {
        ...base.capabilities,
        libmpv: true,
        libmpvVersion: "0.42.0",
        libmpvBuildFlags: "-Dvulkan=enabled",
      },
    }
    vi.spyOn(api, "startup").mockResolvedValue(startup({ settings: unprobed }))
    const settingsSpy = vi.spyOn(api, "settings").mockResolvedValue(probed)

    await primeStartupQueries(queryClient, "/")
    expect(settingsSpy).not.toHaveBeenCalled()

    const { findByText } = render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <MemoryRouter initialEntries={["/settings/player"]}>
            <PlayerSettings />
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    )

    await waitFor(() => expect(settingsSpy).toHaveBeenCalledTimes(1))
    expect(await findByText("0.42.0")).toBeTruthy()
  })
})
