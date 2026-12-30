import type { QueryClient } from "@tanstack/react-query"
import { api } from "./api"
import { queryKeys } from "./query-client"
import { accountKey } from "./session-queries"
import { browsingQueryOptions, viewingQueryOptions } from "./settings-queries"

let startupSettingsNeedsProbe = false

export function consumeStartupSettingsProbeNeeded(): boolean {
  const needed = startupSettingsNeedsProbe
  startupSettingsNeedsProbe = false
  return needed
}

export async function primeStartupQueries(client: QueryClient, pathname: string) {
  let startup
  try {
    startup = await api.startup(pathname === "/")
  } catch {
    return
  }
  const { status } = startup
  startupSettingsNeedsProbe =
    (startup.settings.capabilities.libmpv && startup.settings.capabilities.libmpvVersion === null)
    || startup.settings.client.player.mpvVersion === null
    || (startup.settings.capabilities.platform === "windows" && !startup.settings.capabilities.sdrToHdr)
  client.setQueryData(queryKeys.status, status)
  client.setQueryData(queryKeys.settings, startup.settings)
  const account = accountKey(status)
  if (startup.viewing) client.setQueryData(viewingQueryOptions(account).queryKey, startup.viewing)
  if (startup.browsing) client.setQueryData(browsingQueryOptions(account).queryKey, startup.browsing)
  if (startup.home) client.setQueryData(queryKeys.home, startup.home)
  if (startup.billboard) client.setQueryData(queryKeys.billboard, startup.billboard)
}
