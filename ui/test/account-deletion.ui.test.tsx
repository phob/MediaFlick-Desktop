import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { Route, Routes } from "react-router-dom"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { ClientSettings, Status } from "@/lib/api"
import { api } from "@/lib/api"
import { useStatus } from "@/lib/session-queries"
import { createQueryClient, queryKeys } from "@/lib/query-client"
import Settings from "@/routes/Settings"
import { appStatus } from "./support/fixtures"
import { clientSettingsFixture } from "./support/settings"
import { TestProviders } from "./test-utils"

const queryClient = createQueryClient()

const baseSettings = clientSettingsFixture()
const settings: ClientSettings = {
  ...baseSettings,
  client: {
    ...baseSettings.client,
    player: {
      ...baseSettings.client.player,
      playerBackend: "mpv",
      playerConfigured: false,
    },
  },
}

const authenticated: Status = appStatus({
  authenticated: true,
  serverUrl: "https://jellyfin.example",
  userId: "user-a",
  userName: "Alice",
})

const anonymous: Status = {
  ...authenticated,
  authenticated: false,
  userId: null,
  userName: null,
}

function AuthenticatedShell() {
  const { data } = useStatus()
  return data?.authenticated ? <Settings /> : <p>Signed out</p>
}

afterEach(() => {
  vi.restoreAllMocks()
  queryClient.clear()
})

