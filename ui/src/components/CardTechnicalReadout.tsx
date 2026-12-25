import { AudioLines, ScanLine } from "lucide-react"
import type { RefObject } from "react"
import type { ItemSummary } from "@/lib/api"
import { summarizeCardMedia } from "@/lib/format"
import { useI18n } from "@/lib/i18n"
import { useCardTechnical } from "@/lib/technical-context"

export function CardTechnicalReadout({
  item,
  variant = "card",
  active = true,
  targetRef,
}: {
  item: Pick<ItemSummary, "id">
  variant?: "card" | "preview"
  active?: boolean
  targetRef?: RefObject<HTMLElement | null>
}) {
  const i18n = useI18n()
  const { t } = i18n
  const streams = useCardTechnical(item.id, active, targetRef)
  const technical = summarizeCardMedia(streams, i18n)
  if (!technical) return null

  return (
    <dl
      className={variant === "preview"
        ? "card-technical-readout preview-technical-readout"
        : "card-technical-readout"}
      aria-label={t("technical.ariaLabel", { description: technical.description })}
      title={technical.description}
    >
      {technical.video.length > 0 && (
        <div className="card-technical-row">
          <dt className="sr-only">{t("detail.media.video")}</dt>
          <ScanLine aria-hidden />
          <dd className="card-technical-values">
            {technical.video.map((fact, index) => (
              <span key={fact}>
                {index > 0 && <span className="card-technical-separator" aria-hidden>·</span>}
                {fact}
              </span>
            ))}
          </dd>
        </div>
      )}
      {technical.audio.length > 0 && (
        <div className="card-technical-row">
          <dt className="sr-only">{t("detail.media.audio")}</dt>
          <AudioLines aria-hidden />
          <dd className="card-technical-values">
            {technical.audio.map((fact, index) => (
              <span key={fact}>
                {index > 0 && <span className="card-technical-separator" aria-hidden>·</span>}
                {fact}
              </span>
            ))}
          </dd>
        </div>
      )}
    </dl>
  )
}
