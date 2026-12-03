const ACCENTS = new Set(["signal", "cobalt", "amber", "violet"])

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

function applyAccent(value, origin) {
  if (!ACCENTS.has(value)) return
  const previous = document.documentElement.dataset.accent ?? "signal"
  if (value === "signal") delete document.documentElement.dataset.accent
  else document.documentElement.dataset.accent = value
  for (const button of document.querySelectorAll("[data-accent-choice]")) {
    button.setAttribute("aria-pressed", String(button.dataset.accentChoice === value))
  }
  if (origin) {
    window.dispatchEvent(new CustomEvent("mf:accent-change", {
      detail: { accent: value, previous, x: origin.x, y: origin.y },
    }))
  }
}

applyAccent(storedAccent())

document.addEventListener("DOMContentLoaded", () => {
  applyAccent(storedAccent() ?? "signal")
  for (const group of document.querySelectorAll("[data-swatches]")) group.hidden = false
  for (const button of document.querySelectorAll("[data-accent-choice]")) {
    button.addEventListener("click", (event) => {
      const rect = button.getBoundingClientRect()
      const x = event.clientX || rect.left + rect.width * 0.5
      const y = event.clientY || rect.top + rect.height * 0.5
      applyAccent(button.dataset.accentChoice, { x, y })
      storeAccent(button.dataset.accentChoice)
    })
  }
})
