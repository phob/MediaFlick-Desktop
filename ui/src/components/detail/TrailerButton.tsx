import { Play } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useI18n } from "@/lib/i18n"
import { useWatchTrailer } from "@/lib/playback-queries"

export function TrailerButton({ itemId }: { itemId: string }) {
  const { t } = useI18n()
  const watch = useWatchTrailer()
  return (
    <Button
      variant="secondary"
      size="lg"
      className="hover:text-primary"
      disabled={watch.isPending}
      onClick={() => watch.mutate(itemId)}
    >
      <Play className="size-4" />
      {t("discoverDetail.watchTrailer")}
    </Button>
  )
}
