const TOTAL_SECONDS = 560

const SEGMENTS = [
  { id: "recap", start: 0.02, end: 0.09, target: 0.095, label: "Skip recap", toast: "Skipped → 0:53" },
  { id: "intro", start: 0.14, end: 0.232, target: 0.2322, label: "Skip intro", toast: "Skipped → 2:10" },
  { id: "credits", start: 0.87, end: 1, target: 0.01, label: "Next episode", toast: "Next episode → 0:00" },
]

const SPOT_COORDS = {
  arriving: { x: 22, y: 34.4, w: 23.44, h: 5.2 },
  upgrade: { x: 45.44, y: 34.4, w: 19.19, h: 5.2 },
  ghost: { x: 16.13, y: 61.6, w: 19.75, h: 25.1 },
  queue: { x: 0.25, y: 86, w: 15.38, h: 4 },
}

const SERVICES = {
  seerr: { color: "var(--violet)", rgb: [182, 156, 255], fact: 0 },
  sonarr: { color: "var(--cobalt)", rgb: [93, 168, 255], fact: 0 },
  radarr: { color: "var(--amber)", rgb: [255, 189, 74], fact: 0 },
  mdblist: { color: "var(--signal)", rgb: [43, 255, 136], fact: 1 },
  tmdb: { color: "var(--cobalt)", rgb: [93, 168, 255], fact: 2 },
}

function formatTime(progress) {
  const sec = Math.max(0, Math.min(TOTAL_SECONDS, Math.round(progress * TOTAL_SECONDS)))
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return `${min}:${String(rem).padStart(2, "0")}`
}

function segmentAt(progress) {
  return SEGMENTS.find((seg) => progress >= seg.start && progress <= seg.end) ?? null
}

function emitPulse(element, strength = 0.9, rgb = null) {
  if (!element) return
  const rect = element.getBoundingClientRect()
  window.dispatchEvent(new CustomEvent("mf:pulse", {
    detail: { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5, strength, rgb },
  }))
}

