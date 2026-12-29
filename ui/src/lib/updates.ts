import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import { api } from "./api"
import { toastFailure } from "./failure-toast"
import { queryKeys } from "./query-client"
import { readShellEvent } from "./shell-events"

const RELEASES_URL = "https://github.com/phob/mediaflick-desktop/releases"

export const DOWNLOAD_PAGE_URL = `${RELEASES_URL}/latest`

export function releaseNotesUrl(version: string) {
  return `${RELEASES_URL}/tag/v${encodeURIComponent(version)}`
}

export function useUpdate() {
  const client = useQueryClient()
  useEffect(() => {
    const receive = (event: Event) => {
      const detail = readShellEvent(event)
      if (detail?.type !== "update-changed") return
      const update = detail.payload
      void client
        .cancelQueries({ queryKey: queryKeys.update })
        .then(() => client.setQueryData(queryKeys.update, update))
    }
    window.addEventListener("mediaflick-desktop-shell", receive)
    return () => window.removeEventListener("mediaflick-desktop-shell", receive)
  }, [client])
  return useQuery({ queryKey: queryKeys.update, queryFn: ({ signal }) => api.update.status(signal), staleTime: Infinity })
}

export function useInstallUpdate() {
  return useMutation({ mutationFn: api.update.install, onError: (error) => toastFailure(error) })
}

export function useRetryUpdate() {
  return useMutation({ mutationFn: api.update.retry, onError: (error) => toastFailure(error) })
}

export function useWhatsNew(enabled: boolean) {
  return useQuery({ queryKey: queryKeys.whatsNew, queryFn: api.whatsNew, enabled, staleTime: Infinity })
}

export function useMarkWhatsNewSeen() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: api.markWhatsNewSeen,
    onError: (error) => toastFailure(error),
    onSuccess: (whatsNew) => client.setQueryData(queryKeys.whatsNew, whatsNew),
  })
}
