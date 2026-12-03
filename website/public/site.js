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
const introVideo = document.getElementById("intro-video")
const introCaption = document.querySelector("[data-intro-caption]")
const tourActions = document.querySelector("[data-tour-actions]")
const tourTime = document.querySelector("[data-tour-time]")
const tourRestart = document.querySelector("[data-tour-restart]")
const tourToggle = document.querySelector("[data-tour-toggle]")
const tourRail = document.querySelector("[data-tour-rail]")
const tourChapters = [...document.querySelectorAll("[data-tour-chapter]")]
const inView = new Set()
const pausedByViewer = new Set()
let introRaf = 0
let userInteracted = false

const introChapters = tourChapters.map((button) => ({
  button,
  id: button.dataset.tourChapter ?? "",
  start: Number(button.dataset.start ?? 0),
  end: Number(button.dataset.end ?? 0),
  caption: button.dataset.caption ?? "",
}))

function formatClock(seconds) {
  const clamped = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  const min = Math.floor(clamped / 60)
  const rem = clamped % 60
  return `${min}:${String(rem).padStart(2, "0")}`
}

function pulseFrom(element, strength) {
  if (!element) return
  const rect = element.getBoundingClientRect()
  window.dispatchEvent(new CustomEvent("mf:pulse", {
    detail: { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5, strength },
  }))
}

function introDuration() {
  if (introVideo && Number.isFinite(introVideo.duration) && introVideo.duration > 0) return introVideo.duration
  return introChapters.at(-1)?.end ?? 0
}

function renderIntro() {
  if (!introVideo) return
  const total = introDuration()
  const rawTime = Number.isFinite(introVideo.currentTime) ? introVideo.currentTime : 0
  const t = total > 0 ? Math.max(0, Math.min(total, rawTime)) : Math.max(0, rawTime)
  let index = 0
  for (let i = 0; i < introChapters.length; i++) {
    if (t >= introChapters[i].start - 0.05) index = i
  }
  const activeChapter = introChapters[index]
  const playing = !introVideo.paused && !introVideo.ended && !reducedMotion.matches

  if (introCaption && activeChapter?.caption) introCaption.textContent = activeChapter.caption
  if (tourTime) {
    tourTime.textContent = `${formatClock(t)} / ${formatClock(total)}`
    tourTime.dataset.tourState = playing ? "playing" : "paused"
  }
  if (tourToggle) {
    const paused = introVideo.paused
    tourToggle.textContent = paused ? "Play" : "Pause"
    tourToggle.setAttribute("aria-label", `${paused ? "Play" : "Pause"} introduction video`)
  }
  for (let i = 0; i < introChapters.length; i++) {
    const chapter = introChapters[i]
    const active = i === index
    const done = i < index
    const end = i === introChapters.length - 1 ? Math.max(total, chapter.end) : chapter.end
    const span = Math.max(0.01, end - chapter.start)
    const progress = Math.max(0, Math.min(1, (t - chapter.start) / span))
    const ratio = done ? 1 : active ? (reducedMotion.matches ? 1 : progress) : 0
    chapter.button.style.setProperty("--ch-p", ratio.toFixed(4))
    chapter.button.toggleAttribute("data-active", active)
    chapter.button.toggleAttribute("data-done", done)
    if (active) chapter.button.setAttribute("aria-current", "true")
    else chapter.button.removeAttribute("aria-current")
  }
}

function stopIntroRaf() {
  if (introRaf) {
    cancelAnimationFrame(introRaf)
    introRaf = 0
  }
}

function stepIntroRaf() {
  introRaf = 0
  if (!introVideo || introVideo.paused || document.hidden || reducedMotion.matches) {
    renderIntro()
    return
  }
  renderIntro()
  introRaf = requestAnimationFrame(stepIntroRaf)
}

function syncIntroChrome() {
  if (!introVideo) return
  const showInteractive = !reducedMotion.matches
  if (tourActions) tourActions.hidden = !showInteractive
  if (tourTime) tourTime.hidden = !showInteractive
  if (tourRestart) tourRestart.hidden = !showInteractive
  if (tourToggle) tourToggle.hidden = !showInteractive
  if (tourRail) tourRail.hidden = false
  renderIntro()
  if (!introVideo.paused && !document.hidden && !reducedMotion.matches) {
    introRaf ||= requestAnimationFrame(stepIntroRaf)
  } else {
    stopIntroRaf()
  }
}

function armAutoplayFallback() {
  const retry = () => {
    if (!introVideo || reducedMotion.matches || pausedByViewer.has(introVideo) || !inView.has(introVideo)) return
    introVideo.muted = true
    introVideo.play().catch(() => undefined)
  }
  window.addEventListener("pointerdown", retry, { capture: true, once: true })
  window.addEventListener("keydown", retry, { capture: true, once: true })
}

