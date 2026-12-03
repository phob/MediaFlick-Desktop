import { MediaCard } from "@/components/MediaCard"
import type { CastCreditsInput } from "@/components/seerr/use-cast-credits"
import { useCastCredits } from "@/components/seerr/use-cast-credits"
import { useI18n } from "@/lib/i18n"

export interface ServerCastExtrasProps extends CastCreditsInput {
  personName: string
}

export function ServerCastExtras({
  personName,
  jellyfinId,
  tmdbId,
  resolving = false,
  resolutionError = null,
}: ServerCastExtrasProps) {
  const { t } = useI18n()
  const { credits, phase } = useCastCredits({
    jellyfinId,
    tmdbId,
    resolving,
    resolutionError,
  })
  const extras = credits.data?.libraryExtras ?? []
  if (phase !== "ready" || !extras.length) return null

  return (
    <section
      className="flex flex-col gap-4 pt-8"
      aria-label={t("seerr.serverExtras.ariaLabel", { name: personName })}
    >
      <div>
        <h2 className="section-title">{t("seerr.serverExtras.heading")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("seerr.serverExtras.description", { name: personName })}
        </p>
      </div>
      <div className="flex flex-wrap gap-[var(--card-gap)]">
        {extras.map((item) => (
          <MediaCard key={item.id} item={item} className="catalog-card" />
        ))}
      </div>
    </section>
  )
}
