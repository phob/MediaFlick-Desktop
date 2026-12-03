import { initBackdrop } from "./backdrop.js?v=7"
import { initToys } from "./toys.js?v=7"

const root = document.documentElement
const chrome = document.querySelector(".chrome")
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")
const STAGGERED = ".card, .features li, .callouts > div, .tile, .shots li, .platform"
const TILT_TARGETS = ".glow, .callouts > div, .frame-hero"
const MAGNET_TARGETS = ".btn-primary, .hero-actions .btn-ghost, .repo-url .btn"
const GLYPHS = "0123456789ABCDEF·▪"

let progressFrame = 0
let lastMood = ""

function trackProgress() {
  progressFrame = 0
  const range = root.scrollHeight - innerHeight
  chrome?.style.setProperty("--scroll-p", String(range > 0 ? Math.min(1, scrollY / range) : 0))
  const sections = [...document.querySelectorAll("main > section[id]")]
  if (!sections.length) return
  const line = innerHeight * 0.45
  const atBottom = innerHeight + scrollY >= root.scrollHeight - 2
  const active = atBottom ? sections.at(-1) : sections.findLast((section) => section.getBoundingClientRect().top <= line)
  const id = active?.id ?? sections[0].id
  if (id && id !== lastMood) {
    lastMood = id
    window.dispatchEvent(new CustomEvent("mf:section-change", { detail: { id } }))
  }
}

addEventListener("scroll", () => {
  progressFrame ||= requestAnimationFrame(trackProgress)
}, { passive: true })
addEventListener("resize", trackProgress)
trackProgress()

for (const element of document.querySelectorAll(STAGGERED)) {
  element.classList.add("reveal")
  element.style.setProperty("--stagger", String(Math.min([...element.parentElement.children].indexOf(element), 6)))
}

function initReveals() {
  const syncMotionClass = () => {
    root.classList.toggle("motion", !reducedMotion.matches)
    if (reducedMotion.matches) {
      for (const element of document.querySelectorAll(".reveal")) element.classList.add("is-visible")
    }
  }
  syncMotionClass()
  reducedMotion.addEventListener("change", syncMotionClass)
  if (reducedMotion.matches) return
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

function initDecode() {
  if (reducedMotion.matches) return
  const kickers = [...document.querySelectorAll(".kicker")]
  if (!kickers.length) return

  function decodeNode(node) {
    const original = node.textContent
    if (!original || !original.trim()) return
    const chars = [...original]
    const duration = 320
    const start = performance.now()
    const step = (now) => {
      if (reducedMotion.matches) {
        node.textContent = original
        return
      }
      const p = Math.min(1, (now - start) / duration)
      const locked = Math.floor(p * chars.length)
      let out = ""
      for (let i = 0; i < chars.length; i++) {
        const ch = chars[i]
        if (i < locked || ch === " " || ch === "·" || ch === "\n") out += ch
        else out += GLYPHS[(i * 7 + Math.floor(now / 28)) % GLYPHS.length]
      }
      node.textContent = out
      if (p < 1) requestAnimationFrame(step)
      else node.textContent = original
    }
    requestAnimationFrame(step)
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        observer.unobserve(entry.target)
        entry.target.setAttribute("data-decoded", "")
        for (const child of entry.target.childNodes) {
          if (child.nodeType === Node.TEXT_NODE && child.textContent.trim()) {
            decodeNode(child)
          } else if (child instanceof Element && child.matches("span:first-child")) {
            decodeNode(child)
          }
        }
      }
    },
    { threshold: 0.25 },
  )
  for (const kicker of kickers) observer.observe(kicker)
}

