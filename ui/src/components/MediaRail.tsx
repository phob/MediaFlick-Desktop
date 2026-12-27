import { ChevronLeft, ChevronRight } from "lucide-react"
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react"
import { Link } from "react-router-dom"
import { useT } from "@/lib/i18n"
import type { LibraryNavigationState } from "@/lib/libraries"
import { cn } from "@/lib/utils"
import { Pressable } from "@/components/ui/pressable"

export function MediaRail({
  title,
  viewAll,
  viewAllState,
  controls,
  children,
  className,
  itemCount,
  resetKey,
  deferred = false,
  landscape = false,
  placeholderRef,
}: {
  title: string
  viewAll?: string
  viewAllState?: LibraryNavigationState
  controls?: ReactNode
  children: ReactNode
  className?: string
  itemCount?: number
  resetKey?: string
  deferred?: boolean
  landscape?: boolean
  placeholderRef?: Ref<HTMLDivElement>
}) {
  const t = useT()
  const rail = useRef<HTMLDivElement>(null)
  const headingId = useId()
  const [edges, setEdges] = useState({ start: true, end: true })

  const measure = useCallback(() => {
    const node = rail.current
    if (!node) return
    const start = node.scrollLeft <= 2
    const end = node.scrollLeft + node.clientWidth >= node.scrollWidth - 2
    setEdges((previous) => (previous.start === start && previous.end === end ? previous : { start, end }))
  }, [])

  useEffect(() => {
    if (deferred) return
    const node = rail.current
    if (!node) return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [deferred, measure, itemCount])

  const previousResetKey = useRef(resetKey)
  useLayoutEffect(() => {
    if (previousResetKey.current === resetKey) return
    previousResetKey.current = resetKey
    const node = rail.current
    if (node && node.scrollLeft !== 0) node.scrollLeft = 0
  }, [resetKey])

  const move = (direction: -1 | 1) => {
    const node = rail.current
    if (!node) return
    node.scrollBy({ left: direction * node.clientWidth * 0.85, behavior: "smooth" })
  }

  if (deferred) {
    return (
      <div
        ref={placeholderRef}
        aria-hidden="true"
        className={landscape ? "h-[calc(var(--landscape-height)+7.125rem)]" : "h-[calc(var(--card-height)+3.25rem)]"}
      />
    )
  }

  return (
    <section className="group/row flex flex-col gap-3" aria-labelledby={headingId}>
      <div className="flex items-center gap-3 px-6 sm:px-10 lg:px-14">
        <span className="rail-marker" aria-hidden />
        <h2 id={headingId} className="text-base font-semibold tracking-tight sm:text-lg">
          {title}
        </h2>
        <span className="rail-rule min-w-6 flex-1" aria-hidden />
        {viewAll && (
          <Link
            to={viewAll}
            state={viewAllState}
            className="data-label flex shrink-0 items-center gap-1 rounded-sm text-muted-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("mediaRail.all")}
            <ChevronRight className="size-3.5" />
          </Link>
        )}
      </div>
      {controls}

      <div className="relative">
        <div
          ref={rail}
          role="region"
          aria-labelledby={headingId}
          tabIndex={0}
          onScroll={measure}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault()
              move(event.key === "ArrowLeft" ? -1 : 1)
            }
          }}
          className={cn(
            "home-media-rail flex snap-x snap-mandatory gap-[var(--card-gap)] overflow-x-auto px-6 pt-1 pb-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-10 lg:px-14",
            className,
          )}
        >
          {children}
        </div>

        <RailArrow side="start" title={title} hidden={edges.start} onClick={() => move(-1)} />
        <RailArrow side="end" title={title} hidden={edges.end} onClick={() => move(1)} />
      </div>
    </section>
  )
}

function RailArrow({
  side,
  title,
  hidden,
  onClick,
}: {
  side: "start" | "end"
  title: string
  hidden: boolean
  onClick: () => void
}) {
  const t = useT()
  const Icon = side === "start" ? ChevronLeft : ChevronRight
  return (
    <Pressable
      aria-label={side === "start" ? t("mediaRail.previousAria", { title }) : t("mediaRail.nextAria", { title })}
      disabled={hidden}
      onClick={onClick}
      className={cn(
        "absolute top-1/2 z-20 flex h-24 w-8 -translate-y-1/2 items-center justify-center rounded-media border border-edge bg-background/85 text-foreground/80 transition hover:border-primary/60 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none",
        side === "start" ? "left-1 sm:left-2" : "right-1 sm:right-2",
        hidden
          ? "opacity-0"
          : "opacity-0 group-hover/row:opacity-100 group-hover/row:backdrop-blur-sm focus-visible:opacity-100 focus-visible:backdrop-blur-sm",
      )}
    >
      <Icon className="size-7" />
    </Pressable>
  )
}
