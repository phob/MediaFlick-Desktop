import { useEffect, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { LogOut, RefreshCw } from "lucide-react"
import { CoverCard } from "@/components/CoverCard"
import { Button } from "@/components/ui/button"
import { api, type SyncRetry } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n } from "@/lib/i18n"
import { useLogout } from "@/lib/session-queries"
import { queryKeys } from "@/lib/query-client"
import { syncFailureCopy } from "@/lib/sync-failure"

function useUnixSeconds() {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1_000))
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1_000)), 1_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

export function BootstrapRetry({ retry, attempting }: { retry: SyncRetry; attempting: boolean }) {
  const i18n = useI18n()
  const { t } = i18n
  const client = useQueryClient()
  const logout = useLogout()
  const now = useUnixSeconds()
  const request = useMutation({
    mutationFn: api.sync,
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.status }),
    onError: (error: Error) => toastFailure(error),
  })
  const failure = syncFailureCopy(retry.reason, i18n)
  const seconds = retry.retryAt - now
  const trying = attempting || request.isPending || seconds <= 0

  return (
    <CoverCard title={failure.title} description={failure.detail}>
      <p className="text-sm text-muted-foreground">
        {trying ? t("bootstrapRetry.tryingNow") : t("bootstrapRetry.tryingInSeconds", { seconds })}
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button className="h-11 sm:flex-1" disabled={trying} onClick={() => request.mutate()}>
          <RefreshCw className={trying ? "animate-spin" : undefined} />
          {t("bootstrapRetry.retryNow")}
        </Button>
        <Button
          variant="outline"
          className="h-11 sm:flex-1"
          disabled={logout.isPending}
          onClick={() => logout.mutate()}
        >
          <LogOut />
          {t("sidebar.user.signOut")}
        </Button>
      </div>
    </CoverCard>
  )
}
