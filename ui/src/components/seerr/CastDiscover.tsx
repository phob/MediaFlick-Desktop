import { Link } from "react-router-dom"
import { SeerrResults } from "@/components/seerr/SeerrResults"
import { castDiscoverResults } from "@/lib/cast-search"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import type { CastCreditsInput, CastCreditsPhase } from "@/components/seerr/use-cast-credits"
import { useCastCredits } from "@/components/seerr/use-cast-credits"

export interface CastDiscoverProps extends CastCreditsInput {
  personName: string
}

const PHASE_COPY_KEYS = {
  "checking-seerr": "seerr.cast.checking",
  "not-linked": "seerr.cast.notLinked",
  "needs-plugin": "seerr.cast.needsPlugin",
  resolving: "seerr.cast.resolving",
  "waiting-for-catalog": "seerr.cast.waitingForCatalog",
} satisfies Partial<Record<CastCreditsPhase, TranslationKey>>

export function CastDiscover({ personName, ...creditsInput }: CastDiscoverProps) {
  const { t } = useI18n()
  const { credits, phase, seerrError } = useCastCredits(creditsInput)

  let content
  if (phase === "seerr-error") {
    content = (
      <p className="py-4 text-sm text-destructive">
        {t("seerr.cast.seerrUnavailable", { message: seerrError?.message ?? t("seerr.cast.unknownError") })}
      </p>
    )
  } else if (phase === "resolution-error") {
    content = (
      <p className="py-4 text-sm text-destructive">
        {t("seerr.cast.identityUnverified", { message: creditsInput.resolutionError?.message ?? "" })}
      </p>
    )
  } else if (phase === "no-tmdb-identity") {
    content = (
      <p className="py-4 text-sm text-muted-foreground">
        {t("seerr.cast.noTmdbIdentity")}
      </p>
    )
  } else if (phase !== "ready") {
    const copy = t(PHASE_COPY_KEYS[phase] ?? "seerr.cast.checking")
    content =
      phase === "not-linked" ? (
        <p className="py-4 text-sm text-muted-foreground">
          {copy}
          <Link to="/" className="text-primary hover:underline">
            {t("seerr.cast.backToHome")}
          </Link>
          .
        </p>
      ) : (
        <p className="py-4 text-sm text-muted-foreground">{copy}</p>
      )
  } else {
    content = (
      <SeerrResults
        results={castDiscoverResults(credits.data?.results)}
        isPending={credits.isPending}
        error={credits.error}
        placeholders={4}
        empty={t("seerr.cast.empty", { name: personName })}
      />
    )
  }

  return (
    <section className="flex flex-col gap-3 pt-10" aria-labelledby="cast-discover-heading">
      <div>
        <h2 id="cast-discover-heading" className="section-title">{t("sidebar.nav.discover")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("seerr.cast.description", { name: personName })}
        </p>
      </div>
      {content}
    </section>
  )
}
