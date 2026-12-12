import { useViewing } from "@/lib/viewing"
import { useEffect, useLayoutEffect, useRef, useState, type AnimationEvent, type ReactNode } from "react"
import { matchPath, useLocation } from "react-router-dom"
import { AppSidebar } from "@/components/AppSidebar"
import { ArrivalsWatcher } from "@/components/living/ArrivalsWatcher"
import { PlayerBar } from "@/components/PlayerBar"
import { PreviewProvider } from "@/components/PreviewCard"
import SettingsDraftGuard from "@/components/SettingsDraftGuard"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import {
  DetailNavigationContext,
  useComputedDetailNavigationState,
} from "@/hooks/use-detail-navigation-state"
import { useIsMobile } from "@/hooks/use-mobile"
import { useSidebarHover } from "@/hooks/use-sidebar-hover"
import { usePlaybackEventsBridge } from "@/lib/playback-events"
import {
  IRIS_FALLBACK_BUFFER_MS,
  finishIrisPhase,
  finishIrisTransition,
  initialIrisPhase,
  initialIrisTransition,
  irisAnimationDelayMs,
  irisRemainingMs,
  nextIrisPhase,
  stepIrisTransition,
  type IrisPhase,
  type IrisTransitionState,
} from "@/lib/playback-iris"
import { usePlaybackKeys } from "@/lib/playback-keys"
import { usePlayerState } from "@/lib/playback-queries"
import { usePrefersReducedMotion } from "@/lib/reduced-motion"
import { useSettings } from "@/lib/settings-queries"
import { READER_ROUTE } from "@/reader/route"
import { RouteScrollContext } from "@/lib/route-scroll"
import { sidebarShouldBeOpen, sidebarShouldOverlayContent } from "@/lib/sidebar-state"
import { useScrollRestoration } from "@/lib/scroll-restoration"
import mediaFlickLogo from "../../../distribution/app-icon.svg"

const PLAYER_CHROME_HIDE_DELAY_MS = 3000
const PLAYER_CHROME_REVEAL_DEADZONE_PX = 10

interface PointerPosition {
  clientX: number
  clientY: number
}

function pointerLeftDeadzone(origin: PointerPosition, event: MouseEvent) {
  const deltaX = event.clientX - origin.clientX
  const deltaY = event.clientY - origin.clientY
  return deltaX * deltaX + deltaY * deltaY > PLAYER_CHROME_REVEAL_DEADZONE_PX ** 2
}

export function RouteScrollViewport({ children }: { children: ReactNode }) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  useScrollRestoration(viewport, "route")

  return (
    <div ref={setViewport} className="content-viewport min-h-0 min-w-0 max-w-full flex-1 overflow-x-hidden overflow-y-auto">
      <RouteScrollContext.Provider value={viewport}>{children}</RouteScrollContext.Provider>
    </div>
  )
}

