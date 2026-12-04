export type IrisPhase = "idle" | "entering" | "active" | "exiting"

export const IRIS_ENTER_MS = 920
export const IRIS_EXIT_MS = 840
export const IRIS_FALLBACK_BUFFER_MS = 140

export function initialIrisPhase(integratedPlayback: boolean): IrisPhase {
  return integratedPlayback ? "active" : "idle"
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
