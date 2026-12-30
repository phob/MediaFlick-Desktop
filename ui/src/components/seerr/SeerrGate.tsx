import { Compass } from "lucide-react"
import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { ApiError } from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import { useSeerrStatus } from "@/lib/seerr-queries"
import { useCompanionCapabilities, useNeedsCompanion } from "@/lib/companion"

export function SeerrGate({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const companion = useCompanionCapabilities()
  const needsCompanion = useNeedsCompanion("seerr")
  const companionManaged = companion.has("seerr")
  const status = useSeerrStatus(companionManaged)

  if (companion.isPending || (companionManaged && status.isPending)) {
    return (
      <div className="p-6">
        <Skeleton className="h-10 w-48" />
      </div>
    )
  }
  if (status.data?.linked) return <>{children}</>

  const mappingMissing =
    companionManaged &&
    status.error instanceof ApiError &&
    status.error.status === 409 &&
    !status.error.accountChanged

  return (
    <div className="grid h-full place-items-center p-6">
      <Card className="cinematic-panel w-full max-w-md rounded-2xl">
        <CardHeader>
          <div className="mb-2 grid size-12 place-items-center rounded-full bg-primary/15 text-primary">
            <Compass className="size-6" />
          </div>
          <CardTitle className="text-xl">
            {mappingMissing ? t("seerr.gate.accountNotMappedTitle") : t("seerr.gate.unavailableTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            {mappingMissing
              ? t("seerr.gate.accountNotMappedBody")
              : companionManaged
                ? t("seerr.gate.unavailableForAccount")
                : needsCompanion ?? t("seerr.gate.notProvidedByServer")}
          </p>
          {status.error && <p className="text-sm text-destructive">{status.error.message}</p>}
          <Button asChild className="self-start">
            <Link to="/">{t("navigation.backToHome")}</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