function initSeekbarToy(reducedMotion) {
  const bar = document.querySelector("[data-seekbar]")
  if (!bar) return

  const track = bar.querySelector(".seek-track")
  const pill = bar.querySelector("[data-seek-skip]")
  const pillLabel = pill?.querySelector("span")
  const toast = bar.querySelector("[data-seek-toast]")
  const timeEl = bar.querySelector("[data-seek-time]")
  const tip = bar.querySelector(".seek-tip")
  const warp = bar.querySelector(".seek-warp")
  const marks = [...bar.querySelectorAll("[data-seek-segment]")]
  const modesRoot = bar.closest(".segments")
  const modeCards = [...(modesRoot?.querySelectorAll("[data-skip-mode]") ?? [])]

  let progress = reducedMotion.matches ? 0.34 : 0.115
  let mode = "ask"
  let inView = false
  let dragging = false
  let paused = false
  let rafId = 0
  let lastTime = 0
  let toastTimer = 0
  let warpTimer = 0
  let skipCount = 0
  let autoSkippedId = ""

  bar.setAttribute("data-seek-live", "")
  bar.dataset.seekMode = mode
  bar.dataset.skipCount = "0"

  function syncModeCards() {
    bar.dataset.seekMode = mode
    modesRoot?.setAttribute("data-active-mode", mode)
    for (const card of modeCards) {
      const active = card.dataset.skipMode === mode
      card.toggleAttribute("data-mode-active", active)
      card.setAttribute("aria-pressed", String(active))
    }
  }

  function showToast(text) {
    if (!toast) return
    toast.textContent = text
    toast.setAttribute("data-show", "")
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => toast.removeAttribute("data-show"), 1850)
  }

  function flashWarp(fromP, toP) {
    if (!warp || reducedMotion.matches) return
    const left = Math.min(fromP, toP)
    const width = Math.max(0.02, Math.abs(toP - fromP))
    warp.style.setProperty("--warp-l", `${(left * 100).toFixed(2)}%`)
    warp.style.setProperty("--warp-w", `${(width * 100).toFixed(2)}%`)
    warp.removeAttribute("data-firing")
    void warp.offsetWidth
    warp.setAttribute("data-firing", "")
    clearTimeout(warpTimer)
    warpTimer = setTimeout(() => warp.removeAttribute("data-firing"), 540)
  }

  function syncVisual() {
    const seg = segmentAt(progress)
    bar.style.setProperty("--seek-p", progress.toFixed(4))
    bar.dataset.seekProgress = progress.toFixed(4)
    bar.dataset.seekSegment = seg ? seg.id : ""

    if (timeEl) timeEl.textContent = `${formatTime(progress)} / 9:20`

    for (const mark of marks) {
      mark.toggleAttribute("data-lit", Boolean(seg && mark.dataset.seekSegment === seg.id))
    }

    if (pill) {
      const visible = mode !== "hide" && (Boolean(seg) || mode === "never")
      const shownSeg = seg ?? SEGMENTS[1]
      pill.toggleAttribute("data-visible", visible)
      pill.tabIndex = visible ? 0 : -1
      pill.setAttribute("aria-hidden", String(!visible))
      if (pillLabel) pillLabel.textContent = shownSeg.label
      const segProgress = seg ? Math.max(0, Math.min(1, (progress - seg.start) / (seg.end - seg.start))) : 0
      const countdown = mode === "never" ? 0 : 1 - segProgress
      pill.style.setProperty("--count", countdown.toFixed(4))
      const anchor = seg ? (seg.id === "credits" ? 76 : Math.min(72, seg.start * 100)) : 14
      pill.style.setProperty("--pill-x", `${anchor}%`)
    }
  }

  function executeSkip(auto = false) {
    const seg = segmentAt(progress) ?? SEGMENTS[1]
    const fromP = progress
    progress = seg.target
    skipCount += 1
    bar.dataset.skipCount = String(skipCount)
    flashWarp(fromP, progress)
    showToast(auto ? `Auto-${seg.toast.toLowerCase()}` : seg.toast)
    bar.setAttribute("data-skipped", "")
    setTimeout(() => bar.removeAttribute("data-skipped"), 420)
    syncVisual()
    emitPulse(pill ?? bar, 1.05)
  }

  function progressFromEvent(event) {
    const rect = track.getBoundingClientRect()
    return Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)))
  }

  function tick(now) {
    rafId = 0
    if (reducedMotion.matches || document.hidden || !inView) return
    const dt = lastTime ? Math.min(0.05, (now - lastTime) / 1000) : 0.016
    lastTime = now
    if (!dragging && !paused) {
      progress += dt / 12
      if (progress >= 1) {
        progress -= 1
        autoSkippedId = ""
      }
      const seg = segmentAt(progress)
      if (!seg) autoSkippedId = ""
      if (mode === "always" && seg && seg.id !== autoSkippedId) {
        const into = (progress - seg.start) / (seg.end - seg.start)
        if (into >= 0.42) {
          autoSkippedId = seg.id
          executeSkip(true)
        }
      }
      syncVisual()
    }
    rafId = requestAnimationFrame(tick)
  }

  function updateLoop() {
    if (reducedMotion.matches || document.hidden || !inView) {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      if (reducedMotion.matches) {
        progress = 0.34
        syncVisual()
      }
      return
    }
    if (!rafId) {
      lastTime = 0
      rafId = requestAnimationFrame(tick)
    }
  }

  if (track) {
    track.addEventListener("pointermove", (event) => {
      const p = progressFromEvent(event)
      if (tip) {
        const seg = segmentAt(p)
        tip.textContent = seg ? `${formatTime(p)} · ${seg.id}` : formatTime(p)
        tip.style.setProperty("--tip-x", `${(p * 100).toFixed(2)}%`)
        bar.setAttribute("data-hovering", "")
      }
      if (dragging) {
        progress = p
        autoSkippedId = ""
        syncVisual()
      }
    })
    track.addEventListener("pointerleave", () => {
      bar.removeAttribute("data-hovering")
    })
    track.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 && event.pointerType === "mouse") return
      dragging = true
      track.setPointerCapture?.(event.pointerId)
      progress = progressFromEvent(event)
      autoSkippedId = ""
      bar.setAttribute("data-dragging", "")
      syncVisual()
    })
    const finishDrag = (event) => {
      if (!dragging) return
      dragging = false
      bar.removeAttribute("data-dragging")
      if (track.hasPointerCapture?.(event.pointerId)) track.releasePointerCapture(event.pointerId)
    }
    track.addEventListener("pointerup", finishDrag)
    track.addEventListener("pointercancel", finishDrag)
  }

  for (const mark of marks) {
    mark.addEventListener("click", (event) => {
      event.stopPropagation()
      const seg = SEGMENTS.find((item) => item.id === mark.dataset.seekSegment)
      if (!seg) return
      progress = seg.start + (seg.end - seg.start) * 0.16
      autoSkippedId = ""
      if (mode === "hide") {
        mode = "ask"
        syncModeCards()
      }
      syncVisual()
      emitPulse(mark, 0.7)
    })
  }

  if (pill) {
    pill.addEventListener("pointerenter", () => { paused = true })
    pill.addEventListener("pointerleave", () => { paused = false })
    pill.addEventListener("click", (event) => {
      event.stopPropagation()
      paused = false
      executeSkip(false)
    })
  }

  for (const card of modeCards) {
    card.tabIndex = 0
    card.setAttribute("role", "button")
    const activate = () => {
      mode = card.dataset.skipMode
      autoSkippedId = ""
      syncModeCards()
      if (mode !== "hide" && !segmentAt(progress)) progress = SEGMENTS[1].start + 0.012
      syncVisual()
      emitPulse(card, 0.75)
    }
    card.addEventListener("click", activate)
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault()
        activate()
      }
    })
  }

  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting
    updateLoop()
  }, { threshold: 0.15 }).observe(bar)

  document.addEventListener("visibilitychange", updateLoop)
  reducedMotion.addEventListener("change", updateLoop)

  syncModeCards()
  syncVisual()
}

