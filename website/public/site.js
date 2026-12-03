const root = document.documentElement
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")

const chrome = document.querySelector("[data-chrome]")
const spyTargets = [...document.querySelectorAll(".chrome-nav a[href^='#'], [data-spy]")]
const nav = document.querySelector(".chrome-nav")
const spySections = [...document.querySelectorAll("main > section[id]")]
let spyFrame = 0

function spy() {
  spyFrame = 0
  chrome?.toggleAttribute("data-scrolled", scrollY > 8)
  const line = innerHeight * 0.4
  const atBottom = innerHeight + scrollY >= root.scrollHeight - 2
  const current = atBottom ? spySections.at(-1) : spySections.findLast((section) => section.getBoundingClientRect().top <= line)
  const id = current?.id ?? ""
  for (const target of spyTargets) {
    const matches = target.getAttribute("href") === `#${id}`
    if (matches) target.setAttribute("aria-current", "location")
    else target.removeAttribute("aria-current")
  }
  const active = nav?.querySelector("a[aria-current]")
  nav?.toggleAttribute("data-ink", Boolean(active))
  if (active) {
    nav.style.setProperty("--ink-x", `${active.offsetLeft}px`)
    nav.style.setProperty("--ink-w", `${active.offsetWidth}px`)
  }
}

addEventListener("scroll", () => {
  spyFrame ||= requestAnimationFrame(spy)
}, { passive: true })
addEventListener("resize", spy)
spy()

const loops = [...document.querySelectorAll("video[data-loop]")]
const toggles = [...document.querySelectorAll("[data-video-toggle]")]
const stage = document.querySelector("[data-stage]")
const heroFrame = stage?.querySelector(".frame-hero")
const tourTab = document.getElementById("stage-tab-tour")
const tourStage = document.querySelector("[data-tour-stage]")
const tourSlides = [...document.querySelectorAll("[data-tour-slide]")]
const tourCaption = document.querySelector('[data-caption-for="tour"]')
const tourActions = document.querySelector("[data-tour-actions]")
const tourTime = document.querySelector("[data-tour-time]")
const tourRestart = document.querySelector("[data-tour-restart]")
const tourToggle = document.querySelector("[data-tour-toggle]")
const tourRail = document.querySelector("[data-tour-rail]")
const tourChapters = [...document.querySelectorAll("[data-tour-chapter]")]
const inView = new Set()
const pausedByViewer = new Set()

const TOUR_STOPS = [
  { id: "living", caption: "Living Library on Les Vampires — arriving episodes, live upgrade progress, ghost seasons and Downloading · 7." },
  { id: "timeline", caption: "Release timeline anchored on today — past 30 days marked on disk or missing, then what's coming." },
  { id: "details", caption: "Twelve rating sources cached once on the server, full cast rail, and video and audio stream specs." },
  { id: "search", caption: "Local SQLite search matches titles, original titles and genres as you type, past 100,000 items." },
  { id: "player", caption: "Built-in libmpv draws video natively under MediaFlick's own controls — nothing else to install." },
]
const STOP_SECONDS = 3.5
const TOUR_DURATION = TOUR_STOPS.length * STOP_SECONDS
let tourElapsed = 0
let tourPausedByViewer = false
let tourInView = false
let tourScrollGrace = 0
let tourRaf = 0
let tourClockStart = 0
let tourPrefetched = false

function formatTourClock(seconds) {
  const clamped = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  const min = Math.floor(clamped / 60)
  const rem = clamped % 60
  return `${min}:${String(rem).padStart(2, "0")}`
}

function tourIsVisible() {
  return Boolean(tourStage && !tourStage.closest("[hidden]"))
}

function tourIsRunning() {
  return tourIsVisible() && tourInView && !tourPausedByViewer && !document.hidden && !reducedMotion.matches
}

function prefetchTourSlides() {
  if (tourPrefetched) return
  tourPrefetched = true
  for (const slide of tourSlides) {
    slide.loading = "eager"
    slide.decode?.().catch(() => undefined)
  }
}

