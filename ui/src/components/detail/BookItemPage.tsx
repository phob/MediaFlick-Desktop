import { BookOpen, RotateCcw } from "lucide-react"
import { useEffect, useRef } from "react"
import { Link } from "react-router-dom"
import { GenericItemPage } from "@/components/detail/GenericItemPage"
import { Button } from "@/components/ui/button"
import type { BookItemDetail, ItemAbout, ReadingState } from "@/lib/api"
import { useI18n, type Translator } from "@/lib/i18n"
import type { DetailNavigationState } from "@/lib/navigation"
import { readerPath } from "@/reader/route"

function readingFact(reading: ReadingState, i18n: Translator) {
  switch (reading.state) {
    case "notStarted":
      return i18n.t("detail.book.notStarted")
    case "inProgress":
      return reading.percent
        ? i18n.t("detail.book.percentRead", { percent: reading.percent })
        : i18n.t("detail.book.started")
    case "finished":
      return i18n.t("detail.book.finished")
  }
}

function primaryAction(reading: ReadingState, i18n: Translator) {
  switch (reading.state) {
    case "notStarted":
      return { label: i18n.t("detail.book.read"), entry: "resume" } as const
    case "inProgress":
      return {
        label: reading.percent
          ? i18n.t("detail.book.continueAtPercent", { percent: reading.percent })
          : i18n.t("detail.book.continue"),
        entry: "resume",
      } as const
    case "finished":
      return { label: i18n.t("detail.book.readAgain"), entry: "start" } as const
  }
}

export function BookItemPage({
  item,
  about,
  navigationState,
}: {
  item: BookItemDetail
  about: ItemAbout | undefined
  navigationState: DetailNavigationState
}) {
  const i18n = useI18n()
  const primary = primaryAction(item.reading, i18n)
  const primaryLink = useRef<HTMLAnchorElement>(null)
  useEffect(() => primaryLink.current?.focus({ preventScroll: true }), [])
  return (
    <GenericItemPage item={item} about={about} navigationState={navigationState} facts={[readingFact(item.reading, i18n)]}>
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild size="lg">
          <Link ref={primaryLink} to={readerPath(item.id, primary.entry)} state={navigationState}>
            <BookOpen aria-hidden />
            {primary.label}
          </Link>
        </Button>
        {item.reading.state === "inProgress" && (
          <Button asChild size="lg" variant="secondary">
            <Link to={readerPath(item.id, "start")} state={navigationState}>
              <RotateCcw aria-hidden />
              {i18n.t("detail.book.readFromStart")}
            </Link>
          </Button>
        )}
      </div>
    </GenericItemPage>
  )
}
