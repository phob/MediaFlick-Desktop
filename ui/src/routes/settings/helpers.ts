import { useEffect } from "react"
import type { QueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import type { ClientSettings } from "@/lib/api"
import { defaultTranslator } from "@/lib/i18n"
import { sameJson } from "@/lib/json"
import { queryKeys } from "@/lib/query-client"
import { readShellEvent, type ShellEvent } from "@/lib/shell-events"

export function same<T>(left: T, right: T) {
  return sameJson(left, right)
}

export function saveSettings(
  cache: QueryClient,
  saved: ClientSettings,
  message = defaultTranslator.t("settings.common.saved"),
) {
  cache.setQueryData(queryKeys.settings, saved)
  toast.success(message)
}

export function useShellEvents(listener: (event: ShellEvent) => void) {
  useEffect(() => {
    const receive = (event: Event) => {
      const shellEvent = readShellEvent(event)
      if (shellEvent) listener(shellEvent)
    }
    window.addEventListener("mediaflick-desktop-shell", receive)
    return () => window.removeEventListener("mediaflick-desktop-shell", receive)
  }, [listener])
}

export function requestId() {
  return crypto.randomUUID?.().replaceAll("-", "") ?? `${Date.now()}${Math.random().toString(16).slice(2)}`
}
