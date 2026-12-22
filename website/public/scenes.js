const root = document.documentElement
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")
const PLAY = '<svg class="play" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg>'
const DEMO_EVERY_MS = 1700
const DEMO_RESET_MS = 5200
const clamp01 = (value) => Math.max(0, Math.min(1, value))
const easeOut = (value) => 1 - (1 - value) ** 3
const introPlaying = () => root.dataset.intro === "playing"

function whileInView(element, threshold, change) {
  new IntersectionObserver(([entry]) => change(entry.isIntersecting), { threshold }).observe(element)
}

function initScroll() {
  const scenes = [...document.querySelectorAll("[data-scene]")].map((element) => ({ element, near: false, p: null }))
  let frame = 0

  function step() {
    frame = 0
    let moving = false
    for (const scene of scenes) {
      if (!scene.near) continue
      const rect = scene.element.getBoundingClientRect()
      const target = clamp01((innerHeight - rect.top) / (innerHeight + rect.height))
      const enter = clamp01((innerHeight - rect.top) / (innerHeight * 0.72))
      const previous = scene.p ?? target
      scene.p = Math.abs(target - previous) < 0.0004 ? target : previous + (target - previous) * 0.16
      moving ||= scene.p !== target
      scene.element.style.setProperty("--p", scene.p.toFixed(4))
      scene.element.style.setProperty("--in", easeOut(enter).toFixed(4))
    }
    if (moving) kick()
  }

  function kick() {
    if (!reducedMotion.matches) frame ||= requestAnimationFrame(step)
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const scene = scenes.find((item) => item.element === entry.target)
      scene.near = entry.isIntersecting
      if (!scene.near) scene.p = null
    }
    kick()
  }, { rootMargin: "20% 0px" })
  for (const scene of scenes) observer.observe(scene.element)
  addEventListener("scroll", kick, { passive: true })
  addEventListener("resize", kick)
  reducedMotion.addEventListener("change", () => {
    for (const { element } of scenes) for (const name of ["--p", "--in"]) element.style.removeProperty(name)
    kick()
  })
}

function request(button) {
  if (button.dataset.state) return
  const ready = () => {
    button.dataset.state = "ready"
    button.dispatchEvent(new CustomEvent("mf:ready", { bubbles: true }))
    const rect = button.getBoundingClientRect()
    window.dispatchEvent(new CustomEvent("mf:pulse", { detail: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, strength: 0.9 } }))
  }
  if (reducedMotion.matches) return ready()
  button.dataset.state = "loading"
  button.addEventListener("animationend", ready, { once: true })
}

function initRequests() {
  for (const button of document.querySelectorAll("[data-request]")) {
    button.insertAdjacentHTML("beforeend", PLAY)
    button.addEventListener("click", () => request(button))
  }

  const fan = document.querySelector("[data-fan]")
  fan?.addEventListener("mf:ready", () => { fan.querySelector("[data-fan-owned]").textContent = "3" })

  const wall = document.querySelector("[data-wall]")
  if (!wall) return
  const posters = [...wall.querySelectorAll("[data-request]")]
  let touched = false
  let timer = 0
  let turn = 0

  function demo() {
    if (!touched && !document.hidden && !introPlaying()) {
      const free = posters.filter((poster) => {
        const rect = poster.getBoundingClientRect()
        return !poster.dataset.state && rect.left > innerWidth * 0.08 && rect.right < innerWidth * 0.92 && rect.top > innerHeight * 0.15 && rect.bottom < innerHeight
      })
      const poster = free[(turn * 5) % Math.max(1, free.length)]
      turn += 1
      if (poster) {
        request(poster)
        setTimeout(() => delete poster.dataset.state, DEMO_RESET_MS)
      }
    }
    timer = setTimeout(demo, DEMO_EVERY_MS)
  }

  whileInView(wall, 0.3, (inView) => {
    clearTimeout(timer)
    if (inView && !reducedMotion.matches) timer = setTimeout(demo, 500)
  })
  wall.addEventListener("click", () => { touched = true })
  wall.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -9, ArrowDown: 9 }[event.key]
    const next = step && posters[posters.indexOf(document.activeElement) + step]
    if (!next) return
    event.preventDefault()
    document.activeElement.tabIndex = -1
    next.tabIndex = 0
    next.focus({ preventScroll: true })
  })
}

function initScores() {
  const list = document.querySelector("[data-scores]")
  if (!list || reducedMotion.matches) return
  const scores = [...list.querySelectorAll("[data-count]")].map((element) => {
    const [, number, unit] = /^([\d.]+)(.*)$/.exec(element.dataset.count)
    return { element, value: Number(number), digits: number.split(".")[1]?.length ?? 0, unit }
  })
  let done = false
  whileInView(list, 0.35, (inView) => {
    if (!inView || done) return
    done = true
    const start = performance.now()
    const step = (now) => {
      let running = false
      for (const [index, { element, value, digits, unit }] of scores.entries()) {
        const progress = clamp01((now - start - index * 55) / 900)
        running ||= progress < 1
        element.textContent = (value * easeOut(progress)).toFixed(digits) + unit
      }
      if (running) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
}

function initDetails() {
  const open = () => {
    const target = location.hash.startsWith("#details-") ? document.getElementById(location.hash.slice(1)) : null
    if (!target) return
    target.open = true
    target.scrollIntoView()
  }
  addEventListener("hashchange", open)
  open()
}

initScroll()
initRequests()
initScores()
initDetails()