function initSprings() {
  const active = new Map()
  let rafId = 0
  let lastTime = 0

  function ensureState(el, maxTilt) {
    let state = active.get(el)
    if (!state) {
      state = { rx: 0, ry: 0, vrx: 0, vry: 0, trx: 0, try: 0, lift: 0, vlift: 0, tlift: 0, maxTilt }
      active.set(el, state)
    }
    return state
  }

  function tick(now) {
    rafId = 0
    if (reducedMotion.matches) {
      for (const el of active.keys()) {
        el.style.removeProperty("--tilt-x")
        el.style.removeProperty("--tilt-y")
        el.style.removeProperty("--lift")
        el.removeAttribute("data-tilting")
      }
      active.clear()
      return
    }
    const dt = lastTime ? Math.min(0.032, (now - lastTime) / 1000) : 0.016
    lastTime = now
    const stiffness = 190
    const damping = 18

    for (const [el, s] of active.entries()) {
      const arx = (s.trx - s.rx) * stiffness - s.vrx * damping
      const ary = (s.try - s.ry) * stiffness - s.vry * damping
      const alift = (s.tlift - s.lift) * stiffness - s.vlift * damping
      s.vrx += arx * dt
      s.vry += ary * dt
      s.vlift += alift * dt
      s.rx += s.vrx * dt
      s.ry += s.vry * dt
      s.lift += s.vlift * dt

      el.style.setProperty("--tilt-x", `${s.rx.toFixed(3)}deg`)
      el.style.setProperty("--tilt-y", `${s.ry.toFixed(3)}deg`)
      el.style.setProperty("--lift", `${s.lift.toFixed(2)}px`)

      const settled =
        Math.abs(s.trx - s.rx) < 0.02 &&
        Math.abs(s.try - s.ry) < 0.02 &&
        Math.abs(s.tlift - s.lift) < 0.05 &&
        Math.abs(s.vrx) < 0.05 &&
        Math.abs(s.vry) < 0.05 &&
        Math.abs(s.vlift) < 0.05

      if (settled && s.trx === 0 && s.try === 0 && s.tlift === 0) {
        el.style.setProperty("--tilt-x", "0deg")
        el.style.setProperty("--tilt-y", "0deg")
        el.style.setProperty("--lift", "0px")
        el.removeAttribute("data-tilting")
        active.delete(el)
      }
    }

    if (active.size > 0) rafId = requestAnimationFrame(tick)
  }

  function kick() {
    if (!rafId && !reducedMotion.matches) {
      lastTime = 0
      rafId = requestAnimationFrame(tick)
    }
  }

  const stage = document.querySelector("[data-stage]")

  function clearTilt(el) {
    active.delete(el)
    el.style.removeProperty("--tilt-x")
    el.style.removeProperty("--tilt-y")
    el.style.removeProperty("--lift")
    el.removeAttribute("data-tilting")
  }

  for (const el of document.querySelectorAll(TILT_TARGETS)) {
    const isHero = el.classList.contains("frame-hero")
    const maxTilt = isHero ? 1.4 : 4.2
    const maxLift = isHero ? -2 : -5

    if (isHero && stage) {
      new MutationObserver(() => {
        if (stage.dataset.stageView === "tour") clearTilt(el)
      }).observe(stage, { attributes: true, attributeFilter: ["data-stage-view"] })
    }

    el.addEventListener("pointermove", (event) => {
      if (reducedMotion.matches || event.pointerType !== "mouse") return
      if (isHero && stage?.dataset.stageView === "tour") return
      const rect = el.getBoundingClientRect()
      const nx = (event.clientX - rect.left) / Math.max(1, rect.width)
      const ny = (event.clientY - rect.top) / Math.max(1, rect.height)
      el.style.setProperty("--mx", `${(event.clientX - rect.left).toFixed(1)}px`)
      el.style.setProperty("--my", `${(event.clientY - rect.top).toFixed(1)}px`)
      el.style.setProperty("--glare-x", `${(nx * 100).toFixed(1)}%`)
      el.style.setProperty("--glare-y", `${(ny * 100).toFixed(1)}%`)
      el.setAttribute("data-tilting", "")
      const state = ensureState(el, maxTilt)
      state.trx = (0.5 - ny) * maxTilt * 2
      state.try = (nx - 0.5) * maxTilt * 2
      state.tlift = maxLift
      kick()
    }, { passive: true })

    el.addEventListener("pointerleave", () => {
      const state = active.get(el)
      if (!state) return
      state.trx = 0
      state.try = 0
      state.tlift = 0
      kick()
    })
  }
}

