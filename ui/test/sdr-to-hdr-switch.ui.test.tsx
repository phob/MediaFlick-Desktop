import { QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, expect, test, vi } from "vitest"
import { I18nProvider } from "@/lib/i18n"
import PlayerSettings from "@/routes/settings/PlayerSettings"
import { api, type ClientSettings } from "../src/lib/api"
import { createQueryClient, queryKeys } from "../src/lib/query-client"
import { clientSettingsFixture } from "./support/settings"

const queryClient = createQueryClient()

function openPlayerSettings(supported: boolean) {
  const base = clientSettingsFixture()
  const settings: ClientSettings = { ...base, capabilities: { ...base.capabilities, sdrToHdr: supported } }
  vi.spyOn(api, "settings").mockResolvedValue(settings)
  queryClient.setQueryData(queryKeys.settings, settings)
  render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <MemoryRouter>
          <PlayerSettings />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  )
  return settings
}

afterEach(() => {
  vi.restoreAllMocks()
  queryClient.clear()
})

test("saves SDR to HDR on a PC that supports it", async () => {
  const settings = openPlayerSettings(true)
  const save = vi.spyOn(api.settingsPatch, "player").mockResolvedValue(settings)

  fireEvent.click(await screen.findByRole("switch", { name: "SDR to HDR" }))
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Save" }))

  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ sdrToHdr: true, audioPassthrough: false })))
})

test("offers no SDR to HDR switch on a PC without support", async () => {
  openPlayerSettings(false)

  await screen.findByRole("combobox", { name: "Player backend" })
  expect(screen.queryByRole("switch", { name: "SDR to HDR" })).toBeNull()
})
