const TOTAL_SECONDS = 560

const SEGMENTS = [
  { id: "recap", start: 0.02, end: 0.09, target: 0.095, label: "Skip recap", toast: "Skipped → 0:53" },
  { id: "intro", start: 0.14, end: 0.232, target: 0.2322, label: "Skip intro", toast: "Skipped → 2:10" },
  { id: "credits", start: 0.87, end: 1, target: 0.01, label: "Next episode", toast: "Next episode → 0:00" },
]

const SERVICES = {
  seerr: { color: "var(--violet)", rgb: [182, 156, 255] },
  sonarr: { color: "var(--cobalt)", rgb: [93, 168, 255] },
  radarr: { color: "var(--amber)", rgb: [255, 189, 74] },
  mdblist: { color: "var(--signal)", rgb: [43, 255, 136] },
  tmdb: { color: "var(--cobalt)", rgb: [93, 168, 255] },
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
  let progress = reducedMotion.matches ? 0.34 : 0.115
  let inView = false
  let dragging = false
  let paused = false
  let rafId = 0
  let lastTime = 0
  let toastTimer = 0
  let warpTimer = 0
  let skipCount = 0

  bar.setAttribute("data-seek-live", "")
  bar.dataset.skipCount = "0"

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
      const visible = Boolean(seg)
      const shownSeg = seg ?? SEGMENTS[1]
      pill.toggleAttribute("data-visible", visible)
      pill.tabIndex = visible ? 0 : -1
      pill.setAttribute("aria-hidden", String(!visible))
      if (pillLabel) pillLabel.textContent = shownSeg.label
      const segProgress = seg ? Math.max(0, Math.min(1, (progress - seg.start) / (seg.end - seg.start))) : 0
      const countdown = 1 - segProgress
      pill.style.setProperty("--count", countdown.toFixed(4))
      const anchor = seg ? (seg.id === "credits" ? 76 : Math.min(72, seg.start * 100)) : 14
      pill.style.setProperty("--pill-x", `${anchor}%`)
    }
  }

  function executeSkip() {
    const seg = segmentAt(progress) ?? SEGMENTS[1]
    const fromP = progress
    progress = seg.target
    skipCount += 1
    bar.dataset.skipCount = String(skipCount)
    flashWarp(fromP, progress)
    showToast(seg.toast)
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
      if (progress >= 1) progress -= 1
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
      executeSkip()
    })
  }

  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting
    updateLoop()
  }, { threshold: 0.15 }).observe(bar)

  document.addEventListener("visibilitychange", updateLoop)
  reducedMotion.addEventListener("change", updateLoop)

  syncVisual()
}

function initCompanionToy(reducedMotion) {
  const schematic = document.querySelector(".schematic")
  if (!schematic) return

  const chips = [...schematic.querySelectorAll("[data-service]")]
  const nodes = [...schematic.querySelectorAll(".node")]
  const clientNode = nodes[0]
  const vaultNode = schematic.querySelector(".node-server")
  const wires = [...schematic.querySelectorAll(".wire-line")]
  if (!chips.length || wires.length < 2) return

  let burstCount = 0
  let timers = []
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
    burstCount += 1
    schematic.dataset.activeService = key
    schematic.dataset.burstCount = String(burstCount)
    schematic.style.setProperty("--packet-color", spec.color)

    for (const chip of chips) {
      chip.toggleAttribute("data-active", chip.dataset.service === key)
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

}

export function initToys() {
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")
  initSeekbarToy(reducedMotion)
  initCompanionToy(reducedMotion)
}
