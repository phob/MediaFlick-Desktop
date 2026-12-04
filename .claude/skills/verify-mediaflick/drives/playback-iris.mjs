import { execFileSync, spawn } from "node:child_process"
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { inflateSync } from "node:zlib"

const status = async (ctx) => (await ctx.api("/api/status")).body
const ticksToS = (ticks) => ticks / 1e7

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function decodePng(filePath) {
  const buffer = readFileSync(filePath)
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const chunks = []
  let offset = 8
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString("ascii", offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === "IHDR") {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
    } else if (type === "IDAT") {
      chunks.push(data)
    } else if (type === "IEND") {
      break
    }
    offset += 12 + length
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType}`)
  }
  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const raw = inflateSync(Buffer.concat(chunks))
  const pixels = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const srcRow = y * (stride + 1) + 1
    const dstRow = y * stride
    for (let x = 0; x < stride; x++) {
      const value = raw[srcRow + x]
      const a = x >= bpp ? pixels[dstRow + x - bpp] : 0
      const b = y > 0 ? pixels[dstRow - stride + x] : 0
      const c = x >= bpp && y > 0 ? pixels[dstRow - stride + x - bpp] : 0
      let decoded = value
      if (filter === 1) decoded = (value + a) & 255
      else if (filter === 2) decoded = (value + b) & 255
      else if (filter === 3) decoded = (value + ((a + b) >> 1)) & 255
      else if (filter === 4) decoded = (value + paeth(a, b, c)) & 255
      pixels[dstRow + x] = decoded
    }
  }
  return {
    width,
    height,
    rgbAt(x, y) {
      const cx = Math.max(0, Math.min(width - 1, Math.round(x)))
      const cy = Math.max(0, Math.min(height - 1, Math.round(y)))
      const index = cy * stride + cx * bpp
      return { r: pixels[index], g: pixels[index + 1], b: pixels[index + 2] }
    },
  }
}

function mainWindowRect() {
  const tree = execFileSync("xwininfo", ["-root", "-children"], { encoding: "utf8" })
  const candidates = [...tree.matchAll(/^\s+(0x[0-9a-f]+) .*?(\d+)x(\d+)\+/gm)]
    .map(([, id, width, height]) => ({ id, area: Number(width) * Number(height) }))
    .sort((a, b) => b.area - a.area)
  if (candidates.length === 0) throw new Error("no viewable X11 window found")
  const info = execFileSync("xwininfo", ["-id", candidates[0].id], { encoding: "utf8" })
  const x = Number(/Absolute upper-left X:\s+(-?\d+)/.exec(info)?.[1] ?? 0)
  const y = Number(/Absolute upper-left Y:\s+(-?\d+)/.exec(info)?.[1] ?? 0)
  const width = Number(/Width:\s+(\d+)/.exec(info)?.[1] ?? 1280)
  const height = Number(/Height:\s+(\d+)/.exec(info)?.[1] ?? 720)
  return { x, y, width, height }
}

function sampleRegion(png, rect, step = 6) {
  const pixels = []
  let sumR = 0
  let sumG = 0
  let sumB = 0
  let nonBgCount = 0
  for (let y = rect.y; y < rect.y + rect.height; y += step) {
    for (let x = rect.x; x < rect.x + rect.width; x += step) {
      const rgb = png.rgbAt(x, y)
      pixels.push(rgb)
      sumR += rgb.r
      sumG += rgb.g
      sumB += rgb.b
      if (Math.abs(rgb.r - 7) + Math.abs(rgb.g - 11) + Math.abs(rgb.b - 9) > 24) {
        nonBgCount += 1
      }
    }
  }
  const n = Math.max(1, pixels.length)
  return {
    count: pixels.length,
    meanRgb: [Math.round(sumR / n), Math.round(sumG / n), Math.round(sumB / n)],
    nonBgRatio: Number((nonBgCount / n).toFixed(3)),
    pixels,
  }
}

function meanPixelDiff(sampleA, sampleB) {
  const n = Math.min(sampleA.pixels.length, sampleB.pixels.length)
  if (n === 0) return 0
  let total = 0
  for (let i = 0; i < n; i++) {
    const a = sampleA.pixels[i]
    const b = sampleB.pixels[i]
    total += (Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b)) / 3
  }
  return Number((total / n).toFixed(2))
}

function regionBoxes(win, offsetX = 0, offsetY = 0) {
  return {
    centerRect: {
      x: Math.round(offsetX + win.width * 0.4),
      y: Math.round(offsetY + win.height * 0.36),
      width: Math.round(win.width * 0.2),
      height: Math.round(win.height * 0.24),
    },
    outerRects: [
      { x: offsetX + 76, y: offsetY + 120, width: 90, height: 100 },
      { x: offsetX + win.width - 140, y: offsetY + 16, width: 120, height: 90 },
      { x: offsetX + 8, y: offsetY + win.height - 220, width: 32, height: 100 },
      { x: offsetX + win.width - 140, y: offsetY + win.height - 220, width: 120, height: 100 },
    ],
  }
}

function analyzeFramePixels(browsePng, midPng, settledPng, win) {
  const browseBoxes = regionBoxes(win, win.x, win.y)
  const midBoxes =
    midPng.width === win.width && midPng.height === win.height
      ? regionBoxes(win, 0, 0)
      : regionBoxes(win, win.x, win.y)
  const settledBoxes = regionBoxes(win, win.x, win.y)

  const browseCenter = sampleRegion(browsePng, browseBoxes.centerRect)
  const midCenter = sampleRegion(midPng, midBoxes.centerRect)
  const settledCenter = sampleRegion(settledPng, settledBoxes.centerRect)

  const cornerDiffsVsBrowse = []
  const cornerDiffsVsSettled = []
  const midCornerSummaries = []
  for (let i = 0; i < browseBoxes.outerRects.length; i++) {
    const b = sampleRegion(browsePng, browseBoxes.outerRects[i])
    const m = sampleRegion(midPng, midBoxes.outerRects[i])
    const s = sampleRegion(settledPng, settledBoxes.outerRects[i])
    cornerDiffsVsBrowse.push(meanPixelDiff(m, b))
    cornerDiffsVsSettled.push(meanPixelDiff(m, s))
    midCornerSummaries.push({ meanRgb: m.meanRgb, nonBgRatio: m.nonBgRatio })
  }

  return {
    windowRect: win,
    center: {
      browseMeanRgb: browseCenter.meanRgb,
      midMeanRgb: midCenter.meanRgb,
      settledMeanRgb: settledCenter.meanRgb,
      midNonBgRatio: midCenter.nonBgRatio,
      diffMidVsBrowse: meanPixelDiff(midCenter, browseCenter),
      diffMidVsSettled: meanPixelDiff(midCenter, settledCenter),
      diffSettledVsBrowse: meanPixelDiff(settledCenter, browseCenter),
    },
    corners: {
      midSummaries: midCornerSummaries,
      diffsMidVsBrowse: cornerDiffsVsBrowse,
      diffsMidVsSettled: cornerDiffsVsSettled,
      meanDiffMidVsBrowse: Number(
        (cornerDiffsVsBrowse.reduce((a, b) => a + b, 0) / cornerDiffsVsBrowse.length).toFixed(2),
      ),
      meanDiffMidVsSettled: Number(
        (cornerDiffsVsSettled.reduce((a, b) => a + b, 0) / cornerDiffsVsSettled.length).toFixed(2),
      ),
    },
  }
}

function startWindowRecorder(win, maxSeconds = 4) {
  const dir = mkdtempSync(path.join(tmpdir(), "mf-iris-"))
  const videoPath = path.join(dir, "capture.nut")
  const proc = spawn(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "x11grab",
      "-framerate",
      "20",
      "-video_size",
      `${win.width}x${win.height}`,
      "-i",
      `${process.env.DISPLAY}+${win.x},${win.y}`,
      "-t",
      String(maxSeconds),
      "-c:v",
      "rawvideo",
      "-y",
      videoPath,
    ],
    { stdio: "ignore" },
  )
  const exited = new Promise((resolve) => proc.once("exit", resolve))
  const stop = async () => {
    if (proc.exitCode === null) {
      proc.kill("SIGINT")
    }
    await exited
  }
  return {
    stop,
    async stopAndExtract(browsePng, settledPng, outputPath) {
      await stop()
      const framePattern = path.join(dir, "frame-%03d.png")
      execFileSync(
        "ffmpeg",
        ["-hide_banner", "-loglevel", "error", "-i", videoPath, "-vsync", "0", framePattern],
        { stdio: "ignore", timeout: 20000 },
      )
      const files = readdirSync(dir)
        .filter((name) => name.startsWith("frame-") && name.endsWith(".png"))
        .sort()
        .map((name) => path.join(dir, name))
      let best = null
      let bestIris = null
      const trace = []
      for (let i = 0; i < files.length; i++) {
        const png = decodePng(files[i])
        const stats = analyzeFramePixels(browsePng, png, settledPng, win)
        const gap = Number((stats.center.diffMidVsBrowse - stats.corners.meanDiffMidVsBrowse).toFixed(2))
        trace.push({
          frame: i + 1,
          centerDiff: stats.center.diffMidVsBrowse,
          cornerDiff: stats.corners.meanDiffMidVsBrowse,
          gap,
        })
        const candidate = { frame: i + 1, totalFrames: files.length, file: files[i], gap, stats }
        if (stats.corners.meanDiffMidVsBrowse < 25 && (!bestIris || gap > bestIris.gap)) {
          bestIris = candidate
        }
        if (!best || gap > best.gap) {
          best = candidate
        }
      }
      const chosen = bestIris ?? best
      if (chosen) {
        copyFileSync(chosen.file, outputPath)
      }
      rmSync(dir, { recursive: true, force: true })
      return { best: chosen, trace }
    },
    dispose() {
      if (proc.exitCode === null) proc.kill("SIGKILL")
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

async function pickMovie(ctx) {
  const { Items } = await ctx.jellyfin(
    `/Items?userId=${ctx.account.userId}&recursive=true&includeItemTypes=Movie&isPlayed=false&sortBy=SortName&fields=MediaStreams&limit=200`,
  )
  const movie = Items.find((item) => {
    const video = item.MediaStreams?.find((stream) => stream.Type === "Video")
    return (
      !item.UserData?.PlaybackPositionTicks &&
      item.RunTimeTicks > 60 * 60 * 1e7 &&
      video?.Codec === "h264" &&
      video.Height <= 1080
    )
  })
  if (!movie) throw new Error("no unplayed H.264 movie of an hour or more without a resume point")
  return movie
}

async function installIrisProbe(ctx) {
  await ctx.app.evaluate(`(() => {
    if (window.__irisProbe && window.__irisProbe.dispose) window.__irisProbe.dispose()
    const state = {
      events: [],
      activeRun: null,
      completedRuns: [],
      rafId: 0,
      observer: null,
    }
    const readPhase = () => {
      const el = document.querySelector("[data-playback-iris]")
      return el ? el.getAttribute("data-playback-iris") : null
    }
    const tick = (ts) => {
      if (!state.activeRun) return
      const el = document.querySelector("[data-playback-iris]")
      const r = el ? parseFloat(getComputedStyle(el).getPropertyValue("--iris-r")) : null
      state.activeRun.frames.push(ts)
      if (r !== null && !Number.isNaN(r)) state.activeRun.radii.push(Number(r.toFixed(1)))
      const current = readPhase()
      if (current !== state.activeRun.phase) {
        state.activeRun.endedAt = ts
        state.completedRuns.push(state.activeRun)
        state.activeRun = null
        if (current) startRun(current, ts)
        return
      }
      state.rafId = requestAnimationFrame(tick)
    }
    const startRun = (phase, now) => {
      const el = document.querySelector("[data-playback-iris]")
      const style = el ? getComputedStyle(el) : null
      state.events.push({
        phase,
        at: now,
        libmpvPlayback: document.documentElement.hasAttribute("data-libmpv-playback"),
        inert: Boolean(el && el.hasAttribute("inert")),
        animationName: style ? style.animationName : null,
        maskImage: style ? style.maskImage || style.webkitMaskImage : null,
      })
      state.activeRun = {
        phase,
        startedAt: now,
        endedAt: null,
        frames: [now],
        radii: [],
      }
      state.rafId = requestAnimationFrame(tick)
    }
    const sync = () => {
      const phase = readPhase()
      const now = performance.now()
      if (phase && (!state.activeRun || state.activeRun.phase !== phase)) {
        if (state.activeRun) {
          state.activeRun.endedAt = now
          state.completedRuns.push(state.activeRun)
          cancelAnimationFrame(state.rafId)
          state.activeRun = null
        }
        startRun(phase, now)
      } else if (!phase && state.activeRun) {
        state.activeRun.endedAt = now
        state.completedRuns.push(state.activeRun)
        cancelAnimationFrame(state.rafId)
        state.activeRun = null
      }
    }
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-playback-iris", "data-libmpv-playback"],
    })
    state.observer = observer
    window.__irisProbe = {
      reset() {
        if (state.activeRun) {
          cancelAnimationFrame(state.rafId)
          state.activeRun = null
        }
        state.events = []
        state.completedRuns = []
      },
      snapshot() {
        return {
          currentPhase: readPhase(),
          libmpvPlayback: document.documentElement.hasAttribute("data-libmpv-playback"),
          overlayPhase: document.querySelector(".libmpv-overlay")?.getAttribute("data-iris-phase") ?? null,
          events: state.events,
          activeRun: state.activeRun,
          completedRuns: state.completedRuns,
        }
      },
      dispose() {
        cancelAnimationFrame(state.rafId)
        observer.disconnect()
      },
    }
    return true
  })()`)
}

function summarizeRaf(run) {
  if (!run || !Array.isArray(run.frames) || run.frames.length < 2) {
    return {
      frameCount: run?.frames?.length ?? 0,
      durationMs: 0,
      medianDeltaMs: 0,
      p95DeltaMs: 0,
      maxDeltaMs: 0,
      effectiveFps: 0,
      radiiSampleCount: run?.radii?.length ?? 0,
      minRadiusPct: null,
      maxRadiusPct: null,
    }
  }
  const deltas = []
  for (let i = 1; i < run.frames.length; i++) {
    const delta = run.frames[i] - run.frames[i - 1]
    if (delta > 0) deltas.push(delta)
  }
  const sorted = [...deltas].sort((a, b) => a - b)
  const percentile = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0
  const durationMs = Math.max(1, run.frames[run.frames.length - 1] - run.frames[0])
  const radii = Array.isArray(run.radii) ? run.radii : []
  return {
    frameCount: run.frames.length,
    durationMs: Number(durationMs.toFixed(1)),
    medianDeltaMs: Number(percentile(0.5).toFixed(2)),
    p95DeltaMs: Number(percentile(0.95).toFixed(2)),
    maxDeltaMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
    effectiveFps: Number((((run.frames.length - 1) * 1000) / durationMs).toFixed(1)),
    radiiSampleCount: radii.length,
    minRadiusPct: radii.length ? Math.min(...radii) : null,
    maxRadiusPct: radii.length ? Math.max(...radii) : null,
  }
}

async function waitForIrisTarget(ctx, targetPhase, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const hit = await ctx.app.evaluate(`(() => {
      const el = document.querySelector('[data-playback-iris="${targetPhase}"]')
      if (!el) return null
      const pause = document.querySelector('button[aria-label="Pause"], button[aria-label="Resume"]')
      let pauseHit = null
      if (pause) {
        const rect = pause.getBoundingClientRect()
        const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        pauseHit = Boolean(top && (top === pause || pause.contains(top)))
      }
      return {
        phase: el.getAttribute("data-playback-iris"),
        libmpvPlayback: document.documentElement.hasAttribute("data-libmpv-playback"),
        inert: el.hasAttribute("inert"),
        overlayPhase: document.querySelector(".libmpv-overlay")?.getAttribute("data-iris-phase") ?? null,
        pauseHit,
      }
    })()`)
    if (hit) return hit
    await ctx.sleep(10)
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for data-playback-iris="${targetPhase}"`)
}

