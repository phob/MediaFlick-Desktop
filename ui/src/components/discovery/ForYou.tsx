import { Heart, Sparkles } from "lucide-react"
import { useNavigate } from "react-router-dom"
import { MediaRail } from "@/components/MediaRail"
import { PageEmptyState, PageErrorState } from "@/components/PageHeader"
import { SeerrCard } from "@/components/seerr/SeerrCard"
import { Button } from "@/components/ui/button"
import { Pressable } from "@/components/ui/pressable"
import { Skeleton } from "@/components/ui/skeleton"
import type { ForYouRow } from "@/lib/api"
import {
  useAskAvailable,
  useDiscoveryDraft,
  useDismissTitle,
  useForYou,
} from "@/lib/discovery-queries"
import { useI18n, type Translator } from "@/lib/i18n"
import { useSeerrStatus } from "@/lib/seerr-queries"

function rowTitle(row: ForYouRow, { t }: Translator) {
  if (row.reason === "picked" || !row.because) return t("discover.forYou.picked")
  return row.reason === "liked"
    ? t("discover.forYou.liked", { title: row.because })
    : t("discover.forYou.watched", { title: row.because })
}

export function ForYou() {
  const i18n = useI18n()
  const { t } = i18n
  const navigate = useNavigate()
  const forYou = useForYou(true)
  const status = useSeerrStatus()
  const dismiss = useDismissTitle()
  const askAvailable = useAskAvailable()
  const [, setDraft] = useDiscoveryDraft()

  if (forYou.isPending) {
    return (
      <div role="status" aria-label={t("common.loading")} className="flex gap-[var(--card-gap)] overflow-hidden">
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="h-poster-h w-poster-w shrink-0 rounded-lg" />
        ))}
      </div>
    )
  }
  if (forYou.error) {
    return (
      <PageErrorState
        title={t("itemGrid.loadErrorTitle")}
        description={forYou.error.message}
        action={<Button variant="outline" onClick={() => void forYou.refetch()}>{t("common.tryAgain")}</Button>}
      />
    )
  }
  const rows = forYou.data.rows.filter((row) => row.titles.length > 0)
  if (!rows.length) {
    return (
      <PageEmptyState
        icon={<Heart className="size-6" />}
        title={t("discover.forYou.emptyTitle")}
        description={t("discover.forYou.emptyDescription")}
      />
    )
  }
  return (
    <div className="-mx-6 flex flex-col gap-8 sm:-mx-10 lg:-mx-14">
      {rows.map((row) => (
        <MediaRail
          key={`${row.reason}:${row.because}`}
          title={rowTitle(row, i18n)}
          itemCount={row.titles.length}
          controls={
            askAvailable && row.because ? (
              <div className="px-6 sm:px-10 lg:px-14">
                <Pressable
                  onClick={() => {
                    setDraft({ prompt: "", seedTitle: row.because, scope: "all" })
                    void navigate("/discover?row=ask")
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-edge px-3 text-xs text-muted-foreground transition hover:border-primary/50 hover:text-foreground"
                >
                  <Sparkles className="size-3.5 text-primary" />
                  {t("discover.ask.likeThisBut")}
                </Pressable>
              </div>
            ) : null
          }
        >
          {row.titles.map((title) => (
            <SeerrCard
              key={`${title.mediaType}-${title.tmdbId}`}
              result={title}
              capabilities={status.data?.capabilities}
              onDismiss={dismiss}
              className="shrink-0 snap-start"
            />
          ))}
        </MediaRail>
      ))}
    </div>
  )
}
