import { useSpoilerProtection } from "@/lib/viewing"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react"
import { createPortal } from "react-dom"
import { Link, useLocation, useNavigate } from "react-router-dom"
import { CardTechnicalReadout } from "@/components/CardTechnicalReadout"
import { ItemActionButtons, type ItemActionMutation } from "@/components/ItemActionButtons"
import { RatingOverlay } from "@/components/RatingOverlay"
import {
  LANDSCAPE_WIDTH,
  landscapeImageCandidates,
  logoUrl,
  progressFraction,
  type ItemDetail,
  type ItemSummary,
} from "@/lib/api"
import { formatRemaining, formatRuntime } from "@/lib/format"
import { useDetailNavigationState } from "@/hooks/use-detail-navigation-state"
import { PreviewContext, createExpandedStore, type PreviewApi, type PreviewTarget } from "@/lib/preview"
import { useItem, useNextUp, useSetFavorite, useSetPlayed } from "@/lib/item-queries"
import { usePlay } from "@/lib/playback-queries"

const OPEN_DELAY = 550
const CLOSE_DELAY = 140

const PANEL_WIDTH = 348
const ESTIMATED_HEIGHT = 320
const VIEWPORT_MARGIN = 12

type PreviewItemData = Pick<ItemDetail, "id" | "genres" | "logoImageTag">

interface PreviewQuery<Data> {
  data: Data | undefined
}

interface PreviewLayerState {
  enabled: boolean
  route: string
  target: PreviewTarget | null
}

export interface PreviewDependencies {
  item: (id: string | undefined) => PreviewQuery<PreviewItemData>
  nextUp: (id: string | undefined, enabled: boolean) => PreviewQuery<{ item: ItemSummary | null }>
  play: () => ItemActionMutation<{ id: string; resume: boolean }>
  favorite: () => ItemActionMutation<{ id: string; favorite: boolean }>
  played: () => ItemActionMutation<{ id: string; played: boolean; context?: string | null }>
}

const DEFAULT_PREVIEW_DEPENDENCIES: PreviewDependencies = {
  item: useItem,
  nextUp: useNextUp,
  play: usePlay,
  favorite: useSetFavorite,
  played: useSetPlayed,
}

export function PreviewProvider({
  children,
  dependencies = DEFAULT_PREVIEW_DEPENDENCIES,
  enabled = true,
  container = null,
  delay = OPEN_DELAY,
}: {
  children: ReactNode
  dependencies?: PreviewDependencies
  enabled?: boolean
  delay?: number
  container?: HTMLElement | null
}) {
  const location = useLocation()
  const route = `${location.pathname}\0${location.search}`
  const [layer, setLayer] = useState<PreviewLayerState>(() => ({
    enabled,
    route,
    target: null,
  }))
  const [expanded] = useState(createExpandedStore)
  const openTimer = useRef<number | undefined>(undefined)
  const closeTimer = useRef<number | undefined>(undefined)
  const targetRef = useRef<PreviewTarget | null>(null)
  const pendingIdRef = useRef<string | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const focusInsideRef = useRef(false)

  if (layer.enabled !== enabled || layer.route !== route) {
    setLayer({ enabled, route, target: null })
  }
  const target = layer.enabled === enabled && layer.route === route ? layer.target : null
  const setTarget = useCallback(
    (next: PreviewTarget | null) => {
      if (next?.item.id !== targetRef.current?.item.id) {
        focusInsideRef.current = false
      }
      targetRef.current = next
      setLayer((current) =>
        current.enabled === enabled && current.route === route
          ? { ...current, target: next }
          : current,
      )
    },
    [enabled, route],
  )

  const clearOpenTimer = useCallback(() => {
    window.clearTimeout(openTimer.current)
    openTimer.current = undefined
    pendingIdRef.current = null
  }, [])

  const clearCloseTimer = useCallback(() => {
    window.clearTimeout(closeTimer.current)
    closeTimer.current = undefined
  }, [])

  const clearTimers = useCallback(() => {
    clearOpenTimer()
    clearCloseTimer()
  }, [clearOpenTimer, clearCloseTimer])

  const hold = useCallback(() => {
    clearTimers()
  }, [clearTimers])

  const release = useCallback(() => {
    clearCloseTimer()
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = undefined
      setTarget(null)
    }, CLOSE_DELAY)
  }, [clearCloseTimer, setTarget])

  const api = useMemo<PreviewApi>(
    () => ({
      open: (item, anchor) => {
        if (!enabled) return
        if (targetRef.current?.item.id === item.id) {
          hold()
          return
        }
        clearOpenTimer()
        pendingIdRef.current = item.id
        openTimer.current = window.setTimeout(() => {
          openTimer.current = undefined
          pendingIdRef.current = null
          if (!anchor.isConnected) return
          clearCloseTimer()
          setTarget({ item, rect: anchor.getBoundingClientRect() })
        }, delay)
      },
      leave: (itemId) => {
        if (pendingIdRef.current === itemId) {
          clearOpenTimer()
        }
        if (targetRef.current?.item.id === itemId && !focusInsideRef.current) {
          release()
        }
      },
      cancelPending: (itemId) => {
        if (pendingIdRef.current === itemId) {
          clearOpenTimer()
        }
      },
      release,
      hold,
      expanded,
      enabled,
    }),
    [enabled, expanded, setTarget, delay, clearOpenTimer, clearCloseTimer, hold, release],
  )

  const activeId = target?.item.id ?? null
  useLayoutEffect(() => {
    targetRef.current = target
    if (!target) {
      focusInsideRef.current = false
    }
    expanded.set(activeId)
  }, [target, activeId, expanded])

  useEffect(() => {
    clearTimers()
  }, [clearTimers, enabled, route])

  useEffect(() => {
    if (!enabled) return
    window.addEventListener("scroll", clearOpenTimer, true)
    window.addEventListener("blur", clearOpenTimer)
    document.documentElement.addEventListener("mouseleave", clearOpenTimer)
    return () => {
      window.removeEventListener("scroll", clearOpenTimer, true)
      window.removeEventListener("blur", clearOpenTimer)
      document.documentElement.removeEventListener("mouseleave", clearOpenTimer)
    }
  }, [enabled, clearOpenTimer])

  useEffect(() => {
    if (!target) return
    const close = () => {
      clearTimers()
      setTarget(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close()
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node && panelRef.current?.contains(event.target))) {
        close()
      }
    }
    const onDocumentLeave = () => {
      if (!focusInsideRef.current) close()
    }
    window.addEventListener("scroll", close, true)
    window.addEventListener("resize", close)
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("pointerdown", onPointerDown, true)
    window.addEventListener("blur", close)
    document.documentElement.addEventListener("mouseleave", onDocumentLeave)
    return () => {
      window.removeEventListener("scroll", close, true)
      window.removeEventListener("resize", close)
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("pointerdown", onPointerDown, true)
      window.removeEventListener("blur", close)
      document.documentElement.removeEventListener("mouseleave", onDocumentLeave)
    }
  }, [target, clearTimers, setTarget])

  useEffect(() => clearTimers, [clearTimers])

  return (
    <PreviewContext.Provider value={api}>
      {children}
      {enabled && target &&
        createPortal(
          <PreviewPanel
            key={target.item.id}
            target={target}
            panelRef={panelRef}
            focusInsideRef={focusInsideRef}
            onHold={api.hold}
            onRelease={api.release}
            dependencies={dependencies}
          />,
          container ?? document.body,
        )}
    </PreviewContext.Provider>
  )
}

