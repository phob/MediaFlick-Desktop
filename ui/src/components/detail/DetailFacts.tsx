import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { DetailFact, DetailFactPanel } from "@/components/detail/DetailPrimitives"
import { Badge } from "@/components/ui/badge"
import type { BookItemDetail, GenericItemDetail, ItemAbout, ItemDetail } from "@/lib/api"
import { formatDate } from "@/lib/format"
import { useI18n } from "@/lib/i18n"
import { EPHEMERAL_LIBRARY_STATE, facetRoute } from "@/lib/libraries"

export function DetailFacts({ item, about }: { item: ItemDetail | GenericItemDetail | BookItemDetail; about?: ItemAbout }) {
  const { locale, t, tPlural } = useI18n()
  const title = item.layout === "title" ? item : null
  const studios = about?.studios ?? []
  const tags = title ? about?.tags ?? [] : []
  const premiere = formatDate(item.premiereDate, locale)
  const added = formatDate(item.dateCreated, locale)

  const facts: { key: string; label: string; value: ReactNode }[] = [
    studios.length
      ? {
          key: "studio",
          label: t("libraryFilters.facet.studio.label"),
          value: title
            ? studios.map((studio, index) => (
                <span key={studio}>
                  {index > 0 && ", "}
                  <Link to={facetRoute("studio", studio, title)} state={EPHEMERAL_LIBRARY_STATE} className="hover:underline">
                    {studio}
                  </Link>
                </span>
              ))
            : studios.join(", "),
        }
      : null,
    premiere ? { key: "premiered", label: t("detail.facts.premiered"), value: premiere } : null,
    added ? { key: "added", label: t("detail.facts.added"), value: added } : null,
    title && title.playCount > 0
      ? { key: "plays", label: t("detail.facts.plays"), value: tPlural("detail.facts.playCount", title.playCount) }
      : null,
    title && tags.length
      ? {
          key: "tags",
          label: t("detail.facts.tags"),
          value: (
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <Badge key={tag} variant="outline" asChild className="border-border font-normal hover:bg-secondary/70">
                  <Link to={facetRoute("tag", tag, title)} state={EPHEMERAL_LIBRARY_STATE}>{tag}</Link>
                </Badge>
              ))}
            </div>
          ),
        }
      : null,
  ].filter((fact) => fact !== null)

  if (!facts.length) return null

  return (
    <section className="flex flex-col gap-3">
      <h2 className="section-title">{t("common.details")}</h2>
      <DetailFactPanel>
        {facts.map((fact) => (
          <DetailFact key={fact.key} label={fact.label}>
            {fact.value}
          </DetailFact>
        ))}
      </DetailFactPanel>
    </section>
  )
}