function renderTour() {
  if (!tourStage) return
  const clamped = ((tourElapsed % TOUR_DURATION) + TOUR_DURATION) % TOUR_DURATION
  const index = Math.min(TOUR_STOPS.length - 1, Math.floor(clamped / STOP_SECONDS))
  const stopProgress = Math.max(0, Math.min(1, (clamped - index * STOP_SECONDS) / STOP_SECONDS))
  const onTour = tourIsVisible()
  const playing = tourIsRunning()
  const activeStop = TOUR_STOPS[index]

  for (const slide of tourSlides) {
    const active = slide.dataset.tourSlide === activeStop.id
    slide.toggleAttribute("data-active", active)
    slide.style.setProperty("--slide-p", active && !reducedMotion.matches ? stopProgress.toFixed(4) : "0")
  }

  if (tourCaption) tourCaption.textContent = activeStop.caption

  if (tourTime) {
    tourTime.textContent = `${formatTourClock(clamped)} / ${formatTourClock(Math.floor(TOUR_DURATION))}`
    tourTime.dataset.tourState = playing ? "playing" : "paused"
  }

  if (tourToggle) {
    const paused = !playing
    tourToggle.textContent = paused ? "Play" : "Pause"
    tourToggle.setAttribute("aria-label", `${paused ? "Play" : "Pause"} tour`)
  }

  for (let i = 0; i < tourChapters.length; i++) {
    const chapter = tourChapters[i]
    const active = i === index
    const done = i < index
    const ratio = done ? 1 : active ? (reducedMotion.matches ? 1 : stopProgress) : 0
    chapter.style.setProperty("--ch-p", ratio.toFixed(4))
    chapter.toggleAttribute("data-active", active)
    chapter.toggleAttribute("data-done", done)
    if (onTour && active) chapter.setAttribute("aria-current", "true")
    else chapter.removeAttribute("aria-current")
  }
}

function stopTourRaf() {
  if (tourRaf) {
    cancelAnimationFrame(tourRaf)
    tourRaf = 0
  }
  tourClockStart = 0
}

function stepTourRaf(now) {
  tourRaf = 0
  if (!tourIsRunning()) {
    tourClockStart = 0
    renderTour()
    return
  }
  if (!tourClockStart) tourClockStart = now - tourElapsed * 1000
  tourElapsed = (((now - tourClockStart) / 1000) % TOUR_DURATION + TOUR_DURATION) % TOUR_DURATION
  renderTour()
  tourRaf = requestAnimationFrame(stepTourRaf)
}

function syncTourChrome() {
  const onTour = tourIsVisible()
  const showInteractive = onTour && !reducedMotion.matches
  if (tourActions) tourActions.hidden = !showInteractive
  if (tourTime) tourTime.hidden = !showInteractive
  if (tourRestart) tourRestart.hidden = !showInteractive
  if (tourToggle) tourToggle.hidden = !showInteractive
  if (tourRail) tourRail.hidden = !onTour
  if (onTour) {
    renderTour()
    if (tourIsRunning()) {
      if (!tourRaf) {
        tourClockStart = performance.now() - tourElapsed * 1000
        tourRaf = requestAnimationFrame(stepTourRaf)
      }
    } else {
      stopTourRaf()
    }
  } else {
    stopTourRaf()
    if (tourTime) tourTime.dataset.tourState = "paused"
    for (const chapter of tourChapters) chapter.removeAttribute("aria-current")
  }
}

function jumpTourTo(index) {
  const safeIndex = Math.max(0, Math.min(TOUR_STOPS.length - 1, index))
  prefetchTourSlides()
  tourElapsed = safeIndex * STOP_SECONDS
  tourPausedByViewer = false
  tourInView = true
  tourClockStart = performance.now() - tourElapsed * 1000
  syncTourChrome()
}

function pulseFrom(element, strength) {
  if (!element) return
  const rect = element.getBoundingClientRect()
  window.dispatchEvent(new CustomEvent("mf:pulse", {
    detail: { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5, strength },
  }))
}

function syncVideo(video) {
  const play = !reducedMotion.matches && inView.has(video) && !pausedByViewer.has(video) && !video.closest("[hidden]")
  if (play) {
    video.preload = "auto"
    video.play().catch(() => undefined)
  } else if (!video.paused) {
    video.pause()
  }
}

function syncToggles() {
  for (const toggle of toggles) {
    const video = document.getElementById(toggle.dataset.video)
    toggle.hidden = reducedMotion.matches || !video || Boolean(video.closest("[hidden]"))
  }
  syncTourChrome()
}

function applyMotionPreference() {
  for (const video of loops) {
    video.controls = reducedMotion.matches
    syncVideo(video)
  }
  syncToggles()
}

const videoObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) inView.add(entry.target)
      else inView.delete(entry.target)
      syncVideo(entry.target)
    }
  },
  { threshold: 0.05 },
)
for (const video of loops) videoObserver.observe(video)

if (tourStage) {
  new IntersectionObserver(
    ([entry]) => {
      if (!entry.isIntersecting && performance.now() < tourScrollGrace) return
      tourInView = entry.isIntersecting
      syncTourChrome()
    },
    { threshold: 0.05 },
  ).observe(tourStage)

  tourStage.addEventListener("click", () => {
    if (reducedMotion.matches || !tourIsVisible()) return
    tourPausedByViewer = !tourPausedByViewer
    if (!tourPausedByViewer) tourInView = true
    syncTourChrome()
  })

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopTourRaf()
    else syncTourChrome()
  })
}

