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

function applyAccent(value) {
  if (!ACCENTS.has(value)) return
  if (value === "signal") delete document.documentElement.dataset.accent
  else document.documentElement.dataset.accent = value
  for (const button of document.querySelectorAll("[data-accent-choice]")) {
    button.setAttribute("aria-pressed", String(button.dataset.accentChoice === value))
  }
}

applyAccent(storedAccent())

document.addEventListener("DOMContentLoaded", () => {
  applyAccent(storedAccent() ?? "signal")
  for (const group of document.querySelectorAll("[data-swatches]")) group.hidden = false
  for (const button of document.querySelectorAll("[data-accent-choice]")) {
    button.addEventListener("click", () => {
      applyAccent(button.dataset.accentChoice)
      storeAccent(button.dataset.accentChoice)
    })
  }
})
