import { useEffect } from "react"
import { RefreshCw } from "lucide-react"
import { useRouteError } from "react-router-dom"
import { CoverCard } from "@/components/CoverCard"
import { Button } from "@/components/ui/button"
import { useI18n } from "@/lib/i18n"
import { formatRootErrorSummary, reloadApp } from "@/lib/root-error"
import { signalWindowReady, windowRevealed } from "@/lib/startup"

export function RootErrorScreen({ onReload = reloadApp }: { onReload?: () => void } = {}) {
  const i18n = useI18n()
  const { t } = i18n
  const error = useRouteError()
  const summary = formatRootErrorSummary(error, i18n)

  useEffect(() => {
    if (!windowRevealed()) signalWindowReady()
  }, [])

  return (
    <CoverCard
      title={t("rootError.title")}
      description={t("rootError.description")}
    >
      <p className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs break-words text-muted-foreground select-text">
        {summary}
      </p>
      <Button className="h-11 w-full" onClick={onReload}>
        <RefreshCw />
        {t("rootError.reload")}
      </Button>
    </CoverCard>
  )
}