if (tourTab) {
  tourTab.addEventListener("pointerenter", prefetchTourSlides, { once: true })
  tourTab.addEventListener("focus", prefetchTourSlides, { once: true })
}

tourRestart?.addEventListener("click", () => {
  jumpTourTo(0)
  pulseFrom(tourRestart, 0.75)
})

tourToggle?.addEventListener("click", () => {
  if (reducedMotion.matches) return
  tourPausedByViewer = !tourPausedByViewer
  if (!tourPausedByViewer) tourInView = true
  syncTourChrome()
})

for (const [index, chapter] of tourChapters.entries()) {
  chapter.addEventListener("click", () => {
    jumpTourTo(index)
    pulseFrom(chapter, 0.85)
  })
}

for (const toggle of toggles) {
  const video = document.getElementById(toggle.dataset.video)
  if (!video) continue
  const label = () => {
    toggle.textContent = video.paused ? "Play" : "Pause"
    toggle.setAttribute("aria-label", `${video.paused ? "Play" : "Pause"} the recording`)
  }
  video.addEventListener("play", label)
  video.addEventListener("pause", label)
  label()
  toggle.addEventListener("click", () => {
    if (video.paused) {
      pausedByViewer.delete(video)
      inView.add(video)
      video.preload = "auto"
      video.play().catch(() => undefined)
    } else {
      pausedByViewer.add(video)
      video.pause()
    }
  })
}
applyMotionPreference()
reducedMotion.addEventListener("change", applyMotionPreference)

for (const group of document.querySelectorAll("[data-tabs]")) {
  const tabs = [...group.querySelectorAll("[role=tab]")]
  const panelOf = (tab) => document.getElementById(tab.getAttribute("aria-controls"))

  const select = (tab, fromUser = false) => {
    for (const other of tabs) {
      const selected = other === tab
      other.setAttribute("aria-selected", String(selected))
      other.tabIndex = selected ? 0 : -1
      panelOf(other).hidden = !selected
    }
    if (group.hasAttribute("data-stage")) group.dataset.stageView = tab.dataset.tab
    for (const caption of group.querySelectorAll("[data-caption-for]")) caption.hidden = caption.dataset.captionFor !== tab.dataset.tab
    const activePanel = panelOf(tab)
    for (const video of group.querySelectorAll("video[data-loop]")) {
      if (activePanel.contains(video)) {
        pausedByViewer.delete(video)
        video.preload = "auto"
        if (!reducedMotion.matches) {
          inView.add(video)
          video.play().catch(() => undefined)
        } else if (!video.paused) {
          video.pause()
        }
      } else {
        syncVideo(video)
      }
    }
    if (tab === tourTab) {
      prefetchTourSlides()
      tourElapsed = 0
      tourPausedByViewer = false
      tourInView = true
      tourClockStart = performance.now()
      if (fromUser && heroFrame) {
        const rect = heroFrame.getBoundingClientRect()
        if (rect.top < 72 || rect.bottom > innerHeight) {
          tourScrollGrace = performance.now() + 700
          heroFrame.scrollIntoView({ block: "nearest", behavior: reducedMotion.matches ? "auto" : "smooth" })
        }
      }
    }
    syncToggles()
  }

  for (const tab of tabs) tab.addEventListener("click", () => select(tab, true))
  group.querySelector("[role=tablist]")?.addEventListener("keydown", (event) => {
    const current = tabs.indexOf(document.activeElement)
    if (current < 0) return
    const next = { ArrowRight: current + 1, ArrowLeft: current - 1, Home: 0, End: tabs.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const target = tabs[(next + tabs.length) % tabs.length]
    target.focus()
    select(target, true)
  })
}

const living = document.querySelector("[data-living]")
if (living) {
  const CYCLE_MS = 4500
  const buttons = [...living.querySelectorAll("[data-spot-button]")]
  const state = { inView: false, hovering: false, focused: false, chosen: false, timer: 0 }
  living.style.setProperty("--cycle", `${CYCLE_MS}ms`)

  const activate = (button) => {
    living.dataset.spot = button.dataset.spotButton
    for (const other of buttons) other.setAttribute("aria-pressed", String(other === button))
  }

  const schedule = () => {
    clearTimeout(state.timer)
    const cycling = state.inView && !state.hovering && !state.focused && !state.chosen && !reducedMotion.matches
    living.toggleAttribute("data-cycling", cycling)
    if (!cycling) return
    state.timer = setTimeout(() => {
      const current = buttons.findIndex((button) => button.dataset.spotButton === living.dataset.spot)
      activate(buttons[(current + 1) % buttons.length])
      schedule()
    }, CYCLE_MS)
  }

  for (const button of buttons) {
    button.addEventListener("click", () => {
      state.chosen = true
      activate(button)
      schedule()
    })
    button.addEventListener("focus", () => activate(button))
    button.addEventListener("pointerenter", (event) => {
      if (event.pointerType === "mouse") activate(button)
    })
  }
  const pause = (key, value) => (event) => {
    if (key === "hovering" && event.pointerType !== "mouse") return
    state[key] = value
    schedule()
  }
  living.addEventListener("pointerenter", pause("hovering", true))
  living.addEventListener("pointerleave", pause("hovering", false))
  living.addEventListener("focusin", pause("focused", true))
  living.addEventListener("focusout", pause("focused", false))
  new IntersectionObserver(([entry]) => {
    state.inView = entry.isIntersecting
    if (!state.inView && !state.chosen) activate(buttons[0])
    schedule()
  }, { threshold: 0.4 }).observe(living)
  reducedMotion.addEventListener("change", schedule)
}

const lightbox = document.querySelector("[data-lightbox]")
const shots = [...document.querySelectorAll("a[data-shot]")]
if (lightbox && shots.length) {
  const image = lightbox.querySelector("[data-lightbox-image]")
  const count = lightbox.querySelector("[data-lightbox-count]")
  const caption = lightbox.querySelector("[data-lightbox-caption]")
  const pad = (value) => String(value).padStart(2, "0")
  let current = 0
  let opener = null

  const show = (index) => {
    current = (index + shots.length) % shots.length
    const shot = shots[current]
    image.src = shot.href
    image.alt = shot.querySelector("img")?.alt ?? ""
    caption.textContent = shot.dataset.caption ?? ""
    count.textContent = `${pad(current + 1)} / ${pad(shots.length)}`
    if (!reducedMotion.matches) image.animate([{ opacity: 0, scale: 0.985 }, { opacity: 1, scale: 1 }], { duration: 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)" })
  }

  for (const [index, shot] of shots.entries()) {
    shot.addEventListener("click", (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      opener = shot
      show(index)
      lightbox.showModal()
    })
  }
  lightbox.querySelector("[data-lightbox-prev]")?.addEventListener("click", () => show(current - 1))
  lightbox.querySelector("[data-lightbox-next]")?.addEventListener("click", () => show(current + 1))
  lightbox.querySelector("[data-lightbox-close]")?.addEventListener("click", () => lightbox.close())
  lightbox.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
    if (step === undefined) return
    event.preventDefault()
    show(current + step)
  })
  lightbox.addEventListener("click", (event) => {
    if (event.target === lightbox) lightbox.close()
  })
  lightbox.addEventListener("close", () => opener?.focus())
}

