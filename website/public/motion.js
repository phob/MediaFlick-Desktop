const root = document.documentElement
const chrome = document.querySelector(".chrome")
const STAGGERED = ".card, .features li, .callouts > div, .tile, .shots li, .platform, .install-step"
let progressFrame = 0

function trackProgress() {
  progressFrame = 0
  const range = root.scrollHeight - innerHeight
  chrome?.style.setProperty("--scroll-p", String(range > 0 ? Math.min(1, scrollY / range) : 0))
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

if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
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

document.addEventListener("pointermove", (event) => {
  const target = event.target instanceof Element ? event.target.closest(".glow") : null
  if (!target) return
  const rect = target.getBoundingClientRect()
  target.style.setProperty("--mx", `${event.clientX - rect.left}px`)
  target.style.setProperty("--my", `${event.clientY - rect.top}px`)
}, { passive: true })
