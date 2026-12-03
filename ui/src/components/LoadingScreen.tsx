import { useEffect, useState } from "react"
import appIcon from "../../../distribution/app-icon.png?inline"
import { useT } from "@/lib/i18n"
import { signalWindowReady, windowRevealed } from "@/lib/startup"

const HIDDEN_PAINT_FALLBACK_MS = 100

function nextPaint() {
  if (!windowRevealed() || document.visibilityState === "hidden") return Promise.resolve()
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      window.clearTimeout(fallback)
      resolve()
    }
    const fallback = window.setTimeout(finish, HIDDEN_PAINT_FALLBACK_MS)
    requestAnimationFrame(() => requestAnimationFrame(finish))
  })
}

export function LoadingScreen({
  ready,
  revealWhileLoading = false,
}: {
  ready: boolean
  revealWhileLoading?: boolean
}) {
  const t = useT()
  const [mounted, setMounted] = useState(true)

  useEffect(() => {
    if (!revealWhileLoading || windowRevealed()) return
    signalWindowReady()
  }, [revealWhileLoading])

  useEffect(() => {
    if (!ready) return
    let cancelled = false
    void nextPaint().then(() => {
      if (!cancelled) setMounted(false)
    })
    return () => { cancelled = true }
  }, [ready])

  useEffect(() => {
    if (mounted) return
    if (!windowRevealed()) signalWindowReady()
  }, [mounted])

  if (!mounted) return null

  return (
    <div
      className="loading-screen"
      role="status"
      aria-label={t("loading.ariaLabel")}
    >
      <div className="loading-screen-content">
        <img className="loading-screen-logo" src={appIcon} alt="MediaFlick" />
        <div
          className="loading-screen-progress"
          role="progressbar"
          aria-label={t("loading.ariaLabel")}
          aria-valuetext={t("loading.valueText")}
        >
          <span className="loading-screen-progress-fill" />
        </div>
      </div>
    </div>
  )
}
