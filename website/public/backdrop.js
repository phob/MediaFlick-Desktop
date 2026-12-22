const PALETTE = {
  signal: { rgb: [43, 255, 136], hi: [130, 255, 206] },
  cobalt: { rgb: [93, 168, 255], hi: [176, 218, 255] },
  amber: { rgb: [255, 189, 74], hi: [255, 228, 152] },
  violet: { rgb: [182, 156, 255], hi: [224, 204, 255] },
}

const MOODS = {
  top: { beamAngle: -0.28, beamSpread: 0.44, beamAlpha: 0.13, frameAlpha: 0.25, linkDist: 178, drift: 1, motif: "cinema" },
  living: { beamAngle: -0.14, beamSpread: 0.36, beamAlpha: 0.115, frameAlpha: 0.28, linkDist: 168, drift: 0.92, motif: "radar" },
  companion: { beamAngle: 0.22, beamSpread: 0.36, beamAlpha: 0.12, frameAlpha: 0.24, linkDist: 215, drift: 0.88, motif: "lattice" },
  playback: { beamAngle: -0.22, beamSpread: 0.48, beamAlpha: 0.135, frameAlpha: 0.22, linkDist: 164, drift: 1.12, motif: "wave" },
  browsing: { beamAngle: 0.12, beamSpread: 0.38, beamAlpha: 0.11, frameAlpha: 0.26, linkDist: 192, drift: 0.96, motif: "index" },
  screens: { beamAngle: 0.26, beamSpread: 0.45, beamAlpha: 0.12, frameAlpha: 0.3, linkDist: 188, drift: 0.92, motif: "cinema" },
  download: { beamAngle: 0, beamSpread: 0.56, beamAlpha: 0.145, frameAlpha: 0.28, linkDist: 198, drift: 1.08, motif: "beacon" },
  requests: { beamAngle: -0.18, beamSpread: 0.5, beamAlpha: 0.14, frameAlpha: 0.26, linkDist: 182, drift: 1.1, motif: "cinema" },
  releases: { beamAngle: 0.16, beamSpread: 0.4, beamAlpha: 0.115, frameAlpha: 0.26, linkDist: 190, drift: 1, motif: "wave" },
  ratings: { beamAngle: 0.2, beamSpread: 0.42, beamAlpha: 0.12, frameAlpha: 0.24, linkDist: 176, drift: 0.9, motif: "orbit" },
  guide: { beamAngle: 0.15, beamSpread: 0.42, beamAlpha: 0.125, frameAlpha: 0.26, linkDist: 205, drift: 0.9, motif: "lattice" },
}

const RATIOS = [2.39, 1.78, 1.85, 1.5, 2.39]

function rgba(rgb, alpha) {
  return `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},${alpha.toFixed(4)})`
}

function lerp(a, b, t) {
  return a + (b - a) * t
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v))
}

function seeded(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
}

function currentAccentName() {
  const name = document.documentElement.dataset.accent
  return name && PALETTE[name] ? name : "signal"
}

