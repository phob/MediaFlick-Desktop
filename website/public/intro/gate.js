(() => {
  const root = document.documentElement
  const requested = location.hash === "#intro"
  let seen = false
  try {
    seen = localStorage.getItem("mf-intro") === "seen"
  } catch {
    seen = false
  }
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return
  if (!requested && (seen || location.hash || navigator.connection?.saveData)) return
  root.dataset.intro = "playing"
  for (const href of ["/intro/stage.js?v=5", "/intro/overlay.js?v=5", "/intro/shaders.js?v=5", "/intro/windows.js?v=5", "/intro/vendor/three.min.js?v=5"]) {
    const link = document.createElement("link")
    link.rel = "modulepreload"
    link.href = href
    document.head.append(link)
  }
})()
