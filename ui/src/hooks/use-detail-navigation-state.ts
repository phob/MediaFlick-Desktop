import { useQueryClient } from "@tanstack/react-query"
import { createContext, useContext, useMemo } from "react"
import { useLocation } from "react-router-dom"
import type { LibrariesResponse } from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import { detailNavigationState, type DetailNavigationState } from "@/lib/navigation"
import { useCachedLibraries } from "@/lib/library-queries"
import { queryKeys } from "@/lib/query-client"

export const DetailNavigationContext = createContext<DetailNavigationState | null>(null)

export function useComputedDetailNavigationState(): DetailNavigationState {
  const location = useLocation()
  const libraries = useCachedLibraries()
  const i18n = useI18n()
  return useMemo(
    () => detailNavigationState(location, libraries, i18n),
    [location, libraries, i18n],
  )
}

export function useDetailNavigationState(): DetailNavigationState {
  const provided = useContext(DetailNavigationContext)
  const queryClient = useQueryClient()
  const location = useLocation()
  const i18n = useI18n()
  return useMemo(() => {
    if (provided) return provided
    const libraries = queryClient.getQueryData<LibrariesResponse>(queryKeys.libraries)?.libraries
    return detailNavigationState(location, libraries, i18n)
  }, [provided, queryClient, location, i18n])
}