async function openMovieDetail(ctx, movie) {
  await ctx.park()
  if ((await ctx.pathname()) !== "/") await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.fill({ role: "textbox", name: "Search the library" }, movie.Name)
  await ctx.until(async () => (await ctx.pathname()).startsWith("/library?search="), "the search route")
  await ctx.press({ role: "link", name: `Open details for ${movie.Name}` }, { nth: 0 })
  await ctx.find({ role: "heading", name: movie.Name }, { timeout: 30000 })
  await ctx.until(`!document.querySelector('[data-slot="skeleton"]')`, "detail skeletons to clear", 30000)
}

function rapidKeys(ctx, presses) {
  const dispatched = []
  for (const [name, keyCode] of presses) {
    const event = { key: name, code: name, windowsVirtualKeyCode: keyCode, modifiers: 0 }
    dispatched.push(ctx.app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event }))
    dispatched.push(ctx.app.send("Input.dispatchKeyEvent", { type: "keyUp", ...event }))
  }
  return Promise.all(dispatched)
}

export default async function playbackIris(ctx) {
  if (process.platform !== "linux") {
    throw new Error("playback-iris requires Linux displayCapture (x11grab)")
  }

  await ctx.signIn({})
  await ctx.until(async () => {
    const now = await status(ctx)
    return now?.bootstrap?.state === "ready" && now.syncProgress?.active === false
  }, "the first sync to finish", 300000)

  const { client, capabilities } = (await ctx.api("/api/settings")).body
  ctx.check(
    capabilities.integratedLibmpvOverlay === true,
    "Built-in libmpv integrated overlay capability is enabled",
  )

  const movie = await pickMovie(ctx)
  const id = movie.Id
  ctx.restoreItemAfterRun(id)
  ctx.step(`movie: ${movie.Name} (${id}), ${Math.round(ticksToS(movie.RunTimeTicks) / 60)} min`)

  await ctx.until(async () => (await ctx.pathname()) === "/", "Home")
  await openMovieDetail(ctx, movie)
  await ctx.find({ role: "button", name: "Play" }, { timeout: 30000 })
  await ctx.until(async () => (await ctx.mpv("idle-active")) === true, "mpv warm and idle before Play")
  await ctx.until(
    `(() => { const img = document.querySelector(".media-backdrop-image"); return !img || (img.complete && img.naturalWidth > 0) })()`,
    "detail backdrop to load",
    15000,
  )

  const winRect = mainWindowRect()
  const beforePath = ctx.displayCapture("01-before-play-display")
  const evidenceDir = path.dirname(beforePath)
  const beforePng = decodePng(beforePath)
  await installIrisProbe(ctx)

  ctx.step("enter iris: press Play and record display frames + RAF telemetry")
  await ctx.app.evaluate("window.__irisProbe.reset()")
  const enterRecorder = startWindowRecorder(winRect, 5)
  let enterHit
  try {
    await ctx.press({ role: "button", name: "Play" })
    enterHit = await waitForIrisTarget(ctx, "entering", 60000)
    await ctx.until(
      `(() => !document.querySelector("[data-playback-iris]") && !document.querySelector(".playback-iris-shell") && document.querySelector('.libmpv-overlay[data-iris-phase="active"]') !== null && document.documentElement.hasAttribute("data-libmpv-playback"))()`,
      "enter iris to settle into active playback and unmount browse shell",
      5000,
    )
    await ctx.sleep(600)
    await enterRecorder.stop()
  } catch (error) {
    enterRecorder.dispose()
    throw error
  }

  ctx.check(enterHit.phase === "entering", 'enter transition entered data-playback-iris="entering"')
  ctx.check(enterHit.libmpvPlayback === true, "data-libmpv-playback is set during enter iris")
  ctx.check(enterHit.inert === true, "browse shell wrapper is inert during enter iris")
  ctx.check(enterHit.overlayPhase === "entering", 'player overlay mounts with data-iris-phase="entering"')
  ctx.check(enterHit.pauseHit === true, "Pause control is hit-testable and unblocked during enter iris")

  await ctx.until(async () => {
    const state = await ctx.player()
    return state?.active && state.itemId === id && state.positionMs > 1500
  }, "playback actively running", 60000)

  const enterProbe = await ctx.app.evaluate("window.__irisProbe.snapshot()")
  const enterRun = enterProbe.completedRuns.find((run) => run.phase === "entering")
  const enterRaf = summarizeRaf(enterRun)
  ctx.step(`enter RAF telemetry: ${JSON.stringify(enterRaf)}`)
  ctx.check(
    enterRaf.frameCount >= 6,
    `enter iris animated across multiple RAF frames (${enterRaf.frameCount} frames, ${enterRaf.effectiveFps} fps)`,
  )
  ctx.check(
    enterRaf.durationMs >= 650 && enterRaf.durationMs <= 1400,
    `enter iris duration in expected 0.5x window (${enterRaf.durationMs} ms)`,
  )
  ctx.check(
    enterRaf.minRadiusPct !== null && enterRaf.maxRadiusPct !== null && enterRaf.maxRadiusPct - enterRaf.minRadiusPct > 50,
    `enter iris swept --iris-r across the viewport (${enterRaf.minRadiusPct}% -> ${enterRaf.maxRadiusPct}%)`,
  )

  await ctx.key("m", { code: "KeyM", keyCode: 77 })
  await ctx.until(async () => (await ctx.mpv("mute")) === true, "mpv muted")
  await rapidKeys(ctx, Array.from({ length: 6 }, () => ["ArrowRight", 39]))
  await ctx.until(async () => (await ctx.player()).positionMs >= 165_000, "seeked to bright mid-movie scene (+180s)", 20000)
  await ctx.sleep(600)
  const settledPath = ctx.displayCapture("03-settled-playback-display")
  const settledPng = decodePng(settledPath)

  const enterCapture = await enterRecorder.stopAndExtract(
    beforePng,
    settledPng,
    path.join(evidenceDir, "02-enter-mid-iris-display.png"),
  )
  ctx.step(`enter display burst: ${enterCapture.best?.totalFrames ?? 0} frames, best=${enterCapture.best?.frame} gap=${enterCapture.best?.gap}`)
  ctx.step(`enter mid-iris pixels: ${JSON.stringify(enterCapture.best?.stats)}`)
  ctx.check(
    Boolean(enterCapture.best && enterCapture.best.stats.center.diffMidVsBrowse > 12),
    `enter mid-iris center punches through browse UI (diff vs browse=${enterCapture.best?.stats.center.diffMidVsBrowse})`,
  )
  ctx.check(
    Boolean(
      enterCapture.best &&
        enterCapture.best.stats.corners.meanDiffMidVsBrowse <
          enterCapture.best.stats.center.diffMidVsBrowse * 0.7,
    ),
    `enter mid-iris outer corners preserve browse shell while center opens (corners=${enterCapture.best?.stats.corners.meanDiffMidVsBrowse} < 0.7 * center=${enterCapture.best?.stats.center.diffMidVsBrowse})`,
  )

  ctx.step("exit iris: press Stop and record display frames + RAF telemetry")
  await ctx.app.evaluate("window.__irisProbe.reset()")
  await ctx.revealPlayer()
  const stopBtn = { role: "button", name: "Stop" }
  const moreBtn = { role: "button", name: "More playback controls" }
  const stopMode = await ctx.until(
    async () => ((await ctx.exists(stopBtn)) ? "direct" : (await ctx.exists(moreBtn)) ? "menu" : null),
    "the player bar's stop control",
    15000,
  )
  if (stopMode === "menu") {
    await ctx.press(moreBtn)
  }
  const exitRecorder = startWindowRecorder(winRect, 4)
  let exitHit
  try {
    if (stopMode === "direct") await ctx.press(stopBtn)
    else await ctx.press({ role: "menuitem", name: "Stop playback" })
    exitHit = await waitForIrisTarget(ctx, "exiting", 30000)
    await ctx.until(
      `(() => !document.querySelector("[data-playback-iris]") && !document.documentElement.hasAttribute("data-libmpv-playback") && Boolean(document.querySelector(".playback-iris-shell")) && !document.querySelector(".playback-iris-shell").hasAttribute("inert"))()`,
      "exit iris to settle cleanly to idle",
      5000,
    )
    await ctx.sleep(400)
    await exitRecorder.stop()
  } catch (error) {
    exitRecorder.dispose()
    throw error
  }

  ctx.check(exitHit.phase === "exiting", 'stop transition entered data-playback-iris="exiting"')
  ctx.check(exitHit.libmpvPlayback === true, "data-libmpv-playback stays set during exit iris")
  ctx.check(exitHit.inert === true, "browse shell wrapper is inert during exit iris")

  await ctx.find({ role: "heading", name: movie.Name }, { timeout: 15000 })
  ctx.check((await ctx.pathname()).startsWith(`/item/${id}`), "detail route remained intact after exit iris")
  const afterExitPath = ctx.displayCapture("05-after-exit-display")
  const afterExitPng = decodePng(afterExitPath)

  const exitCapture = await exitRecorder.stopAndExtract(
    afterExitPng,
    settledPng,
    path.join(evidenceDir, "04-exit-mid-iris-display.png"),
  )
  ctx.step(`exit display burst: ${exitCapture.best?.totalFrames ?? 0} frames, best=${exitCapture.best?.frame} gap=${exitCapture.best?.gap}`)
  ctx.step(`exit mid-iris pixels: ${JSON.stringify(exitCapture.best?.stats)}`)
  ctx.check(
    Boolean(exitCapture.best && exitCapture.best.stats.center.diffMidVsBrowse > 12),
    `exit mid-iris center shows closing iris over playback plane (diff vs browse=${exitCapture.best?.stats.center.diffMidVsBrowse})`,
  )
  ctx.check(
    Boolean(
      exitCapture.best &&
        exitCapture.best.stats.corners.meanDiffMidVsBrowse <
          exitCapture.best.stats.center.diffMidVsBrowse * 0.7,
    ),
    `exit mid-iris outer corners restore browse shell ahead of center (corners=${exitCapture.best?.stats.corners.meanDiffMidVsBrowse} < 0.7 * center=${exitCapture.best?.stats.center.diffMidVsBrowse})`,
  )

  const exitProbe = await ctx.app.evaluate("window.__irisProbe.snapshot()")
  const exitRun = exitProbe.completedRuns.find((run) => run.phase === "exiting")
  const exitRaf = summarizeRaf(exitRun)
  ctx.step(`exit RAF telemetry: ${JSON.stringify(exitRaf)}`)
  ctx.check(
    exitRaf.frameCount >= 6,
    `exit iris animated across multiple RAF frames (${exitRaf.frameCount} frames, ${exitRaf.effectiveFps} fps)`,
  )
  ctx.check(
    exitRaf.durationMs >= 600 && exitRaf.durationMs <= 1300,
    `exit iris duration in expected 0.5x window (${exitRaf.durationMs} ms)`,
  )

  ctx.step("rapid interruption: start playback and stop mid-iris")
  await ctx.app.evaluate("window.__irisProbe.reset()")
  const startButton = (await ctx.exists({ role: "button", name: "From start" }))
    ? { role: "button", name: "From start" }
    : { role: "button", name: "Play" }
  await ctx.press(startButton)
  await waitForIrisTarget(ctx, "entering", 45000)
  await ctx.key("q", { code: "KeyQ", keyCode: 81 })
  await ctx.until(async () => !(await ctx.player())?.active, "rapid-interrupted playback to stop", 30000)
  await ctx.until(
    `(() => !document.querySelector("[data-playback-iris]") && !document.documentElement.hasAttribute("data-libmpv-playback") && Boolean(document.querySelector(".playback-iris-shell")) && !document.querySelector(".playback-iris-shell").hasAttribute("inert"))()`,
    "rapid play -> stop to recover cleanly to idle",
    5000,
  )
  await ctx.find({ role: "heading", name: movie.Name }, { timeout: 15000 })
  ctx.check(true, "rapid play -> stop mid-transition settled cleanly to idle without stuck masks")

  ctx.step("reduced motion: enable Reduce motion in Settings -> Appearance and verify instant cut")
  await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.press({ role: "link", name: "Settings" })
  await ctx.press({ role: "link", name: "Appearance", within: { role: "navigation", name: "Settings navigation" } })
  const reduceSwitch = { role: "switch", name: "Reduce motion" }
  const initialReduced = (await ctx.state(reduceSwitch)).checked
  if (!initialReduced) {
    await ctx.press(reduceSwitch)
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(
      async () => (await ctx.api("/api/settings")).body?.appearance?.reducedMotion === true,
      "reducedMotion saved as true",
      15000,
    )
  }

  await openMovieDetail(ctx, movie)
  await ctx.app.evaluate("window.__irisProbe.reset()")
  const rmStartButton = (await ctx.exists({ role: "button", name: "From start" }))
    ? { role: "button", name: "From start" }
    : { role: "button", name: "Play" }
  await ctx.press(rmStartButton)
  await ctx.until(
    `(() => document.querySelector('.libmpv-overlay[data-iris-phase="active"]') !== null && document.documentElement.hasAttribute("data-libmpv-playback"))()`,
    "reduced-motion instant cut into active overlay",
    45000,
  )
  const rmEnterProbe = await ctx.app.evaluate("window.__irisProbe.snapshot()")
  ctx.check(
    rmEnterProbe.events.length === 0,
    `reduced motion cuts instantly on play with zero iris transitions (events=${rmEnterProbe.events.length})`,
  )
  await ctx.until(
    async () => (await ctx.player())?.active && (await ctx.player()).positionMs > 1000,
    "reduced-motion playback running",
    45000,
  )
  ctx.displayCapture("06-reduced-motion-cut-display")

  await ctx.app.evaluate("window.__irisProbe.reset()")
  await ctx.key("q", { code: "KeyQ", keyCode: 81 })
  await ctx.until(async () => !(await ctx.player())?.active, "reduced-motion playback stopped", 30000)
  await ctx.until(
    `(() => !document.documentElement.hasAttribute("data-libmpv-playback") && Boolean(document.querySelector(".playback-iris-shell")))()`,
    "reduced-motion instant cut back to browse shell",
    10000,
  )
  const rmExitProbe = await ctx.app.evaluate("window.__irisProbe.snapshot()")
  ctx.check(
    rmExitProbe.events.length === 0,
    `reduced motion cuts instantly on stop with zero iris transitions (events=${rmExitProbe.events.length})`,
  )

  if (!initialReduced) {
    await ctx.hover({ css: '[data-sidebar="sidebar"]' })
    await ctx.press({ role: "link", name: "Settings" })
    await ctx.press({ role: "link", name: "Appearance", within: { role: "navigation", name: "Settings navigation" } })
    await ctx.press(reduceSwitch)
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(
      async () => (await ctx.api("/api/settings")).body?.appearance?.reducedMotion === false,
      "reducedMotion restored to false",
      15000,
    )
  }

  ctx.writeEvidence("playback-iris.json", {
    backend: client.player.playerBackend,
    integrated: capabilities.integratedLibmpvOverlay,
    movie: { id, name: movie.Name, runtimeS: ticksToS(movie.RunTimeTicks) },
    enter: {
      hit: enterHit,
      raf: enterRaf,
      events: enterProbe.events,
      selectedFrame: enterCapture.best
        ? { frame: enterCapture.best.frame, totalFrames: enterCapture.best.totalFrames, gap: enterCapture.best.gap }
        : null,
      pixels: enterCapture.best?.stats ?? null,
    },
    exit: {
      hit: exitHit,
      raf: exitRaf,
      events: exitProbe.events,
      selectedFrame: exitCapture.best
        ? { frame: exitCapture.best.frame, totalFrames: exitCapture.best.totalFrames, gap: exitCapture.best.gap }
        : null,
      pixels: exitCapture.best?.stats ?? null,
    },
    reducedMotion: {
      enterEvents: rmEnterProbe.events.length,
      exitEvents: rmExitProbe.events.length,
    },
  })
}