function IntegratedPlayerOverlay({ paused, irisPhase }: { paused: boolean; irisPhase: IrisPhase }) {
  const [pointerIdle, setPointerIdle] = useState(false)
  const [playerMenuOpen, setPlayerMenuOpen] = useState(false)
  const [pointerOverBar, setPointerOverBar] = useState(false)
  const [keyboardFocusInBar, setKeyboardFocusInBar] = useState(false)
  const held = paused || playerMenuOpen || pointerOverBar || keyboardFocusInBar
  if (held && pointerIdle) setPointerIdle(false)
  const chromeVisible = held || !pointerIdle

  const pointer = useRef<{ origin: PointerPosition | null; last: PointerPosition | null }>({ origin: null, last: null })

  useEffect(() => {
    let hideTimer: number | undefined
    const scheduleHide = () => {
      window.clearTimeout(hideTimer)
      if (held) return
      hideTimer = window.setTimeout(() => {
        pointer.current.origin = pointer.current.last
        setPointerIdle(true)
      }, PLAYER_CHROME_HIDE_DELAY_MS)
    }
    const handleMouseMove = (event: MouseEvent) => {
      const { origin } = pointer.current
      pointer.current.last = { clientX: event.clientX, clientY: event.clientY }
      if (origin !== null && !pointerLeftDeadzone(origin, event)) return
      pointer.current.origin = pointer.current.last
      if (origin === null) return
      setPointerIdle(false)
      scheduleHide()
    }
    const handleVisibilityChange = () => {
      if (!document.hidden) scheduleHide()
    }

    scheduleHide()

    window.addEventListener("mousemove", handleMouseMove)
    window.addEventListener("resize", scheduleHide)
    window.addEventListener("focus", scheduleHide)
    window.addEventListener("pageshow", scheduleHide)
    document.addEventListener("fullscreenchange", scheduleHide)
    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => {
      window.clearTimeout(hideTimer)
      window.removeEventListener("mousemove", handleMouseMove)
      window.removeEventListener("resize", scheduleHide)
      window.removeEventListener("focus", scheduleHide)
      window.removeEventListener("pageshow", scheduleHide)
      document.removeEventListener("fullscreenchange", scheduleHide)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [held])

  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-libmpv-cursor-hidden", !chromeVisible)
    return () => document.documentElement.removeAttribute("data-libmpv-cursor-hidden")
  }, [chromeVisible])

  return (
    <main
      className="libmpv-overlay pointer-events-none flex h-full min-w-0 flex-col justify-between overflow-hidden"
      data-iris-phase={irisPhase}
    >
      <div
        className="libmpv-overlay-brand libmpv-overlay-chrome"
        data-visible={chromeVisible}
        aria-label="MediaFlick"
        aria-hidden={!chromeVisible}
      >
        <img src={mediaFlickLogo} alt="" />
        <span>
          Media<span>Flick</span>
        </span>
      </div>
      <div
        className="libmpv-overlay-chrome pointer-events-auto"
        data-visible={chromeVisible}
        aria-hidden={!chromeVisible}
        inert={!chromeVisible}
        onPointerEnter={() => setPointerOverBar(true)}
        onPointerLeave={() => setPointerOverBar(false)}
        onFocus={(event) => {
          setKeyboardFocusInBar(event.currentTarget.contains(event.target) && event.target.matches(":focus-visible"))
        }}
        onBlur={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
            setKeyboardFocusInBar(false)
          }
        }}
      >
        <PlayerBar onMenuOpenChange={setPlayerMenuOpen} />
      </div>
    </main>
  )
}