function initLivingReticleToy(reducedMotion) {
  const living = document.querySelector("[data-living]")
  if (!living) return
  const reticle = living.querySelector(".spot-reticle")
  const loupe = living.querySelector(".loupe")
  if (!reticle) return

  const initial = SPOT_COORDS[living.dataset.spot] ?? SPOT_COORDS.arriving
  const current = { ...initial }
  const vel = { x: 0, y: 0, w: 0, h: 0 }
  let target = { ...initial }
  let rafId = 0
  let lastTime = 0
  let lockTimer = 0
  let moves = 0

  function applyRect() {
    reticle.style.setProperty("--rx", `${current.x.toFixed(3)}%`)
    reticle.style.setProperty("--ry", `${current.y.toFixed(3)}%`)
    reticle.style.setProperty("--rw", `${current.w.toFixed(3)}%`)
    reticle.style.setProperty("--rh", `${current.h.toFixed(3)}%`)
  }

  function pulseLoupe() {
    if (!loupe || reducedMotion.matches) return
    loupe.removeAttribute("data-loupe-lock")
    void loupe.offsetWidth
    loupe.setAttribute("data-loupe-lock", "")
  }

  function stepSpring(now) {
    rafId = 0
    if (reducedMotion.matches) {
      Object.assign(current, target)
      vel.x = vel.y = vel.w = vel.h = 0
      reticle.removeAttribute("data-seeking")
      applyRect()
      return
    }
    const dt = lastTime ? Math.min(0.032, (now - lastTime) / 1000) : 0.016
    lastTime = now
    const stiffness = 225
    const damping = 19.5
    let energy = 0
    for (const key of ["x", "y", "w", "h"]) {
      const disp = target[key] - current[key]
      const acc = disp * stiffness - vel[key] * damping
      vel[key] += acc * dt
      current[key] += vel[key] * dt
      energy += Math.abs(disp) + Math.abs(vel[key]) * 0.08
    }
    applyRect()
    if (energy < 0.08) {
      Object.assign(current, target)
      vel.x = vel.y = vel.w = vel.h = 0
      applyRect()
      reticle.removeAttribute("data-seeking")
      reticle.setAttribute("data-locked", "")
      clearTimeout(lockTimer)
      lockTimer = setTimeout(() => reticle.removeAttribute("data-locked"), 620)
      return
    }
    rafId = requestAnimationFrame(stepSpring)
  }

  function moveTo(spotName) {
    const next = SPOT_COORDS[spotName]
    if (!next) return
    target = { ...next }
    moves += 1
    reticle.dataset.reticleSpot = spotName
    reticle.dataset.reticleMoves = String(moves)
    pulseLoupe()
    if (reducedMotion.matches) {
      Object.assign(current, target)
      applyRect()
      return
    }
    reticle.removeAttribute("data-locked")
    reticle.setAttribute("data-seeking", "")
    if (!rafId) {
      lastTime = 0
      rafId = requestAnimationFrame(stepSpring)
    }
  }

  reticle.dataset.reticleSpot = living.dataset.spot ?? "arriving"
  reticle.dataset.reticleMoves = "0"
  applyRect()

  new MutationObserver(() => {
    moveTo(living.dataset.spot)
  }).observe(living, { attributes: true, attributeFilter: ["data-spot"] })
}

