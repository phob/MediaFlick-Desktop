import type { ItemRatings, ItemSummary } from "@/lib/api"
import { useT } from "@/lib/i18n"
import { useCardRatings, type DisplayRating } from "@/lib/rating-context"
import { RatingSourceIcon } from "@/components/RatingSourceIcon"

type RatingReadoutViewProps = {
  itemName: string
  ratings: DisplayRating[]
  ratingItem: ItemRatings | undefined
}

function RatingReadoutView({
  itemName,
  ratings,
  ratingItem,
  variant,
  topRightOccupied = false,
}: RatingReadoutViewProps & {
  variant: "card" | "detail"
  topRightOccupied?: boolean
}) {
  const t = useT()
  if (!ratingItem || ratings.length === 0) return null
  const originLabel = "MDBList"
  return (
    <dl
      className={variant === "card" ? "card-rating-readout" : "detail-rating-readout"}
      aria-label={t("ratings.ariaLabel", { name: itemName })}
      data-rating-origin={ratingItem.origin}
      data-stale={ratingItem.stale || undefined}
      data-ribbon={variant === "card" && topRightOccupied ? true : undefined}
    >
      {ratings.map(({ rating, definition, formatted, accessibleValue }) => (
        <div
          key={rating.sourceId}
          className="rating-readout-value"
          title={ratingItem.stale
            ? t("ratings.viaTitleCached", { label: definition.label, value: accessibleValue, origin: originLabel })
            : t("ratings.viaTitle", { label: definition.label, value: accessibleValue, origin: originLabel })}
        >
          <dt className="sr-only">{definition.label}</dt>
          <dd aria-label={t("ratings.itemAria", { label: definition.label, value: accessibleValue })}>
            <RatingSourceIcon sourceId={rating.sourceId} />
            <span>{formatted}</span>
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function RatingOverlay({
  item,
  topRightOccupied = false,
}: {
  item: Pick<ItemSummary, "id" | "name">
  topRightOccupied?: boolean
}) {
  const { ratings, item: ratingItem } = useCardRatings(item.id)
  return <RatingOverlayView
    itemName={item.name}
    ratings={ratings}
    ratingItem={ratingItem}
    topRightOccupied={topRightOccupied}
  />
}

export function DetailRatingReadout({ item }: { item: Pick<ItemSummary, "id" | "name"> }) {
  const { ratings, item: ratingItem } = useCardRatings(item.id)
  return (
    <RatingReadoutView
      itemName={item.name}
      ratings={ratings}
      ratingItem={ratingItem}
      variant="detail"
    />
  )
}

export function RatingOverlayView({
  itemName,
  ratings,
  ratingItem,
  topRightOccupied = false,
}: {
  itemName: string
  ratings: DisplayRating[]
  ratingItem: ItemRatings | undefined
  topRightOccupied?: boolean
}) {
  return (
    <RatingReadoutView
      itemName={itemName}
      ratings={ratings}
      ratingItem={ratingItem}
      variant="card"
      topRightOccupied={topRightOccupied}
    />
  )
}