const PLATFORMS = {
  windows: { name: "Windows", suffix: ".exe" },
  linux: { name: "Linux", suffix: "linux-x86_64.AppImage" },
  macos: { name: "macOS", suffix: null },
}

function detectPlatform() {
  const agent = navigator.userAgent.toLowerCase()
  const hint = (navigator.userAgentData?.platform ?? navigator.platform ?? agent).toLowerCase()
  if (hint.includes("win")) return "windows"
  if (hint.includes("mac")) return navigator.maxTouchPoints > 1 ? null : "macos"
  if (hint.includes("linux") && !agent.includes("android")) return "linux"
  return null
}

const platform = detectPlatform()
const primary = document.querySelector("[data-download-primary]")
const primaryLabel = document.querySelector("[data-download-label]")
if (platform) {
  document.querySelector(`[data-platform="${platform}"]`)?.setAttribute("data-recommended", "")
  if (primaryLabel) primaryLabel.textContent = platform === "macos" ? "Download for macOS (alpha)" : `Download for ${PLATFORMS[platform].name}`
}

fetch("https://api.github.com/repos/phob/MediaFlick-Desktop/releases/latest", { headers: { Accept: "application/vnd.github+json" } })
  .then((response) => (response.ok ? response.json() : null))
  .then((release) => {
    if (typeof release?.tag_name !== "string" || !Array.isArray(release.assets)) return
    const urlFor = (suffix) => {
      const asset = release.assets.find((candidate) => typeof candidate?.name === "string" && candidate.name.endsWith(suffix))
      const url = asset?.browser_download_url
      return typeof url === "string" && url.startsWith("https://github.com/") ? url : null
    }
    for (const element of document.querySelectorAll("[data-release-version]")) element.textContent = release.tag_name
    for (const link of document.querySelectorAll("a[data-asset-suffix]")) {
      const url = urlFor(link.dataset.assetSuffix)
      if (url) link.href = url
    }
    const suffix = platform && PLATFORMS[platform].suffix
    const url = suffix && urlFor(suffix)
    if (primary && url) primary.href = url
  })
  .catch(() => undefined)