function initCompanionToy(reducedMotion) {
  const schematic = document.querySelector(".schematic")
  if (!schematic) return

  const chips = [...schematic.querySelectorAll("[data-service]")]
  const nodes = [...schematic.querySelectorAll(".node")]
  const clientNode = nodes[0]
  const vaultNode = schematic.querySelector(".node-server")
  const wires = [...schematic.querySelectorAll(".wire-line")]
  const vaultFacts = [...(vaultNode?.querySelectorAll(".node-facts li") ?? [])]
  if (!chips.length || wires.length < 2) return

  let burstCount = 0
  let timers = []
  let activeKey = ""
  let cycleIndex = 0
  schematic.dataset.burstCount = "0"

  function clearStage() {
    for (const id of timers) clearTimeout(id)
    timers = []
  }

  function launchWire(wire, direction) {
    const burst = wire.querySelector(".wire-burst")
    if (!burst || reducedMotion.matches) return
    burst.removeAttribute("data-dir")
    void burst.offsetWidth
    burst.setAttribute("data-dir", direction)
  }

  function triggerService(key, sourceEl) {
    const spec = SERVICES[key]
    if (!spec) return
    clearStage()
    activeKey = key
    burstCount += 1
    schematic.dataset.activeService = key
    schematic.dataset.burstCount = String(burstCount)
    schematic.style.setProperty("--packet-color", spec.color)

    for (const chip of chips) {
      chip.toggleAttribute("data-active", chip.dataset.service === key)
    }
    for (const [index, fact] of vaultFacts.entries()) {
      fact.toggleAttribute("data-lit", index === spec.fact)
    }

    if (reducedMotion.matches) return

    clientNode?.setAttribute("data-ping", "tx")
    launchWire(wires[0], "fwd")

    timers.push(setTimeout(() => {
      clientNode?.removeAttribute("data-ping")
      vaultNode?.removeAttribute("data-shimmer")
      void vaultNode?.offsetWidth
      vaultNode?.setAttribute("data-shimmer", "")
      launchWire(wires[1], "fwd")
    }, 230))

    timers.push(setTimeout(() => {
      const chip = chips.find((item) => item.dataset.service === key)
      chip?.removeAttribute("data-hit")
      void chip?.offsetWidth
      chip?.setAttribute("data-hit", "")
      emitPulse(sourceEl ?? chip, 0.85, spec.rgb)
    }, 470))

    timers.push(setTimeout(() => {
      launchWire(wires[1], "rev")
    }, 640))

    timers.push(setTimeout(() => {
      vaultNode?.removeAttribute("data-shimmer")
      void vaultNode?.offsetWidth
      vaultNode?.setAttribute("data-shimmer", "")
      launchWire(wires[0], "rev")
    }, 860))

    timers.push(setTimeout(() => {
      clientNode?.setAttribute("data-ping", "rx")
    }, 1080))

    timers.push(setTimeout(() => {
      clientNode?.removeAttribute("data-ping")
      vaultNode?.removeAttribute("data-shimmer")
    }, 1480))
  }

  for (const chip of chips) {
    const key = chip.dataset.service
    chip.addEventListener("pointerenter", (event) => {
      if (event.pointerType === "mouse") triggerService(key, chip)
    })
    chip.addEventListener("focus", () => triggerService(key, chip))
    chip.addEventListener("click", () => triggerService(key, chip))
  }

  vaultNode?.addEventListener("click", () => {
    const keys = Object.keys(SERVICES)
    const next = keys[cycleIndex % keys.length]
    cycleIndex += 1
    triggerService(next, vaultNode)
  })

  schematic.addEventListener("pointerleave", () => {
    if (!activeKey) return
    for (const fact of vaultFacts) fact.removeAttribute("data-lit")
  })
}

export function initToys() {
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")
  initSeekbarToy(reducedMotion)
  initLivingReticleToy(reducedMotion)
  initCompanionToy(reducedMotion)
}