function syncVideo(video) {
  const play = !reducedMotion.matches && !document.hidden && inView.has(video) && !pausedByViewer.has(video) && !video.closest("[hidden]")
  if (play) {
    video.preload = "auto"
    video.muted = true
    const attempt = video.play()
    if (attempt && video === introVideo) attempt.catch(armAutoplayFallback)
    else attempt?.catch(() => undefined)
  } else if (!video.paused) {
    video.pause()
  }
}

function syncToggles() {
  for (const toggle of toggles) {
    const video = document.getElementById(toggle.dataset.video)
    toggle.hidden = reducedMotion.matches || !video || Boolean(video.closest("[hidden]"))
  }
  syncIntroChrome()
}

function applyMotionPreference() {
  for (const video of loops) {
    if (reducedMotion.matches) {
      video.removeAttribute("autoplay")
      video.controls = true
      if (!video.paused) video.pause()
    } else {
      video.controls = false
    }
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

if (introVideo) {
  const rect = introVideo.getBoundingClientRect()
  if (rect.bottom > 0 && rect.top < innerHeight) inView.add(introVideo)

  const markInteracted = () => { userInteracted = true }
  window.addEventListener("pointerdown", markInteracted, { capture: true, once: true })
  window.addEventListener("keydown", markInteracted, { capture: true, once: true })

  for (const eventName of ["play", "pause", "timeupdate", "seeked", "loadedmetadata", "ended"]) {
    introVideo.addEventListener(eventName, () => {
      if (eventName === "play" && reducedMotion.matches && !userInteracted) {
        introVideo.pause()
      }
      syncIntroChrome()
    })
  }

  introVideo.addEventListener("click", () => {
    if (reducedMotion.matches) return
    if (introVideo.paused) {
      pausedByViewer.delete(introVideo)
      inView.add(introVideo)
      introVideo.muted = true
      introVideo.play().catch(() => undefined)
    } else {
      pausedByViewer.add(introVideo)
      introVideo.pause()
    }
    syncIntroChrome()
  })

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopIntroRaf()
      for (const video of loops) syncVideo(video)
    } else {
      for (const video of loops) syncVideo(video)
      syncIntroChrome()
    }
  })
}

tourRestart?.addEventListener("click", () => {
  if (!introVideo) return
  introVideo.currentTime = 0
  pausedByViewer.delete(introVideo)
  if (!reducedMotion.matches) {
    inView.add(introVideo)
    introVideo.muted = true
    introVideo.play().catch(() => undefined)
  }
  syncIntroChrome()
  pulseFrom(tourRestart, 0.75)
})

tourToggle?.addEventListener("click", () => {
  if (!introVideo || reducedMotion.matches) return
  if (introVideo.paused) {
    pausedByViewer.delete(introVideo)
    inView.add(introVideo)
    introVideo.muted = true
    introVideo.play().catch(() => undefined)
  } else {
    pausedByViewer.add(introVideo)
    introVideo.pause()
  }
  syncIntroChrome()
})

for (const chapter of introChapters) {
  chapter.button.addEventListener("click", () => {
    if (!introVideo) return
    introVideo.currentTime = chapter.start
    if (!reducedMotion.matches) {
      pausedByViewer.delete(introVideo)
      inView.add(introVideo)
      introVideo.muted = true
      introVideo.play().catch(() => undefined)
    } else if (!introVideo.paused) {
      introVideo.pause()
    }
    syncIntroChrome()
    pulseFrom(chapter.button, 0.85)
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
      video.muted = true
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

  const select = (tab) => {
    for (const other of tabs) {
      const selected = other === tab
      other.setAttribute("aria-selected", String(selected))
      other.tabIndex = selected ? 0 : -1
      panelOf(other).hidden = !selected
    }
    for (const caption of group.querySelectorAll("[data-caption-for]")) caption.hidden = caption.dataset.captionFor !== tab.dataset.tab
    const activePanel = panelOf(tab)
    for (const video of group.querySelectorAll("video[data-loop]")) {
      if (activePanel.contains(video)) {
        pausedByViewer.delete(video)
        video.preload = "auto"
        if (!reducedMotion.matches) {
          inView.add(video)
          video.muted = true
          video.play().catch(() => undefined)
        } else if (!video.paused) {
          video.pause()
        }
      } else {
        syncVideo(video)
      }
    }
    syncToggles()
  }

  for (const tab of tabs) tab.addEventListener("click", () => select(tab))
  group.querySelector("[role=tablist]")?.addEventListener("keydown", (event) => {
    const current = tabs.indexOf(document.activeElement)
    if (current < 0) return
    const next = { ArrowRight: current + 1, ArrowLeft: current - 1, Home: 0, End: tabs.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const target = tabs[(next + tabs.length) % tabs.length]
    target.focus()
    select(target)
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
    const primaryUrl = suffix && urlFor(suffix)
    if (primary && primaryUrl) primary.href = primaryUrl
  })
  .catch(() => undefined)
