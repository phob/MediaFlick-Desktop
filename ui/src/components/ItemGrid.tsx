import { useQueryClient } from "@tanstack/react-query"
import { useVirtualizer } from "@tanstack/react-virtual"
import { LibraryBig } from "lucide-react"
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useState, type ReactNode, type Ref } from "react"
import { MediaCard } from "@/components/MediaCard"
import { PageEmptyState, PageErrorState } from "@/components/PageHeader"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useScrollMargin } from "@/hooks/use-scroll-margin"
import { PAGE_SIZE, type ItemSummary } from "@/lib/api"
import { useT } from "@/lib/i18n"
import type { BrowseSource } from "@/lib/libraries"
import { browsePageQueryOptions, useBrowsePages } from "@/lib/library-queries"

const FALLBACK = { poster: 168, gap: 18, card: 306 }
const PREFETCH_THRESHOLD = Math.floor(PAGE_SIZE / 2)

function cardKey(item: ItemSummary) {
  return item.playlistIndex === undefined ? item.id : `${item.id}:${item.playlistIndex}`
}

function readGeometry(element: HTMLElement) {
  const styles = getComputedStyle(element)
  const read = (name: string, fallback: number) =>
    Number.parseFloat(styles.getPropertyValue(name)) || fallback
  return {
    poster: read("--poster-width", FALLBACK.poster),
    gap: read("--card-gap", FALLBACK.gap),
    card: read("--card-height", FALLBACK.card),
  }
}

