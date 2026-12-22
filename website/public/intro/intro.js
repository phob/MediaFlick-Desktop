import { createSound } from "./sound.js?v=5"
import { BEATS } from "./timeline.js?v=5"

const root = document.documentElement
const overlay = document.querySelector("[data-intro-overlay]")
const video = document.getElementById("intro-video")
const replay = document.querySelector("[data-intro-replay]")
const soundButton = overlay.querySelector("[data-intro-sound]")
const skipButton = overlay.querySelector("[data-intro-skip]")
const SKIP_EVENTS = ["pointerdown", "wheel", "touchmove", "keydown"]
const LOAD_LIMIT_MS = 5000
const MAX_STEP = 0.1
const SAMPLE_FRAMES = 20
const SLOW_FRAME_MS = 28
const SOUND_TAIL = 2.4
const SKIP_FADE = 0.3

let current = null

const visible = () => new Promise((resolve) => {
  if (!document.hidden) return resolve()
  const check = () => {
    if (document.hidden) return
    document.removeEventListener("visibilitychange", check)
    resolve()
  }
  document.addEventListener("visibilitychange", check)
})

function remember(key, value) {
  try {
    localStorage.setItem(key, value)
  } catch {
    void 0
  }
}

function recall(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function announce(state, event) {
  root.dataset.intro = state
  window.dispatchEvent(new CustomEvent(event))
}

function showSound(on) {
  soundButton.dataset.on = String(on)
  soundButton.querySelector("span").textContent = on ? "Mute" : "Sound"
}

function finish(run, fade) {
  if (run.finished) return
  run.finished = true
  cancelAnimationFrame(run.frame)
  for (const type of SKIP_EVENTS) removeEventListener(type, skip, true)
  removeEventListener("resize", resize)
  if (location.hash === "#intro") history.replaceState(null, "", location.pathname + location.search)
  run.sound.stop(fade ? SKIP_FADE : SOUND_TAIL)
  announce("done", "mf:intro-end")
  const close = () => {
    overlay.hidden = true
    run.stage?.dispose()
    current = null
    if (run.replayed) replay.focus({ preventScroll: true })
  }
  if (!fade) return close()
  const leaving = overlay.animate([{ opacity: 1 }, { opacity: 0 }], { duration: SKIP_FADE * 1000, easing: "ease-out", fill: "forwards" })
  leaving.finished.finally(() => {
    close()
    leaving.cancel()
  })
}

function skip(event) {
  if (event.type === "keydown") {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || /^(Shift|Control|Alt|Meta|Audio|Media)/.test(event.key)) return
    if (event.key === "Tab") {
      event.preventDefault()
      return (document.activeElement === soundButton ? skipButton : soundButton).focus()
    }
    if (document.activeElement === soundButton && (event.key === "Enter" || event.key === " ")) return
    event.preventDefault()
  } else if (soundButton.contains(event.target)) return
  finish(current, true)
}

function resize() {
  current.stage?.resize()
}

function play(run, view) {
  let last = performance.now()
  let sampled = 0
  let sampleStart = last
  const tick = (now) => {
    run.time += Math.min(MAX_STEP, Math.max(0, now - last) / 1000)
    last = now
    if (run.time >= BEATS.landEnd) return finish(run, false)
    if (run.time >= BEATS.landStart && root.dataset.intro === "playing") announce("landing", "mf:intro-landing")
    run.stage.render(run.time)
    view.render(run.time)
    run.sound.advance(run.time)
    overlay.dataset.introTime = run.time.toFixed(2)
    sampled += 1
    if (sampled === SAMPLE_FRAMES) {
      if ((now - sampleStart) / SAMPLE_FRAMES > SLOW_FRAME_MS) run.stage.lowerResolution()
      sampled = 0
      sampleStart = now
    }
    run.frame = requestAnimationFrame(tick)
  }
  run.frame = requestAnimationFrame(tick)
}

async function start(replayed) {
  const run = { replayed, stage: null, sound: createSound((on) => current === run && showSound(on)), frame: 0, time: 0, finished: false }
  current = run
  const wantSound = recall("mf-intro-sound") !== "off"
  showSound(wantSound && run.sound.enable())
  remember("mf-intro", "seen")
  delete overlay.dataset.introReady
  overlay.dataset.introTime = "0"
  overlay.hidden = false
  announce("playing", "mf:intro-start")
  video.pause()
  video.currentTime = 0
  if (replayed) scrollTo({ top: 0, behavior: "instant" })
  for (const type of SKIP_EVENTS) addEventListener(type, skip, { capture: true, passive: type === "wheel" || type === "touchmove" })
  addEventListener("resize", resize)
  await visible()
  if (getComputedStyle(overlay).position !== "fixed") return finish(run, false)
  const limit = setTimeout(() => finish(run, true), LOAD_LIMIT_MS)
  try {
    const [{ createStage }, { createOverlay }] = await Promise.all([import("./stage.js?v=5"), import("./overlay.js?v=5")])
    const used = overlay.querySelector("canvas")
    const canvas = used.cloneNode()
    used.replaceWith(canvas)
    const stage = await createStage(canvas, video)
    if (run.finished) return stage.dispose()
    run.stage = stage
    clearTimeout(limit)
    const view = createOverlay(overlay, stage)
    view.render(0)
    overlay.dataset.introReady = ""
    play(run, view)
  } catch {
    clearTimeout(limit)
    finish(run, true)
  }
}

soundButton.addEventListener("click", () => {
  if (!current || current.finished) return
  const on = soundButton.dataset.on !== "true"
  if (on) current.sound.enable()
  else current.sound.mute()
  remember("mf-intro-sound", on ? "on" : "off")
  showSound(on)
})
replay.addEventListener("click", () => {
  if (!current) start(true)
})

if (root.dataset.intro === "playing") start(false)
