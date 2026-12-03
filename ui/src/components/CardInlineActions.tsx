import { toast } from "sonner"
import { ItemActionButtons } from "@/components/ItemActionButtons"
import type { ItemSummary } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useT } from "@/lib/i18n"
import { useQualityOverride } from "@/lib/playback-quality"
import { useNextUp, useSetFavorite, useSetPlayed } from "@/lib/item-queries"
import { usePlay } from "@/lib/playback-queries"

function InteractiveCardInlineActions({
  item,
  playedContext = item.seriesId,
}: {
  item: ItemSummary
  playedContext?: string | null
}) {
  const t = useT()
  const nextUp = useNextUp(item.kind === "Series" ? item.id : undefined, false)
  const play = usePlay()
  const setFavorite = useSetFavorite()
  const setPlayed = useSetPlayed()
  const quality = useQualityOverride() ?? undefined
  const resolvingPlayTarget = item.kind === "Series" && nextUp.isFetching

  const startPlayback = async () => {
    let target: ItemSummary | null = item
    if (item.kind === "Series") {
      const result = await nextUp.refetch()
      if (result.isError) {
        toastFailure(result.error)
        return
      }
      target = result.data?.item ?? null
    }
    if (!target || (target.kind !== "Movie" && target.kind !== "Episode")) {
      toast.error(t("card.noPlayableEpisode"))
      return
    }
    play.mutate({ id: target.id, resume: target.positionTicks > 0, quality })
  }

  const playLabel = item.kind === "Series"
    ? t("card.playNextEpisode")
    : item.positionTicks > 0
      ? t("common.resume")
      : t("common.play")
  return (
    <div className="card-inline-actions">
      <ItemActionButtons
        variant="card"
        item={item}
        play={{ label: playLabel, disabled: play.isPending || resolvingPlayTarget, onPlay: () => void startPlayback() }}
        favorite={setFavorite}
        played={setPlayed}
        playedContext={playedContext}
      />
    </div>
  )
}

export function CardInlineActions({
  item,
  playedContext = item.seriesId,
  interactive = true,
}: {
  item: ItemSummary
  playedContext?: string | null
  interactive?: boolean
}) {
  if (!interactive) {
    return (
      <div className="card-inline-actions">
        <ItemActionButtons variant="card" item={item} play interactive={false} />
      </div>
    )
  }
  return <InteractiveCardInlineActions item={item} playedContext={playedContext} />
}
