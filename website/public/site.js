const root = document.documentElement
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")

const ACCENTS = new Set(["signal", "cobalt", "amber", "violet"])
const accentButtons = [...document.querySelectorAll("[data-accent-choice]")]

function applyAccent(value) {
  if (!ACCENTS.has(value)) return
  if (value === "signal") delete root.dataset.accent
  else root.dataset.accent = value
  for (const button of accentButtons) button.setAttribute("aria-pressed", String(button.dataset.accentChoice === value))
}

function storedAccent() {
  try {
    return localStorage.getItem("mf-accent")
  } catch {
    return null
  }
}

function storeAccent(value) {
  try {
    localStorage.setItem("mf-accent", value)
  } catch {
    return
  }
}

applyAccent(storedAccent())
for (const button of accentButtons) {
  button.addEventListener("click", () => {
    applyAccent(button.dataset.accentChoice)
    storeAccent(button.dataset.accentChoice)
  })
}
const swatches = document.querySelector("[data-swatches]")
if (swatches) swatches.hidden = false

const chrome = document.querySelector("[data-chrome]")
const markScrolled = () => chrome?.toggleAttribute("data-scrolled", scrollY > 8)
addEventListener("scroll", markScrolled, { passive: true })
markScrolled()

const navLinks = [...document.querySelectorAll(".chrome-nav a[href^='#']")]
const sectionObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      for (const link of navLinks) link.toggleAttribute("aria-current", link.getAttribute("href") === `#${entry.target.id}`)
    }
  },
  { rootMargin: "-45% 0px -50% 0px" },
)
for (const section of document.querySelectorAll("main > section[id]")) sectionObserver.observe(section)

if (!reducedMotion.matches) {
  root.classList.add("motion")
  const revealObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.classList.add("is-visible")
        revealObserver.unobserve(entry.target)
      }
    },
    { rootMargin: "0px 0px -6% 0px" },
  )
  for (const element of document.querySelectorAll(".reveal")) revealObserver.observe(element)
}

const loops = [...document.querySelectorAll("video[data-loop]")]
const toggles = [...document.querySelectorAll("[data-video-toggle]")]
const inView = new Set()
const pausedByViewer = new Set()

function syncVideo(video) {
  const play = !reducedMotion.matches && inView.has(video) && !pausedByViewer.has(video) && !video.closest("[hidden]")
  if (play) {
    video.preload = "auto"
    video.play().catch(() => undefined)
  } else if (!video.paused) {
    video.pause()
  }
}

function applyMotionPreference() {
  for (const video of loops) {
    video.controls = reducedMotion.matches
    syncVideo(video)
  }
  for (const toggle of toggles) toggle.hidden = reducedMotion.matches
}

const videoObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) inView.add(entry.target)
      else inView.delete(entry.target)
      syncVideo(entry.target)
    }
  },
  { threshold: 0.35 },
)
for (const video of loops) videoObserver.observe(video)

for (const toggle of toggles) {
  const video = toggle.closest("figure")?.querySelector("video")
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

const readout = document.querySelector("[data-stage-readout]")
const tour = document.querySelector("video[data-tour]")

function clock(seconds) {
  const whole = Math.floor(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`
}

if (readout && tour) {
  const playAt = Number(tour.dataset.playAt)
  tour.addEventListener("timeupdate", () => {
    if (tour.closest("[hidden]")) return
    const phase = tour.currentTime >= playAt ? "playback" : "library"
    readout.textContent = `${clock(tour.currentTime)} / ${clock(tour.duration || 17)} · ${phase}`
  })
}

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
    group.dataset.active = tab.dataset.tab
    for (const video of group.querySelectorAll("video[data-loop]")) syncVideo(video)
    const label = panelOf(tab).dataset.readout
    if (readout && group.hasAttribute("data-stage") && label) readout.textContent = label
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
    if (event.key === "ArrowLeft") show(current - 1)
    else if (event.key === "ArrowRight") show(current + 1)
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
  if (hint.includes("mac")) return "macos"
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
