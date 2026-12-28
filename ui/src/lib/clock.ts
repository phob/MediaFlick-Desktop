import { useEffect } from "react"

const MAX_DEADLINE_STEP_MS = 24 * 60 * 60 * 1_000

export function everySecond(onTick: () => void) {
  const timer = window.setInterval(onTick, 1_000)
  return () => window.clearInterval(timer)
}

export function useRefreshAt(deadlineMs: number | null, nowMs: number, onTick: (now: number) => void) {
  useEffect(() => {
    if (deadlineMs === null) return
    const check = () => {
      if (Date.now() >= deadlineMs) onTick(Date.now())
    }
    const delay = Math.min(Math.max(0, deadlineMs - Date.now()), MAX_DEADLINE_STEP_MS)
    const timer = window.setTimeout(() => onTick(Date.now()), delay)
    document.addEventListener("visibilitychange", check)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", check)
    }
  }, [deadlineMs, nowMs, onTick])
}