export function initBackdrop() {
  const host = document.querySelector(".backdrop")
  if (!host) return null
  let canvas = host.querySelector(".cinema-canvas")
  if (!canvas) {
    canvas = document.createElement("canvas")
    canvas.className = "cinema-canvas"
    canvas.setAttribute("aria-hidden", "true")
    host.prepend(canvas)
  }
  const ctx = canvas.getContext("2d")
  if (!ctx) return null

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")
  let width = 0
  let height = 0
  let dpr = 1
  let rafId = 0
  let lastTime = 0
  let elapsed = 0
  let framesDrawn = 0
  let waveCount = 0
  let pulseCount = 0
  let accentName = currentAccentName()
  let activeColor = [...PALETTE[accentName].rgb]
  let activeHi = [...PALETTE[accentName].hi]
  let moodKey = document.querySelector("main > section[id]")?.id ?? "guide"
  let targetMood = MOODS[moodKey] ?? MOODS.guide
  const mood = { ...targetMood }

  const pointer = { x: 0, y: 0, tx: 0, ty: 0, vx: 0, vy: 0, active: false, alpha: 0 }
  const scroll = { y: scrollY, vel: 0, smoothVel: 0 }
  const waves = []
  const pulses = []
  const sparks = []
  let filmFrames = []
  let motes = []

  function populate() {
    const mobile = width < 760
    const frameCount = mobile ? 9 : 18
    const moteCount = mobile ? 24 : 52
    const rand = seeded(4872026)

    filmFrames = Array.from({ length: frameCount }, (_, index) => {
      const z = 0.35 + (index / Math.max(1, frameCount - 1)) * 0.65
      const ratio = RATIOS[index % RATIOS.length]
      const h = (mobile ? 18 : 24) + z * (mobile ? 26 : 44)
      return {
        x: rand() * width,
        y: rand() * height,
        vx: (rand() - 0.5) * 14 * z,
        vy: (rand() - 0.5) * 11 * z,
        ox: 0,
        oy: 0,
        ovx: 0,
        ovy: 0,
        w: h * ratio,
        h,
        z,
        angle: (rand() - 0.5) * 0.24,
        spin: (rand() - 0.5) * 0.08,
        phase: rand() * Math.PI * 2,
        focus: 0,
        flare: 0,
        sprockets: z > 0.72 && !mobile,
      }
    })

    motes = Array.from({ length: moteCount }, () => {
      const z = 0.25 + rand() * 0.75
      return {
        x: rand() * width,
        y: rand() * height,
        vx: (rand() - 0.5) * 16 * z,
        vy: -(6 + rand() * 16) * z,
        r: (0.9 + rand() * 2.2) * (0.65 + z * 0.55),
        z,
        phase: rand() * Math.PI * 2,
        twinkle: 0.7 + rand() * 1.8,
        flare: 0,
      }
    })
  }

  function resize() {
    width = Math.max(1, innerWidth)
    height = Math.max(1, innerHeight)
    dpr = Math.min(devicePixelRatio || 1, 2)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (!pointer.active) {
      pointer.x = width * 0.52
      pointer.y = height * 0.34
      pointer.tx = pointer.x
      pointer.ty = pointer.y
    }
    populate()
    if (reducedMotion.matches) drawStatic()
  }

  function colorAt(x, y) {
    const latest = waves.at(-1)
    if (!latest) return { rgb: activeColor, hi: activeHi, band: 0 }
    const dist = Math.hypot(x - latest.x, y - latest.y)
    const band = clamp(1 - Math.abs(dist - latest.r) / 110, 0, 1)
    if (dist <= latest.r) return { rgb: latest.toRgb, hi: latest.toHi, band }
    return { rgb: latest.fromRgb, hi: latest.fromHi, band }
  }

  function emitSparks(x, y, rgb, count, speed) {
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35
      const mag = speed * (0.55 + Math.random() * 0.9)
      sparks.push({
        x,
        y,
        vx: Math.cos(angle) * mag,
        vy: Math.sin(angle) * mag,
        life: 1,
        decay: 1.15 + Math.random() * 0.85,
        r: 1.2 + Math.random() * 1.9,
        rgb,
      })
    }
    if (sparks.length > 90) sparks.splice(0, sparks.length - 90)
  }

  function triggerWave(accent, x, y, previous) {
    const to = PALETTE[accent] ?? PALETTE.signal
    const from = PALETTE[previous] ?? { rgb: [...activeColor], hi: [...activeHi] }
    accentName = accent
    waveCount += 1
    canvas.dataset.waveCount = String(waveCount)
    if (reducedMotion.matches) {
      activeColor = [...to.rgb]
      activeHi = [...to.hi]
      drawStatic()
      return
    }
    const maxR = Math.hypot(Math.max(x, width - x), Math.max(y, height - y)) + 160
    waves.push({
      x,
      y,
      r: 0,
      maxR,
      speed: Math.max(1250, maxR * 1.38),
      fromRgb: [...from.rgb],
      fromHi: [...from.hi],
      toRgb: [...to.rgb],
      toHi: [...to.hi],
      alpha: 1,
    })
    emitSparks(x, y, to.hi, 18, 220)
  }

  function triggerPulse(x, y, strength = 1, customRgb = null) {
    pulseCount += 1
    canvas.dataset.pulseCount = String(pulseCount)
    if (reducedMotion.matches) return
    const rgb = customRgb ?? activeHi
    pulses.push({
      x,
      y,
      r: 8,
      maxR: (125 + 65 * strength),
      life: 1,
      rgb,
      strength,
    })
    emitSparks(x, y, rgb, Math.round(7 * strength), 145 * strength)
    for (const frame of filmFrames) {
      const dx = frame.x - x
      const dy = frame.y - y
      const dist = Math.hypot(dx, dy)
      if (dist > 1 && dist < 340) {
        const push = ((1 - dist / 340) * 180 * strength) / frame.z
        frame.ovx += (dx / dist) * push
        frame.ovy += (dy / dist) * push
        frame.flare = Math.min(1, frame.flare + 0.75)
      }
    }
  }

  function drawBeams(t, stretch) {
    const mobile = width < 760
    const px = pointer.active ? (pointer.x / width - 0.5) * 110 : Math.sin(t * 0.27) * 55
    const baseAngle = mood.beamAngle + Math.sin(t * 0.31) * 0.06
    const cones = [
      { ox: width * 0.24 + px * 0.55, oy: -height * 0.16, angle: baseAngle, spread: mood.beamSpread, len: Math.max(width, height) * 1.4, alpha: mood.beamAlpha * (mobile ? 0.78 : 1) },
      { ox: width * 0.78 - px * 0.4, oy: -height * 0.2, angle: -baseAngle * 0.85 + 0.12, spread: mood.beamSpread * 0.82, len: Math.max(width, height) * 1.3, alpha: mood.beamAlpha * (mobile ? 0.58 : 0.74) },
    ]
    const shells = [
      { spreadMul: 1.55, alphaMul: 0.16 },
      { spreadMul: 1.18, alphaMul: 0.26 },
      { spreadMul: 0.86, alphaMul: 0.34 },
      { spreadMul: 0.52, alphaMul: 0.38 },
    ]

    ctx.save()
    ctx.globalCompositeOperation = "lighter"
    for (const cone of cones) {
      const col = colorAt(cone.ox, height * 0.35)
      for (const shell of shells) {
        const half = cone.spread * shell.spreadMul * 0.5
        const leftAngle = Math.PI * 0.5 + cone.angle - half
        const rightAngle = Math.PI * 0.5 + cone.angle + half
        const lx = cone.ox + Math.cos(leftAngle) * cone.len
        const ly = cone.oy + Math.sin(leftAngle) * cone.len
        const rx = cone.ox + Math.cos(rightAngle) * cone.len
        const ry = cone.oy + Math.sin(rightAngle) * cone.len
        const mx = (lx + rx) * 0.5
        const my = (ly + ry) * 0.5
        const a = cone.alpha * shell.alphaMul * (1 + stretch * 0.3)
        const grad = ctx.createLinearGradient(cone.ox, cone.oy, mx, my)
        grad.addColorStop(0, rgba(col.hi, a * 1.25))
        grad.addColorStop(0.36, rgba(col.rgb, a * 0.62))
        grad.addColorStop(0.76, rgba(col.rgb, a * 0.14))
        grad.addColorStop(1, rgba(col.rgb, 0))
        ctx.beginPath()
        ctx.moveTo(cone.ox, cone.oy)
        ctx.lineTo(lx, ly)
        ctx.lineTo(rx, ry)
        ctx.closePath()
        ctx.fillStyle = grad
        ctx.fill()
      }

      for (const offset of [-0.18, 0, 0.18]) {
        const rayAngle = Math.PI * 0.5 + cone.angle + offset * cone.spread
        const ex = cone.ox + Math.cos(rayAngle) * cone.len * 0.78
        const ey = cone.oy + Math.sin(rayAngle) * cone.len * 0.78
        const rayGrad = ctx.createLinearGradient(cone.ox, cone.oy, ex, ey)
        rayGrad.addColorStop(0, rgba(col.hi, cone.alpha * (offset === 0 ? 0.42 : 0.28)))
        rayGrad.addColorStop(0.62, rgba(col.rgb, 0))
        ctx.strokeStyle = rayGrad
        ctx.lineWidth = offset === 0 ? 1.5 : 1
        ctx.beginPath()
        ctx.moveTo(cone.ox, cone.oy)
        ctx.lineTo(ex, ey)
        ctx.stroke()
      }
    }
    ctx.restore()
  }

  function drawMotif(t) {
    const motif = targetMood.motif
    ctx.save()
    ctx.globalCompositeOperation = "lighter"
    const col = activeColor
    const hi = activeHi

    if (motif === "radar") {
      const cx = width * 0.84
      const cy = height * 0.28
      const maxR = Math.min(width, height) * 0.34
      for (let i = 1; i <= 3; i++) {
        ctx.beginPath()
        ctx.arc(cx, cy, (maxR * i) / 3, 0, Math.PI * 2)
        ctx.strokeStyle = rgba(col, 0.065)
        ctx.lineWidth = 1
        ctx.stroke()
      }
      const sweep = (t * 0.55) % (Math.PI * 2)
      ctx.beginPath()
      ctx.moveTo(cx, cy)
      ctx.arc(cx, cy, maxR, sweep - 0.45, sweep)
      ctx.closePath()
      ctx.fillStyle = rgba(col, 0.055)
      ctx.fill()
    } else if (motif === "lattice") {
      const cx = width * 0.5
      const cy = height * 0.52
      const baseR = Math.min(width, height) * 0.36
      for (let ring = 0; ring < 2; ring++) {
        const r = baseR * (0.76 + ring * 0.28)
        const dir = ring === 0 ? 1 : -1
        ctx.save()
        ctx.translate(cx, cy)
        ctx.rotate(t * 0.07 * dir)
        ctx.setLineDash([4, 14])
        ctx.beginPath()
        ctx.arc(0, 0, r, 0, Math.PI * 2)
        ctx.strokeStyle = rgba(col, 0.08 - ring * 0.025)
        ctx.lineWidth = 1
        ctx.stroke()
        ctx.setLineDash([])
        for (let k = 0; k < 6; k++) {
          const a = (Math.PI * 2 * k) / 6
          ctx.beginPath()
          ctx.arc(Math.cos(a) * r, Math.sin(a) * r, 2.2, 0, Math.PI * 2)
          ctx.fillStyle = rgba(hi, 0.22)
          ctx.fill()
        }
        ctx.restore()
      }
    } else if (motif === "wave") {
      for (let w = 0; w < 2; w++) {
        ctx.beginPath()
        const baseY = height * (0.34 + w * 0.34)
        const amp = 18 + w * 10
        const freq = 0.0045 + w * 0.0018
        for (let x = 0; x <= width; x += 28) {
          const y = baseY + Math.sin(x * freq + t * (0.9 + w * 0.35)) * amp + Math.cos(x * freq * 0.45 - t * 0.5) * 9
          if (x === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.strokeStyle = rgba(w === 0 ? col : hi, 0.08)
        ctx.lineWidth = 1.25
        ctx.stroke()
      }
    } else if (motif === "index") {
      const step = 96
      const radius = 240
      const ox = pointer.active ? pointer.x : width * 0.5 + Math.cos(t * 0.45) * 180
      const oy = pointer.active ? pointer.y : height * 0.45 + Math.sin(t * 0.38) * 90
      const startX = Math.max(0, Math.floor((ox - radius) / step) * step)
      const endX = Math.min(width, ox + radius)
      const startY = Math.max(0, Math.floor((oy - radius) / step) * step)
      const endY = Math.min(height, oy + radius)
      for (let gx = startX; gx <= endX; gx += step) {
        for (let gy = startY; gy <= endY; gy += step) {
          const d = Math.hypot(gx - ox, gy - oy)
          if (d > radius) continue
          const a = (1 - d / radius) * 0.24
          ctx.strokeStyle = rgba(hi, a)
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(gx - 5, gy)
          ctx.lineTo(gx + 5, gy)
          ctx.moveTo(gx, gy - 5)
          ctx.lineTo(gx, gy + 5)
          ctx.stroke()
        }
      }
    } else if (motif === "orbit") {
      const cx = width * 0.14
      const cy = height * 0.72
      for (let i = 0; i < 3; i++) {
        const r = 110 + i * 74
        ctx.beginPath()
        ctx.arc(cx, cy, r, t * (0.14 - i * 0.04), t * (0.14 - i * 0.04) + Math.PI * 1.15)
        ctx.strokeStyle = rgba(col, 0.075 - i * 0.015)
        ctx.lineWidth = 1
        ctx.stroke()
      }
    } else if (motif === "beacon") {
      const cx = width * 0.5
      const cy = height * 0.96
      const grad = ctx.createRadialGradient(cx, cy, 10, cx, cy, Math.max(width, height) * 0.65)
      grad.addColorStop(0, rgba(hi, 0.12))
      grad.addColorStop(0.45, rgba(col, 0.045))
      grad.addColorStop(1, rgba(col, 0))
      ctx.fillStyle = grad
      ctx.fillRect(0, 0, width, height)
    } else {
      const y = height * 0.22 + Math.sin(t * 0.35) * 18
      const grad = ctx.createLinearGradient(0, y, width, y)
      grad.addColorStop(0, rgba(col, 0))
      grad.addColorStop(0.5, rgba(hi, 0.11))
      grad.addColorStop(1, rgba(col, 0))
      ctx.strokeStyle = grad
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(width, y)
      ctx.stroke()
    }
    ctx.restore()
  }

  function drawFramesAndLinks(t, dt, stretch) {
    const linkDist = mood.linkDist
    const pActive = pointer.active
    const px = pointer.x
    const py = pointer.y

    for (const frame of filmFrames) {
      if (dt > 0) {
        frame.x += frame.vx * mood.drift * dt
        frame.y += (frame.vy * mood.drift - scroll.smoothVel * 0.12 * frame.z) * dt
        frame.angle += frame.spin * dt

        if (pActive) {
          const dx = px - frame.x
          const dy = py - frame.y
          const dist = Math.hypot(dx, dy)
          const targetFocus = dist < 240 ? (1 - dist / 240) : 0
          frame.focus = lerp(frame.focus, targetFocus, clamp(dt * 8, 0, 1))
          if (dist < 240 && dist > 1) {
            const pull = targetFocus * 22 * frame.z
            frame.ovx += ((dx / dist) * pull - frame.ox * 5.2) * dt * 3.2
            frame.ovy += ((dy / dist) * pull - frame.oy * 5.2) * dt * 3.2
          } else {
            frame.ovx += -frame.ox * 16 * dt
            frame.ovy += -frame.oy * 16 * dt
          }
        } else {
          frame.focus = lerp(frame.focus, 0, clamp(dt * 5, 0, 1))
          frame.ovx += -frame.ox * 16 * dt
          frame.ovy += -frame.oy * 16 * dt
        }

        const damp = Math.exp(-5.5 * dt)
        frame.ovx *= damp
        frame.ovy *= damp
        frame.ox += frame.ovx * dt
        frame.oy += frame.ovy * dt
        frame.flare = Math.max(0, frame.flare - dt * 1.45)

        const margin = Math.max(frame.w, frame.h) + 40
        if (frame.x < -margin) frame.x = width + margin
        else if (frame.x > width + margin) frame.x = -margin
        if (frame.y < -margin) frame.y = height + margin
        else if (frame.y > height + margin) frame.y = -margin
      }
    }

    ctx.save()
    ctx.globalCompositeOperation = "lighter"

    for (let i = 0; i < filmFrames.length; i++) {
      const a = filmFrames[i]
      const ax = a.x + a.ox
      const ay = a.y + a.oy
      for (let j = i + 1; j < filmFrames.length; j++) {
        const b = filmFrames[j]
        const bx = b.x + b.ox
        const by = b.y + b.oy
        const dist = Math.hypot(bx - ax, by - ay)
        if (dist > linkDist) continue
        const prox = 1 - dist / linkDist
        const boost = Math.max(a.focus, b.focus) * 0.22
        const col = colorAt((ax + bx) * 0.5, (ay + by) * 0.5)
        ctx.strokeStyle = rgba(col.rgb, prox * (0.095 + col.band * 0.16) + boost)
        ctx.lineWidth = 0.85 + boost * 1.8
        ctx.beginPath()
        ctx.moveTo(ax, ay)
        ctx.lineTo(bx, by)
        ctx.stroke()

        if ((i + j) % 3 === 0 && prox > 0.28) {
          const u = ((t * 0.42 + (i * 0.17 + j * 0.31)) % 1 + 1) % 1
          const qx = lerp(ax, bx, u)
          const qy = lerp(ay, by, u)
          ctx.fillStyle = rgba(col.hi, prox * 0.42 + boost)
          ctx.beginPath()
          ctx.arc(qx, qy, 1.5 + boost * 2, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    }

    for (const frame of filmFrames) {
      const fx = frame.x + frame.ox
      const fy = frame.y + frame.oy
      const col = colorAt(fx, fy)
      const energy = clamp(frame.focus + frame.flare + col.band * 0.9, 0, 1.4)
      const baseA = mood.frameAlpha * (width < 760 ? 0.72 : 1) * (0.42 + frame.z * 0.58)
      const strokeA = clamp(baseA + energy * 0.34, 0, 0.72)
      const w = frame.w * (1 + frame.focus * 0.08)
      const h = frame.h * (1 + frame.focus * 0.08 + stretch * 0.09 * frame.z)
      const hw = w * 0.5
      const hh = h * 0.5
      const tick = Math.min(hw, hh) * (0.34 + frame.focus * 0.14)

      ctx.save()
      ctx.translate(fx, fy)
      ctx.rotate(frame.angle + Math.sin(t * 0.4 + frame.phase) * 0.04)

      ctx.strokeStyle = rgba(col.rgb, strokeA * 0.45)
      ctx.lineWidth = 0.85
      ctx.strokeRect(-hw, -hh, w, h)

      ctx.strokeStyle = rgba(col.hi, strokeA)
      ctx.lineWidth = 1.25 + energy * 0.6
      ctx.beginPath()
      ctx.moveTo(-hw, -hh + tick)
      ctx.lineTo(-hw, -hh)
      ctx.lineTo(-hw + tick, -hh)
      ctx.moveTo(hw - tick, -hh)
      ctx.lineTo(hw, -hh)
      ctx.lineTo(hw, -hh + tick)
      ctx.moveTo(-hw, hh - tick)
      ctx.lineTo(-hw, hh)
      ctx.lineTo(-hw + tick, hh)
      ctx.moveTo(hw - tick, hh)
      ctx.lineTo(hw, hh)
      ctx.lineTo(hw, hh - tick)
      ctx.stroke()

      if (frame.sprockets) {
        ctx.fillStyle = rgba(col.rgb, strokeA * 0.45)
        const holes = 4
        for (let s = 0; s < holes; s++) {
          const sx = lerp(-hw + 8, hw - 12, s / (holes - 1))
          ctx.fillRect(sx, -hh + 3, 4, 2)
          ctx.fillRect(sx, hh - 5, 4, 2)
        }
      }

      if (energy > 0.25) {
        ctx.strokeStyle = rgba(col.hi, energy * 0.45)
        ctx.lineWidth = 0.9
        ctx.beginPath()
        ctx.moveTo(-5, 0)
        ctx.lineTo(5, 0)
        ctx.moveTo(0, -5)
        ctx.lineTo(0, 5)
        ctx.stroke()
      }
      ctx.restore()

      if (pActive && frame.focus > 0.35) {
        ctx.strokeStyle = rgba(col.hi, (frame.focus - 0.35) * 0.28)
        ctx.lineWidth = 0.75
        ctx.beginPath()
        ctx.moveTo(fx, fy)
        ctx.lineTo(px, py)
        ctx.stroke()
      }
    }
    ctx.restore()
  }

  function drawMotes(t, dt) {
    ctx.save()
    ctx.globalCompositeOperation = "lighter"
    for (const mote of motes) {
      if (dt > 0) {
        if (pointer.active) {
          const dx = mote.x - pointer.x
          const dy = mote.y - pointer.y
          const dist = Math.hypot(dx, dy)
          if (dist < 150 && dist > 1) {
            const influence = (1 - dist / 150) * dt * 16
            mote.vx += (pointer.vx * 0.08 + (dx / dist) * 18) * influence
            mote.vy += (pointer.vy * 0.08 + (dy / dist) * 18) * influence
            mote.flare = Math.min(1, mote.flare + dt * 3.5)
          }
        }
        mote.vx = lerp(mote.vx, Math.sin(t * 0.5 + mote.phase) * 9 * mote.z, clamp(dt * 1.4, 0, 1))
        mote.vy = lerp(mote.vy, -(7 + mote.z * 14), clamp(dt * 1.4, 0, 1))
        mote.x += mote.vx * mood.drift * dt
        mote.y += (mote.vy * mood.drift - scroll.smoothVel * 0.16 * mote.z) * dt
        mote.flare = Math.max(0, mote.flare - dt * 1.6)

        if (mote.x < -20) mote.x = width + 20
        else if (mote.x > width + 20) mote.x = -20
        if (mote.y < -20) mote.y = height + 20
        else if (mote.y > height + 20) mote.y = -20
      }

      const col = colorAt(mote.x, mote.y)
      const pulse = 0.55 + 0.45 * Math.sin(t * mote.twinkle + mote.phase)
      const alpha = clamp((0.14 + mote.z * 0.24) * pulse + mote.flare * 0.42 + col.band * 0.48, 0, 0.85)
      const radius = mote.r * (1 + mote.flare * 0.55 + col.band * 0.85)

      const grad = ctx.createRadialGradient(mote.x, mote.y, 0, mote.x, mote.y, radius * 4)
      grad.addColorStop(0, rgba(col.hi, alpha))
      grad.addColorStop(0.35, rgba(col.rgb, alpha * 0.42))
      grad.addColorStop(1, rgba(col.rgb, 0))
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(mote.x, mote.y, radius * 4, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }

  function drawEffects(dt) {
    ctx.save()
    ctx.globalCompositeOperation = "lighter"

    if (pointer.alpha > 0.01) {
      const col = colorAt(pointer.x, pointer.y)
      const r = 135
      const grad = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, r)
      grad.addColorStop(0, rgba(col.hi, 0.12 * pointer.alpha))
      grad.addColorStop(0.42, rgba(col.rgb, 0.045 * pointer.alpha))
      grad.addColorStop(1, rgba(col.rgb, 0))
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(pointer.x, pointer.y, r, 0, Math.PI * 2)
      ctx.fill()

      const box = 16
      const arm = 5
      ctx.strokeStyle = rgba(col.hi, 0.22 * pointer.alpha)
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(pointer.x - box, pointer.y - box + arm)
      ctx.lineTo(pointer.x - box, pointer.y - box)
      ctx.lineTo(pointer.x - box + arm, pointer.y - box)
      ctx.moveTo(pointer.x + box - arm, pointer.y - box)
      ctx.lineTo(pointer.x + box, pointer.y - box)
      ctx.lineTo(pointer.x + box, pointer.y - box + arm)
      ctx.moveTo(pointer.x - box, pointer.y + box - arm)
      ctx.lineTo(pointer.x - box, pointer.y + box)
      ctx.lineTo(pointer.x - box + arm, pointer.y + box)
      ctx.moveTo(pointer.x + box - arm, pointer.y + box)
      ctx.lineTo(pointer.x + box, pointer.y + box)
      ctx.lineTo(pointer.x + box, pointer.y + box - arm)
      ctx.stroke()
    }

    for (let i = pulses.length - 1; i >= 0; i--) {
      const p = pulses[i]
      p.life -= dt * 1.45
      p.r = lerp(8, p.maxR, 1 - Math.pow(Math.max(0, p.life), 2.4))
      if (p.life <= 0) {
        pulses.splice(i, 1)
        continue
      }
      ctx.strokeStyle = rgba(p.rgb, p.life * 0.55)
      ctx.lineWidth = 1.6 * p.life + 0.5
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
      ctx.stroke()
    }

    for (let i = waves.length - 1; i >= 0; i--) {
      const w = waves[i]
      const prevR = w.r
      w.r += w.speed * dt
      const progress = w.r / w.maxR
      w.alpha = clamp(1 - progress * 0.85, 0, 1)

      for (const frame of filmFrames) {
        const dx = frame.x - w.x
        const dy = frame.y - w.y
        const dist = Math.hypot(dx, dy)
        if (dist >= prevR && dist <= w.r && dist > 1) {
          frame.ovx += (dx / dist) * 145
          frame.ovy += (dy / dist) * 145
          frame.flare = 1
        }
      }

      const ringGrad = ctx.createRadialGradient(w.x, w.y, Math.max(0, w.r - 85), w.x, w.y, w.r + 18)
      ringGrad.addColorStop(0, rgba(w.toRgb, 0))
      ringGrad.addColorStop(0.76, rgba(w.toRgb, 0.22 * w.alpha))
      ringGrad.addColorStop(0.92, rgba(w.toHi, 0.42 * w.alpha))
      ringGrad.addColorStop(1, rgba(w.toHi, 0))
      ctx.fillStyle = ringGrad
      ctx.beginPath()
      ctx.arc(w.x, w.y, w.r + 18, 0, Math.PI * 2)
      ctx.fill()

      ctx.strokeStyle = rgba(w.toHi, 0.72 * w.alpha)
      ctx.lineWidth = 2.4 * w.alpha + 0.6
      ctx.beginPath()
      ctx.arc(w.x, w.y, w.r, 0, Math.PI * 2)
      ctx.stroke()

      if (w.r > 48) {
        ctx.strokeStyle = rgba(w.toRgb, 0.34 * w.alpha)
        ctx.lineWidth = 1.2
        ctx.beginPath()
        ctx.arc(w.x, w.y, w.r - 42, 0, Math.PI * 2)
        ctx.stroke()
      }

      if (w.r >= w.maxR) {
        activeColor = [...w.toRgb]
        activeHi = [...w.toHi]
        waves.splice(i, 1)
      }
    }

    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i]
      s.life -= s.decay * dt
      if (s.life <= 0) {
        sparks.splice(i, 1)
        continue
      }
      const damp = Math.exp(-3.2 * dt)
      s.vx *= damp
      s.vy *= damp
      s.x += s.vx * dt
      s.y += s.vy * dt
      ctx.fillStyle = rgba(s.rgb, s.life * 0.85)
      ctx.beginPath()
      ctx.arc(s.x, s.y, s.r * s.life, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }

  function render(dt) {
    ctx.clearRect(0, 0, width, height)
    const rate = clamp(dt * 2.8, 0, 1)
    mood.beamAngle = lerp(mood.beamAngle, targetMood.beamAngle, rate)
    mood.beamSpread = lerp(mood.beamSpread, targetMood.beamSpread, rate)
    mood.beamAlpha = lerp(mood.beamAlpha, targetMood.beamAlpha, rate)
    mood.frameAlpha = lerp(mood.frameAlpha, targetMood.frameAlpha, rate)
    mood.linkDist = lerp(mood.linkDist, targetMood.linkDist, rate)
    mood.drift = lerp(mood.drift, targetMood.drift, rate)

    pointer.vx = (pointer.tx - pointer.x) * 8
    pointer.vy = (pointer.ty - pointer.y) * 8
    pointer.x = lerp(pointer.x, pointer.tx, clamp(dt * 11, 0, 1))
    pointer.y = lerp(pointer.y, pointer.ty, clamp(dt * 11, 0, 1))
    pointer.alpha = lerp(pointer.alpha, pointer.active ? 1 : 0, clamp(dt * 7, 0, 1))

    scroll.smoothVel = lerp(scroll.smoothVel, scroll.vel, clamp(dt * 7, 0, 1))
    scroll.vel *= Math.exp(-10 * dt)
    const stretch = clamp(Math.abs(scroll.smoothVel) / 1600, 0, 1)

    drawBeams(elapsed, stretch)
    drawMotif(elapsed)
    drawFramesAndLinks(elapsed, dt, stretch)
    drawMotes(elapsed, dt)
    drawEffects(dt)
  }

  function drawStatic() {
    ctx.clearRect(0, 0, width, height)
    drawBeams(0.6, 0)
    drawMotif(0.6)
    drawFramesAndLinks(0.6, 0, 0)
    drawMotes(0.6, 0)
  }

  function loop(now) {
    rafId = 0
    if (document.hidden || reducedMotion.matches) {
      canvas.dataset.backdropState = reducedMotion.matches ? "static" : "paused"
      return
    }
    const dt = lastTime ? Math.min(0.05, (now - lastTime) / 1000) : 0.016
    lastTime = now
    elapsed += dt
    render(dt)
    framesDrawn += 1
    canvas.dataset.backdropFrames = String(framesDrawn)
    canvas.dataset.backdropState = "running"
    rafId = requestAnimationFrame(loop)
  }

  function start() {
    if (reducedMotion.matches) {
      stop()
      canvas.dataset.backdropState = "static"
      drawStatic()
      return
    }
    if (document.hidden || rafId || document.documentElement.dataset.intro === "playing") return
    lastTime = 0
    canvas.dataset.backdropState = "running"
    rafId = requestAnimationFrame(loop)
  }

  function stop() {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
  }

  canvas.dataset.backdropFrames = "0"
  canvas.dataset.backdropMood = moodKey
  canvas.dataset.waveCount = "0"
  canvas.dataset.pulseCount = "0"

  resize()
  addEventListener("resize", resize)

  addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch") return
    pointer.tx = event.clientX
    pointer.ty = event.clientY
    pointer.active = true
  }, { passive: true })

  document.addEventListener("pointerleave", () => {
    pointer.active = false
  })

  addEventListener("pointerdown", (event) => {
    if (event.button !== 0 && event.pointerType === "mouse") return
    triggerPulse(event.clientX, event.clientY, 0.85)
  }, { passive: true })

  addEventListener("scroll", () => {
    const nextY = scrollY
    scroll.vel = clamp((nextY - scroll.y) * 18, -1800, 1800)
    scroll.y = nextY
  }, { passive: true })

  addEventListener("mf:accent-change", (event) => {
    const { accent, previous, x, y } = event.detail ?? {}
    if (!accent) return
    triggerWave(accent, x ?? width * 0.5, y ?? 40, previous)
  })

  addEventListener("mf:pulse", (event) => {
    const { x, y, strength, rgb } = event.detail ?? {}
    triggerPulse(x ?? width * 0.5, y ?? height * 0.5, strength ?? 1, rgb ?? null)
  })

  addEventListener("mf:section-change", (event) => {
    const next = event.detail?.id
    if (!next || !MOODS[next]) return
    moodKey = next
    targetMood = MOODS[next]
    canvas.dataset.backdropMood = moodKey
  })

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stop()
      if (!reducedMotion.matches) canvas.dataset.backdropState = "paused"
    } else {
      start()
    }
  })

  reducedMotion.addEventListener("change", start)
  addEventListener("mf:intro-start", () => {
    stop()
    canvas.dataset.backdropState = "paused"
  })
  addEventListener("mf:intro-landing", start)
  addEventListener("mf:intro-end", start)
  start()

  return { triggerPulse, triggerWave }
}
