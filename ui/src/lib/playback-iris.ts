export type IrisPhase = "idle" | "entering" | "active" | "exiting"

export interface IrisTransitionState {
  phase: IrisPhase
  startedAtMs: number
  initialOffsetMs: number
}

export const IRIS_ENTER_MS = 920
export const IRIS_EXIT_MS = 840
export const IRIS_FALLBACK_BUFFER_MS = 140

const BEZIER_P1X = 0.22
const BEZIER_P1Y = 1
const BEZIER_P2X = 0.36
const BEZIER_P2Y = 1

function clamp01(value: number): number {
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function cubicPoint(u: number, p1: number, p2: number): number {
  const inv = 1 - u
  return 3 * inv * inv * u * p1 + 3 * inv * u * u * p2 + u * u * u
}

export function irisEase(fraction: number): number {
  const x = clamp01(fraction)
  if (x === 0 || x === 1) return x
  let lo = 0
  let hi = 1
  let u = x
  for (let i = 0; i < 30; i++) {
    u = (lo + hi) / 2
    if (cubicPoint(u, BEZIER_P1X, BEZIER_P2X) < x) lo = u
    else hi = u
  }
  return cubicPoint(u, BEZIER_P1Y, BEZIER_P2Y)
}

export function invertIrisEase(progress: number): number {
  const y = clamp01(progress)
  if (y === 0 || y === 1) return y
  let lo = 0
  let hi = 1
  let u = y
  for (let i = 0; i < 30; i++) {
    u = (lo + hi) / 2
    if (cubicPoint(u, BEZIER_P1Y, BEZIER_P2Y) < y) lo = u
    else hi = u
  }
  return cubicPoint(u, BEZIER_P1X, BEZIER_P2X)
}

function irisPhaseDurationMs(phase: IrisPhase): number {
  if (phase === "entering") return IRIS_ENTER_MS
  if (phase === "exiting") return IRIS_EXIT_MS
  return 0
}

export function initialIrisPhase(integratedPlayback: boolean): IrisPhase {
  return integratedPlayback ? "active" : "idle"
}

export function initialIrisTransition(integratedPlayback: boolean): IrisTransitionState {
  return {
    phase: initialIrisPhase(integratedPlayback),
    startedAtMs: 0,
    initialOffsetMs: 0,
  }
}

export function nextIrisPhase(
  current: IrisPhase,
  integratedPlayback: boolean,
  reducedMotion: boolean,
): IrisPhase {
  if (reducedMotion) {
    return integratedPlayback ? "active" : "idle"
  }
  if (integratedPlayback) {
    return current === "active" ? "active" : "entering"
  }
  return current === "idle" ? "idle" : "exiting"
}

export function finishIrisPhase(current: IrisPhase): IrisPhase {
  if (current === "entering") return "active"
  if (current === "exiting") return "idle"
  return current
}

export function irisVisualOpenness(state: IrisTransitionState, nowMs: number): number {
  if (state.phase === "active") return 1
  if (state.phase === "idle") return 0
  const durationMs = irisPhaseDurationMs(state.phase)
  const elapsedMs = Math.max(0, nowMs - state.startedAtMs)
  const fraction = clamp01((state.initialOffsetMs + elapsedMs) / durationMs)
  const eased = irisEase(fraction)
  return state.phase === "entering" ? eased : 1 - eased
}

export function stepIrisTransition(
  current: IrisTransitionState,
  integratedPlayback: boolean,
  reducedMotion: boolean,
  nowMs: number,
): IrisTransitionState {
  const targetPhase = nextIrisPhase(current.phase, integratedPlayback, reducedMotion)
  if (targetPhase === current.phase) return current
  if (targetPhase === "idle" || targetPhase === "active") {
    return { phase: targetPhase, startedAtMs: nowMs, initialOffsetMs: 0 }
  }
  const reversing =
    (current.phase === "entering" && targetPhase === "exiting") ||
    (current.phase === "exiting" && targetPhase === "entering")
  if (!reversing) {
    return { phase: targetPhase, startedAtMs: nowMs, initialOffsetMs: 0 }
  }
  const openness = irisVisualOpenness(current, nowMs)
  const targetDurationMs = irisPhaseDurationMs(targetPhase)
  const targetFraction =
    targetPhase === "entering" ? invertIrisEase(openness) : invertIrisEase(1 - openness)
  return {
    phase: targetPhase,
    startedAtMs: nowMs,
    initialOffsetMs: targetFraction * targetDurationMs,
  }
}

export function finishIrisTransition(current: IrisTransitionState): IrisTransitionState {
  const finished = finishIrisPhase(current.phase)
  if (finished === current.phase) return current
  return { phase: finished, startedAtMs: current.startedAtMs, initialOffsetMs: 0 }
}

export function irisAnimationDelayMs(state: IrisTransitionState): number {
  if ((state.phase !== "entering" && state.phase !== "exiting") || state.initialOffsetMs <= 0) {
    return 0
  }
  return -state.initialOffsetMs
}

export function irisRemainingMs(state: IrisTransitionState): number {
  const durationMs = irisPhaseDurationMs(state.phase)
  if (durationMs === 0) return 0
  return Math.max(0, Math.round(durationMs - state.initialOffsetMs))
}
