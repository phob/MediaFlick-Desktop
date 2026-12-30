import { Link } from "react-router-dom"
import { SeerrResults } from "@/components/seerr/SeerrResults"
import { castDiscoverResults } from "@/lib/cast-search"
import { useNeedsCompanion } from "@/lib/companion"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import type { CastCreditsInput, CastCreditsPhase } from "@/components/seerr/use-cast-credits"
import { useCastCredits } from "@/components/seerr/use-cast-credits"

const PHASE_COPY_KEYS = {
  "checking-seerr": "common.loading",
  "not-linked": "seerr.cast.notLinked",
  resolving: "common.loading",
  "waiting-for-catalog": "seerr.cast.waitingForCatalog",
} satisfies Partial<Record<CastCreditsPhase, TranslationKey>>

export function CastDiscover(creditsInput: CastCreditsInput) {
  const { t } = useI18n()
  const needsCompanion = useNeedsCompanion("seerr-person-discovery")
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
    const copy = phase === "needs-plugin" ? needsCompanion : t(PHASE_COPY_KEYS[phase])
    content =
      phase === "not-linked" ? (
        <p className="py-4 text-sm text-muted-foreground">
          {copy}
          <Link to="/" className="text-primary hover:underline">
            {t("navigation.backToHome")}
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
      />
    )
  }

  return (
    <section className="flex flex-col gap-3 pt-10" aria-labelledby="cast-discover-heading">
      <h2 id="cast-discover-heading" className="section-title">{t("sidebar.nav.discover")}</h2>
      {content}
    </section>
  )
}
