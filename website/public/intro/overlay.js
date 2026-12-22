import { BEATS, clamp01, downloadProgress, easeIn, easeInOut, easeOut, easeOutBack, lerp, pulse, span } from "./timeline.js?v=5"

const CAPTIONS = {
  old: [0.3, BEATS.searchOpen - 0.35],
  jellyfin: [BEATS.searchOpen - 0.3, BEATS.seerr],
  seerr: [BEATS.seerr + 0.1, BEATS.radarr],
  radarr: [BEATS.radarr + 0.1, BEATS.again],
  again: [BEATS.again + 0.1, BEATS.recap],
  recap: [BEATS.recap + 0.25, BEATS.suckStart + 0.15],
  discover: [BEATS.discover, BEATS.browseEnd + 0.2],
  click: [BEATS.liftEnd - 0.15, BEATS.library],
  library: [BEATS.library, BEATS.play - 0.05],
  play: [BEATS.play + 0.35, BEATS.landStart - 0.1],
}

export function createOverlay(root, stage) {
  const find = (name) => root.querySelector(`[data-intro-${name}]`)
  const captions = Object.entries(CAPTIONS).map(([name, [from, to]]) => ({ element: find(`line-${name}`), from, to }))
  const missing = find("missing")
  const wordmark = find("wordmark")
  const action = find("action")
  const label = find("label")
  const fill = find("fill")
  const cursor = find("cursor")
  const player = find("player")
  const seek = find("seek")
  const clock = find("clock")

  function renderCaptions(t) {
    for (const { element, from, to } of captions) {
      const enter = easeOut(span(t, from, from + 0.32))
      const leave = easeIn(span(t, to - 0.2, to))
      element.style.opacity = String(enter * (1 - leave))
      element.style.transform = `translate3d(0, ${lerp(28, 0, enter) - leave * 18}px, 0)`
    }
    missing.style.opacity = String(span(t, BEATS.noResults + 0.15, BEATS.noResults + 0.35))
  }

  function renderWordmark(t) {
    const enter = easeOutBack(span(t, BEATS.burst + 0.05, BEATS.burst + 0.5))
    const leave = easeIn(span(t, BEATS.wordmarkOut - 0.3, BEATS.wordmarkOut))
    wordmark.style.opacity = String(span(t, BEATS.burst + 0.05, BEATS.burst + 0.25) * (1 - leave))
    wordmark.style.transform = `translate(-50%, -50%) scale(${lerp(0.4, 1, enter) + leave * 1.6})`
  }

  function renderAction(t, anchor) {
    const enter = easeOutBack(span(t, BEATS.liftEnd - 0.15, BEATS.liftEnd + 0.2))
    const leave = span(t, BEATS.play, BEATS.play + 0.18)
    const progress = downloadProgress(t)
    const press = pulse(t, BEATS.request - 0.05, 0.2) + pulse(t, BEATS.play - 0.1, 0.2)
    const ready = t >= BEATS.downloadEnd + 0.1
    const state = ready ? "play" : t >= BEATS.downloadStart ? "loading" : t >= BEATS.request ? "requested" : "request"
    if (action.dataset.state !== state) action.dataset.state = state
    const copy = { play: "Play", loading: `Downloading ${Math.round(progress * 100)}%`, requested: "Requested", request: "Request" }[state]
    if (label.textContent !== copy) label.textContent = copy
    fill.style.transform = `scaleX(${state === "loading" ? progress : 0})`
    action.style.opacity = String(clamp01(span(t, BEATS.liftEnd - 0.15, BEATS.liftEnd)) * (1 - leave))
    const pop = ready ? pulse(t, BEATS.downloadEnd + 0.1, 0.3) * 0.12 : 0
    action.style.transform = `translate(-50%, 0) translate(${anchor.x}px, ${anchor.y + anchor.h / 2 + 22}px) scale(${lerp(0.7, 1, enter) - press * 0.08 + pop})`
  }

  function cursorAt(t, anchor) {
    const { innerWidth: w, innerHeight: h } = window
    const button = { x: anchor.x + 48, y: anchor.y + anchor.h / 2 + 52 }
    const on = t < BEATS.burst ? stage.targets() : null
    const rest = [w * 0.62, h * 0.7]
    const before = on && [
      [0, w * 0.6, h * 0.62], [1.4, w * 0.6, h * 0.62], [BEATS.searchOpen - 0.1, on.search.x, on.search.y], [BEATS.searchOpen + 0.1, on.search.x, on.search.y],
      [BEATS.typeStart + 0.2, on.field.x, on.field.y + 60], [BEATS.seerr + 0.4, on.field.x, on.field.y + 60],
      [BEATS.seerrRequest - 0.15, on.seerr.x + 30, on.seerr.y + 6], [BEATS.radarr, on.seerr.x + 30, on.seerr.y + 6],
      [BEATS.radarr + 0.7, ...rest], [BEATS.again + 0.1, ...rest], [BEATS.searchAgain - 0.05, on.field.x, on.field.y],
      [BEATS.found + 0.1, on.field.x, on.field.y], [BEATS.found + 0.6, on.found.x, on.found.y], [BEATS.recap, on.found.x, on.found.y],
      [BEATS.recap + 0.8, w * 0.5, h * 0.5], [BEATS.burst, w * 0.5, h * 0.5],
    ]
    const after = [
      [BEATS.cursorIn, w * 0.78, h * 1.04], [BEATS.request - 0.12, button.x, button.y], [BEATS.request + 0.2, button.x, button.y],
      [BEATS.downloadStart + 0.5, button.x + 96, button.y + 26], [BEATS.play - 0.38, button.x + 96, button.y + 26],
      [BEATS.play - 0.12, button.x - 12, button.y], [99, button.x - 12, button.y],
    ]
    const path = before || after
    const next = Math.max(1, path.findIndex(([at]) => at > t))
    const [t0, x0, y0] = path[next - 1]
    const [t1, x1, y1] = path[next]
    const p = easeInOut(span(t, t0, t1))
    return { x: lerp(x0, x1, p), y: lerp(y0, y1, p) }
  }

  function renderCursor(t, anchor) {
    const { x, y } = cursorAt(t, anchor)
    const click = [BEATS.searchOpen, BEATS.seerrRequest, BEATS.searchAgain].reduce((sum, at) => sum + pulse(t, at - 0.1, 0.22), 0)
      + pulse(t, BEATS.request - 0.06, 0.18) + pulse(t, BEATS.play - 0.08, 0.18)
    const shown = t < BEATS.burst ? 1 - span(t, BEATS.recap, BEATS.recap + 0.4) : span(t, BEATS.cursorIn, BEATS.cursorIn + 0.1) * (1 - span(t, BEATS.play + 0.1, BEATS.play + 0.3))
    cursor.style.opacity = String(shown)
    cursor.style.transform = `translate(${x}px, ${y}px) scale(${1 - click * 0.24})`
  }

  function renderPlayer(t) {
    const shown = easeOut(span(t, BEATS.expandEnd - 0.2, BEATS.expandEnd + 0.15)) * (1 - span(t, BEATS.landStart - 0.2, BEATS.landStart))
    const played = Math.max(0, t - BEATS.expandEnd)
    player.style.opacity = String(shown)
    player.style.transform = `translate3d(0, ${(1 - shown) * 100}%, 0)`
    seek.style.transform = `scaleX(${0.004 + played * 0.006})`
    const copy = `0:0${Math.floor(played)} / 20:00`
    if (clock.textContent !== copy) clock.textContent = copy
  }

  return {
    render(t) {
      const anchor = stage.project()
      renderCaptions(t)
      renderWordmark(t)
      renderAction(t, anchor)
      renderCursor(t, anchor)
      renderPlayer(t)
    },
  }
}
