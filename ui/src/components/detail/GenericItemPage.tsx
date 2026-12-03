import { CastRow, CrewRow } from "@/components/detail/CastRow"
import { DetailFacts } from "@/components/detail/DetailFacts"
import { DetailHeroLayout } from "@/components/detail/DetailHeroLayout"
import { detailPoster } from "@/components/detail/detail-poster"
import { DetailBackdrop } from "@/components/detail/DetailPrimitives"
import { ItemGrid } from "@/components/ItemGrid"
import type { ReactNode } from "react"
import {
  backdropUrl,
  logoUrl,
  type BookItemDetail,
  type GenericItemDetail,
  type ItemAbout,
} from "@/lib/api"
import { formatRuntime, formatYearOnly } from "@/lib/format"
import { useI18n } from "@/lib/i18n"
import type { DetailNavigationState } from "@/lib/navigation"
import { useRouteScroller } from "@/lib/route-scroll"


export function GenericItemPage({
  item,
  about,
  navigationState,
  facts: extraFacts = [],
  children,
}: {
  item: GenericItemDetail | BookItemDetail
  about: ItemAbout | undefined
  navigationState: DetailNavigationState
  facts?: string[]
  children?: ReactNode
}) {
  const i18n = useI18n()
  const { t, tPlural } = i18n
  const scroller = useRouteScroller()
  const backdrop = backdropUrl(item)
  const facts = [
    item.year != null ? String(item.year) : formatYearOnly(item.premiereDate),
    formatRuntime(item.runtimeTicks, i18n),
    item.isFolder && item.childCount ? tPlural("common.itemCount", item.childCount) : null,
    ...extraFacts,
  ].filter((fact): fact is string => Boolean(fact))

  return (
    <div className="detail-page relative isolate flex min-h-full min-w-0 flex-col gap-12 pb-16">
      {backdrop && <DetailBackdrop src={backdrop} />}
      <DetailHeroLayout
        compact
        back={{ to: navigationState.from, label: navigationState.label }}
        poster={detailPoster(item)}
        logo={logoUrl(item)}
        title={item.name}
        facts={facts}
        genres={item.genres.map((genre) => ({ label: genre }))}
        overview={item.overview ? (
          <p className="max-w-3xl text-sm leading-relaxed text-foreground/90">{item.overview}</p>
        ) : undefined}
      >
        {children}
      </DetailHeroLayout>

      {item.isFolder && (
        <section className="flex flex-col gap-4 px-6 sm:px-10 lg:px-14">
          <h2 className="section-title">{t("detail.contents")}</h2>
          <ItemGrid
            source={{ scope: "children", itemId: item.id }}
            scroller={scroller}
            empty={t("detail.emptyFolder")}
          />
        </section>
      )}

      <CastRow people={about?.people ?? []} />
      <CrewRow people={about?.people ?? []} />

      <div className="max-w-7xl px-6 sm:px-10 lg:px-14">
        <DetailFacts item={item} about={about} />
      </div>
    </div>
  )
}