function usePanelPosition(rect: DOMRect, height: number) {
  const clamp = (value: number, max: number) =>
    Math.max(VIEWPORT_MARGIN, Math.min(value, max - VIEWPORT_MARGIN))
  return {
    left: clamp(rect.left + rect.width / 2 - PANEL_WIDTH / 2, window.innerWidth - PANEL_WIDTH),
    top: clamp(rect.top + rect.height / 2 - height / 2, window.innerHeight - height),
  }
}

function PreviewPanel({
  target,
  panelRef,
  focusInsideRef,
  onHold,
  onRelease,
  dependencies,
}: {
  target: PreviewTarget
  panelRef: RefObject<HTMLDivElement | null>
  focusInsideRef: RefObject<boolean>
  onHold: () => void
  onRelease: () => void
  dependencies: PreviewDependencies
}) {
  const { item, rect } = target
  const navigate = useNavigate()
  const detailState = useDetailNavigationState()
  const pointerInside = useRef(false)
  const pressStartedInside = useRef(false)
  const [height, setHeight] = useState(ESTIMATED_HEIGHT)

  useEffect(
    () => () => {
      focusInsideRef.current = false
    },
    [focusInsideRef],
  )

  useLayoutEffect(() => {
    const node = panelRef.current
    if (!node) return
    const apply = () => {
      const measured = node.offsetHeight
      if (measured) setHeight((previous) => (previous === measured ? previous : measured))
    }
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(node)
    return () => observer.disconnect()
  }, [panelRef])

  const { left, top } = usePanelPosition(rect, height)

  const { data: detail } = dependencies.item(item.id)
  const isSeries = item.kind === "Series"
  const nextUp = dependencies.nextUp(item.id, isSeries)
  const series = dependencies.item(item.kind === "Episode" ? (item.seriesId ?? undefined) : undefined)

  const play = dependencies.play()
  const setFavorite = dependencies.favorite()
  const setPlayed = dependencies.played()

  const playTarget = isSeries ? (nextUp.data?.item ?? null) : item
  const canPlay = Boolean(
    playTarget && (playTarget.kind === "Movie" || playTarget.kind === "Episode"),
  )
  const progress = progressFraction(item)
  const remaining = formatRemaining(item.positionTicks, item.runtimeTicks)
  const logo = logoUrl(item) ?? (series.data ? logoUrl(series.data) : null)

  const seasons =
    isSeries && item.childCount
      ? `${item.childCount} ${item.childCount === 1 ? "season" : "seasons"}`
      : null
  const facts = [
    item.year ? String(item.year) : null,
    seasons ?? formatRuntime(item.runtimeTicks),
  ].filter(Boolean)

  const detailPath = `/item/${encodeURIComponent(item.id)}`
  const goToDetail = () => navigate(detailPath, { state: detailState })

  return (
    <div
      ref={panelRef}
      onClick={(event) => {
        const element = event.target instanceof Element ? event.target : null
        if (event.defaultPrevented || element?.closest("a, button")) return
        goToDetail()
      }}
      onPointerDown={() => {
        pressStartedInside.current = true
      }}
      onPointerUp={(event) => {
        const startedInside = pressStartedInside.current
        pressStartedInside.current = false
        if (startedInside || event.button !== 0) return
        goToDetail()
      }}
      onPointerEnter={() => {
        pointerInside.current = true
        onHold()
      }}
      onPointerLeave={() => {
        pointerInside.current = false
        if (!focusInsideRef.current) onRelease()
      }}
      onFocusCapture={() => {
        focusInsideRef.current = !pressStartedInside.current
        if (focusInsideRef.current) onHold()
      }}
      onBlurCapture={(event) => {
        const next = event.relatedTarget
        if (next instanceof Node && event.currentTarget.contains(next)) return
        focusInsideRef.current = false
        if (!pointerInside.current) onRelease()
      }}
      style={{ left, top, width: PANEL_WIDTH }}
      className="preview-panel fixed z-50 overflow-hidden rounded-media bg-card shadow-2xl shadow-scrim/80 ring-1 ring-primary/25"
    >
      <Link
        to={detailPath}
        state={detailState}
        aria-label={`Open details for ${item.name}`}
        className="absolute inset-0 z-10 cursor-pointer rounded-media outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      />
      <PreviewArt item={item} logo={logo} progress={progress} remaining={remaining} />

      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2">
          <ItemActionButtons
            variant="panel"
            item={item}
            play={canPlay && playTarget ? {
              label: playTarget.positionTicks > 0 ? "Resume" : "Play",
              disabled: play.isPending,
              onPlay: () => play.mutate({ id: playTarget.id, resume: playTarget.positionTicks > 0 }),
            } : null}
            favorite={setFavorite}
            played={setPlayed}
            playedContext={item.seriesId}
          />
        </div>

        <div className="data-value flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {item.officialRating && (
            <span className="data-label border border-foreground/25 px-1.5 py-0.5 text-foreground/75">
              {item.officialRating}
            </span>
          )}
          {facts.map((fact, index) => (
            <span key={fact} className="flex items-center gap-2 text-foreground/75">
              {(index > 0 || item.officialRating) && (
                <span className="text-primary/45" aria-hidden>
                  /
                </span>
              )}
              {fact}
            </span>
          ))}
        </div>

        {detail?.genres && detail.genres.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-foreground/65">
            {detail.genres.slice(0, 3).map((genre, index) => (
              <span key={genre} className="flex items-center gap-2">
                {index > 0 && (
                  <span className="text-primary/40" aria-hidden>
                    ·
                  </span>
                )}
                {genre}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function PreviewArt({
  item,
  logo,
  progress,
  remaining,
}: {
  item: ItemSummary
  logo: string | null
  progress: number
  remaining: string | null
}) {
  const hidden = useSpoilerProtection(item)
  const images = hidden ? [] : landscapeImageCandidates(item, LANDSCAPE_WIDTH)
  const [imageIndex, setImageIndex] = useState(0)
  const [logoFailed, setLogoFailed] = useState(false)
  const image = images[imageIndex]
  const title = item.kind === "Episode" && item.seriesName ? item.seriesName : item.name

  return (
    <div className="preview-art relative aspect-video w-full overflow-hidden bg-secondary">
      {image && (
        <img
          src={image}
          alt=""
          decoding="async"
          onError={() => setImageIndex((current) => current + 1)}
          className="media-artwork-image h-full w-full object-cover"
        />
      )}
      <div className="absolute inset-0 bg-linear-to-t from-card via-card/25 to-transparent" />
      <RatingOverlay item={item} />

      <div className="absolute inset-x-4 bottom-3 z-[2] flex flex-col gap-1.5">
        {logo && !logoFailed ? (
          <img
            src={logo}
            alt={title}
            decoding="async"
            onError={() => setLogoFailed(true)}
            className="max-h-12 w-auto max-w-[65%] self-start object-contain drop-shadow-lg"
          />
        ) : (
          <p className="line-clamp-2 text-base leading-tight font-semibold drop-shadow-lg">
            {title}
          </p>
        )}
        <CardTechnicalReadout item={item} variant="preview" />
        {progress > 0 && (
          <div className="flex items-center gap-2">
            <div className="h-[3px] flex-1 overflow-hidden bg-foreground/25">
              <div className="h-full bg-primary" style={{ width: `${progress * 100}%` }} />
            </div>
            {remaining && (
              <span className="data-value shrink-0 text-[11px] text-foreground/70">{remaining}</span>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
