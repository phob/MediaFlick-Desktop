const SWITCH = 15.4
const after = (seconds) => SWITCH + seconds

export const BEATS = {
  searchOpen: 2.3,
  typeStart: 2.75,
  typeEnd: 3.55,
  noResults: 3.8,
  seerr: 5.3,
  seerrRequest: 6.9,
  radarr: 8,
  radarrStart: 8.6,
  radarrEnd: 10.3,
  again: 10.9,
  searchAgain: 11.65,
  found: 11.8,
  recap: 13,
  suckStart: 14.9,
  burst: SWITCH,
  wordmarkOut: after(1.05),
  browseStart: after(0.7),
  discover: after(1.1),
  browseEnd: after(3.15),
  liftStart: after(3),
  cursorIn: after(3.5),
  liftEnd: after(3.75),
  request: after(4.15),
  downloadStart: after(4.4),
  library: after(4.92),
  downloadEnd: after(5.8),
  play: after(6.35),
  expandEnd: after(7.1),
  landStart: after(8.5),
  landEnd: after(9.45),
}

export const clamp01 = (v) => Math.max(0, Math.min(1, v))
export const lerp = (a, b, t) => a + (b - a) * t
export const span = (t, a, b) => clamp01((t - a) / (b - a))
export const easeOut = (t) => 1 - (1 - t) ** 3
export const easeIn = (t) => t ** 3
export const easeInOut = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)
export const easeOutBack = (t) => 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2
export const pulse = (t, at, length) => (t < at || t > at + length ? 0 : Math.sin(((t - at) / length) * Math.PI))

export function downloadProgress(t) {
  const p = span(t, BEATS.downloadStart, BEATS.downloadEnd)
  return clamp01(p + 0.045 * Math.sin(p * Math.PI * 4) * (1 - p))
}