function useGridMetrics(element: HTMLElement | null) {
  const [metrics, setMetrics] = useState({
    columns: 1,
    rowHeight: FALLBACK.card + FALLBACK.gap,
    cardHeight: FALLBACK.card,
    gap: FALLBACK.gap,
  })

  useLayoutEffect(() => {
    if (!element) return
    const measure = () => {
      const { poster, gap, card } = readGeometry(element)
      const width = element.clientWidth
      const columns = Math.max(1, Math.floor((width + gap) / (poster + gap)))
      setMetrics((previous) =>
        previous.columns === columns && previous.cardHeight === card && previous.gap === gap
          ? previous
          : { columns, rowHeight: card + gap, cardHeight: card, gap },
      )
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    window.addEventListener("resize", measure)
    return () => { observer.disconnect(); window.removeEventListener("resize", measure) }
  }, [element])

  return metrics
}

export interface ItemGridHandle {
  jumpTo: (index: number) => void
}

export interface ItemGridProps {
  source: BrowseSource
  scroller: HTMLElement | null
  onTotal?: (total: number | null) => void
  empty?: string
  emptyAction?: ReactNode
  emptyIsPending?: boolean
  ref?: Ref<ItemGridHandle>
}

export function ItemGrid({
  source,
  scroller,
  onTotal,
  empty,
  emptyAction,
  emptyIsPending = false,
  ref,
}: ItemGridProps) {
  "use no memo"

  const t = useT()
  const queryClient = useQueryClient()
  const emptyMessage = empty ?? t("itemGrid.defaultEmpty")

  const [content, setContent] = useState<HTMLDivElement | null>(null)
  const scrollMargin = useScrollMargin(content, scroller)
  const { columns, rowHeight, cardHeight, gap } = useGridMetrics(content)
  const sourceKey = JSON.stringify(source)
  const [visiblePages, setVisiblePages] = useState({ sourceKey, first: 0, last: 0 })
  if (visiblePages.sourceKey !== sourceKey) {
    setVisiblePages({ sourceKey, first: 0, last: 0 })
  }
  const activePages = visiblePages.sourceKey === sourceKey
    ? visiblePages
    : { sourceKey, first: 0, last: 0 }
  const firstPage = activePages.first
  const lastPage = activePages.last
  const pages = useMemo(() => {
    const wanted = new Set([0])
    for (let page = firstPage; page <= lastPage; page += 1) wanted.add(page)
    return [...wanted].sort((a, b) => a - b)
  }, [firstPage, lastPage])

  const results = useBrowsePages(source, pages)
  const total = results[0]?.data?.total ?? null
  const error = results[0]?.data ? null : results[0]?.error

  const loaded = new Map<number, ItemSummary[]>()
  pages.forEach((page, index) => {
    const data = results[index]?.data
    if (data) loaded.set(page, data.items)
  })

  useEffect(() => {
    onTotal?.(total)
  }, [total, onTotal])

  const rows = total === null ? 0 : Math.ceil(total / columns)
  const virtualizer = useVirtualizer({
    count: rows,
    getScrollElement: () => scroller,
    estimateSize: () => rowHeight,
    overscan: 2,
    scrollMargin: scrollMargin ?? 0,
    enabled: scrollMargin !== null,
  })

  useImperativeHandle(ref, () => ({
    jumpTo: (index) => virtualizer.scrollToOffset(Math.floor(index / columns) * rowHeight),
  }))

  const items = virtualizer.getVirtualItems()
  const firstRow = items[0]?.index ?? 0
  const lastRow = items[items.length - 1]?.index ?? 0
  const nextFirstPage = Math.floor((firstRow * columns) / PAGE_SIZE)
  const nextLastPage = Math.floor(((lastRow + 1) * columns - 1) / PAGE_SIZE)

  useEffect(() => {
    if (!items.length) return
    setVisiblePages((previous) =>
      previous.sourceKey === sourceKey
      && previous.first === nextFirstPage
      && previous.last === nextLastPage
        ? previous
        : { sourceKey, first: nextFirstPage, last: nextLastPage },
    )
  }, [items.length, nextFirstPage, nextLastPage, sourceKey])

  const shouldPrefetchNext = total !== null
    && items.length > 0
    && (lastRow + 1) * columns >= nextLastPage * PAGE_SIZE + PREFETCH_THRESHOLD
    && (nextLastPage + 1) * PAGE_SIZE < total
  const shouldPrefetchPrevious = total !== null
    && items.length > 0
    && nextFirstPage > 1
    && firstRow * columns < nextFirstPage * PAGE_SIZE + PREFETCH_THRESHOLD

  useEffect(() => {
    if (shouldPrefetchNext) {
      void queryClient.prefetchQuery(browsePageQueryOptions(source, nextLastPage + 1))
    }
    if (shouldPrefetchPrevious) {
      void queryClient.prefetchQuery(browsePageQueryOptions(source, nextFirstPage - 1))
    }
  }, [nextFirstPage, nextLastPage, queryClient, shouldPrefetchNext, shouldPrefetchPrevious, source])

  const itemAt = (index: number) => loaded.get(Math.floor(index / PAGE_SIZE))?.[index % PAGE_SIZE]

  return (
    <div ref={setContent}>
      {error ? (
        <PageErrorState
          title={t("itemGrid.loadErrorTitle")}
          description={error.message}
          action={<Button variant="outline" onClick={() => void Promise.all(results.map((result) => result.refetch()))}>{t("common.tryAgain")}</Button>}
        />
      ) : total === null || (total === 0 && emptyIsPending) ? (
        <PlaceholderGrid columns={columns} gap={gap} cardHeight={cardHeight} />
      ) : total === 0 ? (
        <PageEmptyState
          icon={<LibraryBig className="size-6" />}
          title={t("itemGrid.emptyTitle")}
          description={emptyMessage}
          action={emptyAction}
        />
      ) : (
        <div data-item-grid-canvas className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {items.map((row) => (
            <div
              key={row.key}
              className="virtual-card-row absolute top-0 left-0 flex w-full"
              style={{
                height: cardHeight,
                gap,
                transform: `translateY(${row.start - (scrollMargin ?? 0)}px)`,
              }}
            >
              {Array.from({ length: columns }, (_, column) => {
                const index = row.index * columns + column
                if (index >= total) return null
                const item = itemAt(index)
                return item ? (
                  <MediaCard key={cardKey(item)} item={item} className="catalog-card shrink-0" />
                ) : (
                  <Skeleton key={index} className="h-poster-h w-poster-w shrink-0 rounded-lg" />
                )
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function PlaceholderGrid({
  columns,
  gap,
  cardHeight,
}: {
  columns: number
  gap: number
  cardHeight: number
}) {
  const rows = 3
  return (
    <div className="flex flex-col" style={{ gap }}>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex" style={{ gap, height: cardHeight }}>
          {Array.from({ length: columns }, (_, column) => (
            <Skeleton key={column} className="h-poster-h w-poster-w shrink-0 rounded-lg" />
          ))}
        </div>
      ))}
    </div>
  )
}