function initMagnets() {
  for (const el of document.querySelectorAll(MAGNET_TARGETS)) {
    el.addEventListener("pointermove", (event) => {
      if (reducedMotion.matches || event.pointerType !== "mouse") return
      const rect = el.getBoundingClientRect()
      const dx = (event.clientX - (rect.left + rect.width * 0.5)) / Math.max(1, rect.width * 0.5)
      const dy = (event.clientY - (rect.top + rect.height * 0.5)) / Math.max(1, rect.height * 0.5)
      el.style.setProperty("--mag-x", `${(dx * 5.5).toFixed(2)}px`)
      el.style.setProperty("--mag-y", `${(dy * 3.5).toFixed(2)}px`)
    }, { passive: true })

    el.addEventListener("pointerleave", () => {
      el.style.setProperty("--mag-x", "0px")
      el.style.setProperty("--mag-y", "0px")
    })
  }
}

function initSegmentedInks() {
  const groups = [...document.querySelectorAll(".segmented")]
  if (!groups.length) return

  function sync(group) {
    const selected = group.querySelector('[role="tab"][aria-selected="true"]')
    if (!selected) return
    group.style.setProperty("--seg-x", `${selected.offsetLeft}px`)
    group.style.setProperty("--seg-w", `${selected.offsetWidth}px`)
    group.setAttribute("data-seg-ready", "")
  }

  for (const group of groups) {
    if (!group.querySelector(".seg-ink")) {
      const ink = document.createElement("i")
      ink.className = "seg-ink"
      ink.setAttribute("aria-hidden", "true")
      group.prepend(ink)
    }
    sync(group)
    new MutationObserver(() => sync(group)).observe(group, {
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-selected"],
    })
  }
  addEventListener("resize", () => {
    for (const group of groups) sync(group)
  })
  document.fonts?.ready.then(() => {
    for (const group of groups) sync(group)
  })
}

function initPlayfulChipsAndDots() {
  for (const list of document.querySelectorAll(".chips")) {
    const items = [...list.querySelectorAll("li")]
    const clear = () => {
      for (const item of items) item.removeAttribute("data-wave")
    }
    for (const [index, item] of items.entries()) {
      item.style.setProperty("--chip-i", String(index))
      item.addEventListener("pointerenter", (event) => {
        if (reducedMotion.matches || event.pointerType !== "mouse") return
        for (const [otherIdx, other] of items.entries()) {
          const dist = Math.abs(otherIdx - index)
          if (dist <= 2) other.dataset.wave = String(dist)
          else other.removeAttribute("data-wave")
        }
      })
      item.addEventListener("click", () => {
        if (reducedMotion.matches) return
        item.removeAttribute("data-pop")
        void item.offsetWidth
        item.setAttribute("data-pop", "")
        const rect = item.getBoundingClientRect()
        window.dispatchEvent(new CustomEvent("mf:pulse", {
          detail: { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5, strength: 0.65 },
        }))
      })
    }
    list.addEventListener("pointerleave", clear)
  }

  for (const button of document.querySelectorAll("[data-accent-choice]")) {
    button.addEventListener("click", () => {
      if (reducedMotion.matches) return
      button.removeAttribute("data-dot-pop")
      void button.offsetWidth
      button.setAttribute("data-dot-pop", "")
    })
  }
}

function initAccentWave() {
  let overlay = document.querySelector(".accent-wave")
  if (!overlay) {
    overlay = document.createElement("div")
    overlay.className = "accent-wave"
    overlay.setAttribute("aria-hidden", "true")
    document.body.prepend(overlay)
  }
  let waveTimer = 0
  let count = 0
  overlay.dataset.waveCount = "0"

  addEventListener("mf:accent-change", (event) => {
    const { x, y } = event.detail ?? {}
    count += 1
    overlay.dataset.waveCount = String(count)
    if (reducedMotion.matches) return
    overlay.style.setProperty("--wave-x", `${Math.round(x ?? innerWidth * 0.5)}px`)
    overlay.style.setProperty("--wave-y", `${Math.round(y ?? 30)}px`)
    overlay.removeAttribute("data-sweeping")
    void overlay.offsetWidth
    overlay.setAttribute("data-sweeping", "")
    clearTimeout(waveTimer)
    waveTimer = setTimeout(() => overlay.removeAttribute("data-sweeping"), 920)
  })
}

initBackdrop()
initAccentWave()
initReveals()
initToys()
initDecode()
initSprings()
initMagnets()
initSegmentedInks()
initPlayfulChipsAndDots()
