const UI = '"Inter Variable", "Segoe UI", system-ui, sans-serif'
const APP = '"Noto Sans", "Inter Variable", "Segoe UI", system-ui, sans-serif'

function surface(width, height) {
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  return [canvas, canvas.getContext("2d")]
}

function box(ctx, x, y, w, h, r, fill) {
  ctx.fillStyle = fill
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
  ctx.fill()
}

function text(ctx, value, x, y, size, color, weight = 400, family = UI) {
  ctx.fillStyle = color
  ctx.font = `${weight} ${size}px ${family}`
  ctx.fillText(value, x, y)
}

function chrome(ctx, width, title, dot) {
  ctx.fillStyle = "#2a2d33"
  ctx.fillRect(0, 0, width, 64)
  box(ctx, 20, 12, 330, 64, 12, "#17191d")
  ctx.fillStyle = "#17191d"
  ctx.fillRect(0, 60, width, 12)
  box(ctx, 40, 27, 20, 20, 6, dot)
  text(ctx, title, 74, 45, 22, "#d5d9df", 500)
  text(ctx, "×", 316, 46, 26, "#8a9099")
  text(ctx, "+", 372, 46, 30, "#8a9099")
}

export const JELLYFIN_SIZE = [1600, 972]

export function drawJellyfin(image) {
  const [canvas, ctx] = surface(...JELLYFIN_SIZE)
  chrome(ctx, 1600, "Jellyfin", "#00a4dc")
  ctx.drawImage(image, 0, 72, 1600, 900)
  return canvas
}

export function drawSearch(canvas, image, poster, typed, result) {
  const ctx = canvas.getContext("2d")
  chrome(ctx, 1600, "Jellyfin", "#00a4dc")
  ctx.drawImage(image, 0, 72, 1600, 900)
  if (typed < 1) {
    const from = 295
    const to = 368
    const x = from + (to - from) * typed
    ctx.fillStyle = "#292929"
    ctx.fillRect(x, 72 + 92, to - x + 6, 36)
    ctx.fillStyle = "#e6e6e6"
    ctx.fillRect(x + 1, 72 + 97, 2, 26)
  }
  if (result !== "empty") {
    ctx.fillStyle = "#101010"
    ctx.fillRect(400, 72 + 200, 800, 84)
  }
  if (result === "found") {
    text(ctx, "Movies", 53, 306, 32, "#dddddd", 400, APP)
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(53, 336, 330, 495, 6)
    ctx.clip()
    ctx.drawImage(poster, 53, 336, 330, 495)
    ctx.restore()
    ctx.textAlign = "center"
    text(ctx, "Charge", 218, 872, 26, "#dddddd", 400, APP)
    text(ctx, "2022", 218, 908, 22, "#a0a0a0", 400, APP)
    ctx.textAlign = "left"
  }
}

function bar(ctx, x, y, w, h, value, color) {
  box(ctx, x, y, w, h, h / 2, "rgba(255,255,255,0.13)")
  if (value > 0) box(ctx, x, y, Math.max(h, w * value), h, h / 2, color)
}

function button(ctx, [x, y, w, h], label, fill, size = 30) {
  box(ctx, x, y, w, h, 10, fill)
  ctx.textAlign = "center"
  text(ctx, label, x + w / 2, y + h / 2 + size * 0.36, size, "#ffffff", 600, APP)
  ctx.textAlign = "left"
}

function requests(poster, compact) {
  const target = compact ? [50, 640, 520, 90] : [400, 420, 300, 84]
  return {
    target,
    draw(ctx, width, height, requested) {
      ctx.fillStyle = "#111827"
      ctx.fillRect(0, 0, width, height)
      chrome(ctx, width, "Seerr", "#6366f1")
      const x = compact ? 330 : 400
      if (compact) ctx.drawImage(poster, 50, 130, 250, 375)
      else ctx.drawImage(poster, 60, 125, 300, 450)
      text(ctx, "Charge", x, 205, 62, "#ffffff", 700, APP)
      text(ctx, "2022 · Movie", x, 255, 28, "#9ca3af", 400, APP)
      for (const [i, w] of (compact ? [230, 200, 240] : [500, 540, 420]).entries()) box(ctx, x, 300 + i * 34, w, 14, 7, "#273043")
      button(ctx, target, requested ? "Requested ✓" : "Request", requested ? "#15803d" : "#4f46e5", 32)
    },
  }
}

function queue(poster, compact) {
  return {
    target: compact ? [50, 250, 520, 60] : [270, 260, 660, 60],
    draw(ctx, width, height, progress) {
      const x = compact ? 40 : 250
      const w = width - x - 40
      ctx.fillStyle = "#202020"
      ctx.fillRect(0, 0, width, height)
      chrome(ctx, width, "Radarr", "#ffc230")
      if (!compact) {
        ctx.fillStyle = "#2a2a2a"
        ctx.fillRect(0, 72, 210, height)
        for (const [i, name] of ["Movies", "Calendar", "Activity", "Wanted", "System"].entries()) {
          if (i === 2) {
            ctx.fillStyle = "#1c1c1c"
            ctx.fillRect(0, 100 + i * 62, 210, 56)
            ctx.fillStyle = "#ffc230"
            ctx.fillRect(0, 100 + i * 62, 5, 56)
          }
          text(ctx, name, 34, 137 + i * 62, 25, i === 2 ? "#ffc230" : "#cccccc", 400, APP)
        }
      }
      text(ctx, "Queue", x, 150, 40, "#ffffff", 600, APP)
      box(ctx, x, 185, w, 170, 6, "#3a3526")
      ctx.drawImage(poster, x + 20, 203, 89, 134)
      text(ctx, "Charge", x + 135, 248, 36, "#ffffff", 600, APP)
      ctx.textAlign = "right"
      text(ctx, progress >= 1 ? "Imported" : `${Math.round(progress * 100)}%`, x + w - 24, 248, 32, "#ffc230", 600, APP)
      ctx.textAlign = "left"
      bar(ctx, x + 135, 290, w - 160, 18, progress, "#ffc230")
      for (let i = 0; i < (compact ? 4 : 3); i++) {
        box(ctx, x, 375 + i * 86, w, 70, 6, "#292929")
        box(ctx, x + 24, 403 + i * 86, w * [0.32, 0.4, 0.27, 0.36][i], 14, 7, "#454545")
      }
    },
  }
}

export function createTabs(poster, compact) {
  const [width, height] = compact ? [620, 800] : [1000, 640]
  return [requests(poster, compact), queue(poster, compact)].map(({ target, draw }) => {
    const [canvas, ctx] = surface(width, height)
    let shown
    const [x, y, w, h] = target
    return {
      canvas,
      aspect: width / height,
      target: [(x + w / 2) / width, 1 - (y + h / 2) / height],
      update(state) {
        if (state === shown) return false
        shown = state
        draw(ctx, width, height, state)
        return true
      },
    }
  })
}
