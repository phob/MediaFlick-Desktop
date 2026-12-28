import { detailNavigationState } from "@/lib/navigation"
import { ArrowUpRight, Plus, Star, ThumbsDown } from "lucide-react"
import { memo, useState } from "react"
import { Link, useLocation } from "react-router-dom"
import { RatingOverlay } from "@/components/RatingOverlay"
import { RequestDialog } from "@/components/seerr/RequestDialog"
import { SeerrStatusBadge } from "@/components/seerr/SeerrStatusBadge"
import { Badge } from "@/components/ui/badge"
import {
  discoveryRatingId,
  seerrImageUrl,
  type SeerrCapabilities,
  type SeerrResult,
} from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import { canQuickRequest } from "@/lib/seerr-request"
import { cn } from "@/lib/utils"
import { titleKindLabel, titleKindOfSeerr } from "@/lib/kinds"
import { Pressable } from "@/components/ui/pressable"

function Poster({ result }: { result: SeerrResult }) {
  const { t } = useI18n()
  const [failed, setFailed] = useState(false)
  const src = seerrImageUrl(result.posterPath)

  return (
    <div className="relative h-poster-h w-poster-w overflow-hidden rounded-lg bg-card">
      {src && !failed ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="media-artwork-image h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center px-3 text-center text-xs text-muted-foreground">
          {result.title}
        </div>
      )}
      <RatingOverlay item={{ id: discoveryRatingId(result), name: result.title }} />
      <div className="absolute bottom-14 right-2 flex flex-col items-end gap-1">
        {result.libraryItemId ? (
          <Badge>{t("seerr.card.inYourLibrary")}</Badge>
        ) : (
          <SeerrStatusBadge status={result.status} activity={result.activity} />
        )}
      </div>
    </div>
  )
}

export const SeerrCard = memo(function SeerrCard({
  result,
  capabilities,
  className,
  note,
  onDismiss,
}: {
  result: SeerrResult
  capabilities?: SeerrCapabilities | null
  className?: string
  note?: string
  onDismiss?: (result: SeerrResult) => void
}) {
  const i18n = useI18n()
  const { t } = i18n
  const location = useLocation()
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [requesting, setRequesting] = useState(false)
  const quickRequestable = canQuickRequest(result, capabilities)
  const quickRequestVisible = hovered || focused
  const subtitle = [result.year, titleKindLabel(titleKindOfSeerr(result.mediaType), i18n)]
    .filter(Boolean)
    .join(" · ")
  const rating =
    result.voteAverage && result.voteAverage > 0
      ? result.voteAverage.toFixed(1)
      : null
  const shell = cn(
    "catalog-card quick-request-card group relative flex w-poster-w flex-col rounded-lg text-left",
    className,
  )
  const caption = (
    <div className="min-w-0">
      <div className="truncate text-sm font-medium">{result.title}</div>
      <div className="data-value flex items-center gap-1.5 truncate text-muted-foreground">
        {rating ? (
          <span
            className="inline-flex items-center gap-1 text-primary"
            title={t("seerr.card.tmdbRatingTitle", { rating })}
          >
            <Star className="size-3.5 fill-current" aria-hidden />
            {rating}
          </span>
        ) : null}
        {rating && subtitle ? <span className="text-border">/</span> : null}
        <span>{subtitle}</span>
      </div>
      <div className="data-label mt-1 flex h-4 items-center gap-1 text-foreground/65">
        <ArrowUpRight className="size-3" /> {t("seerr.card.viewDetails")}
      </div>
    </div>
  )

  const destination = {
    pathname: `/discover/${result.mediaType}/${result.tmdbId}`,
    search: location.pathname === "/discover" ? location.search : "",
  }

  return (
    <>
      <div
        className={shell}
        data-quick-request-card
        data-quick-request-visible={quickRequestVisible || undefined}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocusCapture={() => setFocused(true)}
        onBlurCapture={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
            setFocused(false)
          }
        }}
      >
        <Link
          to={destination}
          state={detailNavigationState(location, undefined, i18n)}
          className="flex flex-col gap-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Poster result={result} />
          {caption}
          {note ? <p className="text-xs leading-snug text-muted-foreground">{note}</p> : null}
        </Link>
        {quickRequestable && (
          <Pressable
            aria-label={t("seerr.request.title", { title: result.title })}
            aria-haspopup="dialog"
            title={t("seerr.request.title", { title: result.title })}
            onClick={() => setRequesting(true)}
            className={cn(
              "quick-request-action absolute right-2 z-20 grid size-11 place-items-center rounded-media border border-primary/45 bg-background/90 text-primary shadow-lg shadow-scrim/60 backdrop-blur-sm outline-none transition-[opacity,transform,background-color,border-color] duration-150 hover:border-primary hover:bg-primary hover:text-primary-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              quickRequestVisible
                ? "pointer-events-auto translate-y-0 opacity-100"
                : "pointer-events-none translate-y-1 opacity-0",
            )}
          >
            <Plus className="size-5" aria-hidden />
          </Pressable>
        )}
        {onDismiss && (
          <Pressable
            aria-label={t("discover.dismissAria", { title: result.title })}
            title={t("discover.dismiss")}
            onClick={() => onDismiss(result)}
            className={cn(
              "absolute top-2 left-2 z-20 grid size-9 place-items-center rounded-media border border-edge bg-background/90 text-foreground/80 shadow-lg shadow-scrim/60 backdrop-blur-sm outline-none transition-opacity duration-150 hover:border-foreground/30 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
              quickRequestVisible ? "opacity-100" : "pointer-events-none opacity-0",
            )}
          >
            <ThumbsDown className="size-4" aria-hidden />
          </Pressable>
        )}
      </div>
      {requesting && (
        <RequestDialog result={result} onClose={() => setRequesting(false)} />
      )}
    </>
  )
})