describe("local account deletion", () => {
  test("requires confirmation, then signs out and removes the account's cached data", async () => {
    queryClient.setQueryData(queryKeys.status, authenticated)
    queryClient.setQueryData(queryKeys.settings, settings)
    queryClient.setQueryData(queryKeys.item("shared-id"), { id: "shared-id", name: "Alice's item" })
    queryClient.setQueryData(queryKeys.viewing("https://jellyfin.example:user-a"), { rememberFilters: true })
    queryClient.setQueryData(queryKeys.browsing("https://jellyfin.example:user-a"), {
      "library:f137a2dd21bbc1b99aa5c0f6bf02a805": "/library/f137a2dd21bbc1b99aa5c0f6bf02a805?watched=unwatched&filters=true",
    })
    vi.spyOn(api, "settings").mockResolvedValue(settings)
    const remove = vi.spyOn(api.collections, "deleteLocalAccount").mockResolvedValue(anonymous)

    render(
      <TestProviders client={queryClient} initialEntries={["/settings/general"]}>
          <Routes>
            <Route path="/settings/*" element={<AuthenticatedShell />} />
          </Routes>
      </TestProviders>,
    )

    const confirmation = await screen.findByLabelText("Type DELETE to confirm local account deletion")
    const trigger = screen.getByRole("button", { name: "Delete local account data" })
    expect(trigger.hasAttribute("disabled")).toBe(true)
    fireEvent.change(confirmation, {
      target: { value: "DELETE" },
    })
    fireEvent.click(trigger)
    const dialog = await screen.findByRole("alertdialog", { name: "Delete local account data?" })
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))
    expect(remove).not.toHaveBeenCalled()

    fireEvent.click(trigger)
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete local account data" }))

    expect(await screen.findByText("Signed out")).toBeTruthy()
    await waitFor(() => expect(queryClient.getQueryData(queryKeys.item("shared-id"))).toBeUndefined())
    expect(queryClient.getQueryData(queryKeys.viewing("https://jellyfin.example:user-a"))).toBeUndefined()
    expect(queryClient.getQueryData(queryKeys.browsing("https://jellyfin.example:user-a"))).toBeUndefined()
    expect(remove).toHaveBeenCalledTimes(1)
  })

  test("warns inside the delete confirmation when the General shelf has unsaved changes and discards on confirm", async () => {
    queryClient.setQueryData(queryKeys.status, authenticated)
    queryClient.setQueryData(queryKeys.settings, settings)
    queryClient.setQueryData(queryKeys.item("shared-id"), { id: "shared-id", name: "Alice's item" })
    vi.spyOn(api, "settings").mockResolvedValue(settings)
    const remove = vi.spyOn(api.collections, "deleteLocalAccount").mockResolvedValue(anonymous)

    render(
      <TestProviders client={queryClient} initialEntries={["/settings/general"]}>
        <Routes>
          <Route path="/settings/*" element={<AuthenticatedShell />} />
        </Routes>
      </TestProviders>,
    )

    const closeBehavior = await screen.findByRole("combobox", { name: "Close behavior" })
    fireEvent.click(closeBehavior)
    fireEvent.click(await screen.findByRole("option", { name: "Minimize window" }))
    expect(screen.getByText("You have unsaved changes.")).toBeTruthy()

    const confirmation = screen.getByLabelText("Type DELETE to confirm local account deletion")
    fireEvent.change(confirmation, { target: { value: "DELETE" } })
    fireEvent.click(screen.getByRole("button", { name: "Delete local account data" }))

    const confirmDialog = await screen.findByRole("alertdialog", { name: "Delete local account data?" })
    expect(confirmDialog.textContent).toContain("Your unsaved General settings will also be discarded.")
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Keep editing" }))

    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Delete local account data?" })).toBeNull())
    expect(remove).not.toHaveBeenCalled()
    expect(screen.getByRole("combobox", { name: "Close behavior" }).textContent).toContain("Minimize window")
    expect(screen.getByText("You have unsaved changes.")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Delete local account data" }))
    const confirmAgain = await screen.findByRole("alertdialog", { name: "Delete local account data?" })
    fireEvent.click(within(confirmAgain).getByRole("button", { name: "Discard and delete" }))

    expect(await screen.findByText("Signed out")).toBeTruthy()
    await waitFor(() => expect(queryClient.getQueryData(queryKeys.item("shared-id"))).toBeUndefined())
    expect(remove).toHaveBeenCalledTimes(1)
  })

  test("disables confirming local account deletion while General settings are saving", async () => {
    queryClient.setQueryData(queryKeys.status, authenticated)
    queryClient.setQueryData(queryKeys.settings, settings)
    vi.spyOn(api, "settings").mockResolvedValue(settings)
    const remove = vi.spyOn(api.collections, "deleteLocalAccount").mockResolvedValue(anonymous)
    const deferred: { resolve: ((saved: ClientSettings) => void) | null } = { resolve: null }
    vi.spyOn(api.settingsPatch, "application").mockImplementation(
      () => new Promise<ClientSettings>((resolve) => {
        deferred.resolve = resolve
      }),
    )

    render(
      <TestProviders client={queryClient} initialEntries={["/settings/general"]}>
        <Routes>
          <Route path="/settings/*" element={<AuthenticatedShell />} />
        </Routes>
      </TestProviders>,
    )

    fireEvent.click(await screen.findByRole("combobox", { name: "Close behavior" }))
    fireEvent.click(await screen.findByRole("option", { name: "Minimize window" }))
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm local account deletion"), {
      target: { value: "DELETE" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    await screen.findByRole("button", { name: "Saving…" })

    fireEvent.click(screen.getByRole("button", { name: "Delete local account data" }))
    const confirmDialog = await screen.findByRole("alertdialog", { name: "Delete local account data?" })
    expect(confirmDialog.textContent).toContain("Wait for the save to finish before deleting local account data.")
    expect(within(confirmDialog).getByRole("button", { name: "Discard and delete" }).hasAttribute("disabled")).toBe(true)

    act(() => deferred.resolve?.({
      ...settings,
      client: {
        ...settings.client,
        application: { ...settings.client.application, closeBehavior: "minimize_window" },
      },
    }))

    const readyButton = await within(confirmDialog).findByRole("button", { name: "Delete local account data" })
    await waitFor(() => expect(readyButton.hasAttribute("disabled")).toBe(false))
    fireEvent.click(readyButton)

    expect(await screen.findByText("Signed out")).toBeTruthy()
    expect(remove).toHaveBeenCalledTimes(1)
  })
})
