import { useLocation } from "react-router-dom"
import { useI18n } from "@/lib/i18n"
import { detailNavigationState } from "@/lib/navigation"
import { useCachedLibraries } from "@/lib/library-queries"

export function useDetailNavigationState() {
  return detailNavigationState(useLocation(), useCachedLibraries(), useI18n())
}
