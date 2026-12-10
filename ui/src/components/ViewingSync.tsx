import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { saveBrowsingOrdered } from "@/lib/browsing-saves"
import { libraryIdFromPath, startupRoute } from "@/lib/libraries"
import { queryKeys } from "@/lib/query-client"
import { accountKey, useStatus } from "@/lib/session-queries"
import { useBrowsing } from "@/lib/settings-queries"
import { DEFAULT_VIEWING, useViewing } from "@/lib/viewing"

export function ViewingSync() {
  const queryClient = useQueryClient()
  const viewing = useViewing()
  const { data: status } = useStatus()
  const account = accountKey(status)
  const history = useBrowsing()
  const location = useLocation()
  const navigate = useNavigate()
  const initialized = useRef<string | null>(null)
  const appliedLayout = useRef<{ textScale: number; posterSize: number } | null>(null)
  const textScale = (viewing.data ?? DEFAULT_VIEWING).textScale
  const posterSize = (viewing.data ?? DEFAULT_VIEWING).posterSize

  useEffect(() => {
    const previous = appliedLayout.current
    if (previous && previous.textScale === textScale && previous.posterSize === posterSize) return
    appliedLayout.current = { textScale, posterSize }
    const root = document.documentElement
    root.style.fontSize = `${16 * textScale / 100}px`
    root.style.setProperty("--poster-width", `${posterSize}px`)
    root.style.setProperty("--poster-height", `${posterSize * 1.5}px`)
    root.style.setProperty("--card-height", `${posterSize * 1.5 + 54 * textScale / 100}px`)
    if (previous !== null) window.dispatchEvent(new Event("resize"))
  }, [textScale, posterSize])

  const historyReady = history.data !== undefined
  const savedLast = history.data?.last
  const startupDestination = viewing.data?.startupDestination

  useEffect(() => {
    if (!status?.authenticated) { initialized.current = null; return }
    if (!startupDestination || !historyReady) return
    if (initialized.current !== account) {
      initialized.current = account
      if (location.pathname === "/" && !location.search) {
        const destination = startupRoute(startupDestination, savedLast)
        if (destination !== "/") { void navigate(destination, { replace: true }); return }
      }
    }
    const route = location.pathname + location.search
    if (!["/", "/library", "/calendar", "/discover", "/requests", "/collections"].includes(location.pathname) && !location.pathname.startsWith("/collections/") && libraryIdFromPath(location.pathname) === null) return
    if (savedLast === route) return
    const timer = window.setTimeout(() => {
      queryClient.setQueryData<Record<string, string>>(queryKeys.browsing(account), (previous) => ({
        ...previous,
        last: route,
      }))
      saveBrowsingOrdered(account, "last", route)
    }, 500)
    return () => window.clearTimeout(timer)
  }, [account, historyReady, location.pathname, location.search, navigate, queryClient, savedLast, startupDestination, status?.authenticated])
  return null
}
