import { useSpoilerProtection } from "@/lib/viewing"
import { useEffect } from "react"
import { matchPath, useLocation } from "react-router-dom"
import { useI18n } from "@/lib/i18n"
import { useItem } from "@/lib/item-queries"
import { useStatus } from "@/lib/session-queries"
import { windowTitle } from "@/lib/window-title"

export function WindowTitleSync() {
  const location = useLocation()
  const i18n = useI18n()
  const { data: status } = useStatus()
  const itemMatch = matchPath("/item/:id", location.pathname)
  const { data: item } = useItem(itemMatch?.params.id)

  const hidden = useSpoilerProtection(item)
  useEffect(() => {
    document.title = windowTitle(
      location.pathname,
      {
        authenticated: Boolean(status?.authenticated),
        itemTitle: hidden ? i18n.t("common.unwatchedEpisode") : item?.name,
      },
      i18n,
    )
  }, [location.pathname, status?.authenticated, item?.name, hidden, i18n])

  return null
}