export function AppShell({ children }: { children: ReactNode }) {
  const location = useLocation()
  const detailNavigation = useComputedDetailNavigationState()
  const isMobile = useIsMobile()
  const { pointerIsOverSidebar, onPointerEnter, onPointerLeave } = useSidebarHover()
  const [userMenuIsOpen, setUserMenuIsOpen] = useState(false)
  const sidebarOpen = isMobile || sidebarShouldBeOpen(location.pathname, pointerIsOverSidebar, userMenuIsOpen)
  const settings = useSettings()
  const player = usePlayerState()
  const viewing = useViewing()
  const cardPreviews = settings.data?.appearance.cardPreviews !== false
  const systemReducedMotion = usePrefersReducedMotion()
  const reducedMotion = systemReducedMotion || settings.data?.appearance.reducedMotion === true
  const integratedPlayback = Boolean(
    settings.data?.capabilities.integratedLibmpvOverlay &&
      player.data?.active &&
      player.data.nowPlaying?.kind === "video",
  )
  const [irisPhase, setIrisPhase] = useState<IrisPhase>(() => initialIrisPhase(integratedPlayback))
  const nextPhase = nextIrisPhase(irisPhase, integratedPlayback, reducedMotion)
  if (nextPhase !== irisPhase) {
    setIrisPhase(nextPhase)
  }
  const irisShellRef = useRef<HTMLDivElement | null>(null)
  const irisTimingRef = useRef<IrisTransitionState>(initialIrisTransition(integratedPlayback))
  const libmpvActive = irisPhase !== "idle"
  usePlaybackEventsBridge()
  usePlaybackKeys()

  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-libmpv-playback", libmpvActive)
    return () => document.documentElement.removeAttribute("data-libmpv-playback")
  }, [libmpvActive])

  useLayoutEffect(() => {
    const nextTiming = stepIrisTransition(
      irisTimingRef.current,
      integratedPlayback,
      reducedMotion,
      performance.now(),
    )
    irisTimingRef.current = nextTiming
    const shell = irisShellRef.current
    if (shell) {
      const delayMs = irisAnimationDelayMs(nextTiming)
      shell.style.animationDelay = delayMs < 0 ? `${delayMs.toFixed(1)}ms` : ""
    }
    if (irisPhase !== "entering" && irisPhase !== "exiting") return
    const timeoutMs = irisRemainingMs(nextTiming) + IRIS_FALLBACK_BUFFER_MS
    const timer = window.setTimeout(() => {
      irisTimingRef.current = finishIrisTransition(irisTimingRef.current)
      setIrisPhase((current) => finishIrisPhase(current))
    }, timeoutMs)
    return () => window.clearTimeout(timer)
  }, [irisPhase, integratedPlayback, reducedMotion])

  const handleIrisAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    const expected =
      irisPhase === "entering"
        ? "playback-iris-enter"
        : irisPhase === "exiting"
          ? "playback-iris-exit"
          : null
    if (expected === null || event.animationName !== expected) return
    irisTimingRef.current = finishIrisTransition(irisTimingRef.current)
    setIrisPhase((current) => (current === irisPhase ? finishIrisPhase(current) : current))
  }

  if (matchPath(READER_ROUTE, location.pathname) && irisPhase === "idle") {
    return <main className="h-full min-h-0 bg-background">{children}</main>
  }

  const showBrowseShell = irisPhase !== "active"
  const showOverlay = irisPhase === "entering" || irisPhase === "active"
  const irisTransitioning = irisPhase === "entering" || irisPhase === "exiting"

  return (
    <>
      {showBrowseShell ? (
        <div
          ref={irisShellRef}
          className={
            irisTransitioning
              ? "playback-iris-shell pointer-events-none h-full min-h-0 min-w-0"
              : "playback-iris-shell h-full min-h-0 min-w-0"
          }
          data-playback-iris={irisTransitioning ? irisPhase : undefined}
          inert={irisTransitioning}
          onAnimationEnd={handleIrisAnimationEnd}
        >
          <SettingsDraftGuard>
            <ArrivalsWatcher />
            <SidebarProvider
              open={sidebarOpen}
              data-sidebar-overlay={sidebarShouldOverlayContent(location.pathname) || undefined}
              className="app-experience h-full min-w-0 overflow-hidden"
            >
              <AppSidebar
                onPointerEnter={onPointerEnter}
                onPointerLeave={onPointerLeave}
                onUserMenuOpenChange={setUserMenuIsOpen}
              />
              <SidebarInset className="isolate min-h-0 min-w-0 overflow-hidden">
                <RouteScrollViewport>
                  <DetailNavigationContext.Provider value={detailNavigation}>
                    <PreviewProvider enabled={cardPreviews} delay={viewing.data?.previewDelayMs}>
                      {children}
                    </PreviewProvider>
                  </DetailNavigationContext.Provider>
                </RouteScrollViewport>
                {irisPhase === "idle" ? <PlayerBar /> : null}
              </SidebarInset>
            </SidebarProvider>
          </SettingsDraftGuard>
        </div>
      ) : null}
      {showOverlay ? (
        <IntegratedPlayerOverlay paused={Boolean(player.data?.paused)} irisPhase={irisPhase} />
      ) : null}
    </>
  )
}
