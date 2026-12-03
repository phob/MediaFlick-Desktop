import { mkdir, rm, writeFile, readFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { spawnSync } from "node:child_process"
import path from "node:path"
import { connect, sleep } from "./cdp.mjs"
import { launch, stop, DEMO_URL, showcaseConnection, findLinuxWindowId } from "./launch.mjs"

const root = path.resolve(import.meta.dirname, "../..")
const rawDir = path.join(root, "build", "website-capture", "raw")
const VIEWPORT = { width: 1600, height: 1000 }
const PARK = { x: 1596, y: 4 }
const isWindows = process.platform === "win32"

const profile = process.argv[2] ?? "showcase"
const only = new Set(process.argv.slice(3))
if (!["showcase", "demo"].includes(profile)) throw new Error("usage: capture.mjs showcase|demo [scene ...]")

await mkdir(rawDir, { recursive: true })
const { port, targetUrl } = await launch(profile)
const app = await connect(port)
await app.send("Page.enable")
await app.send("Runtime.enable")

function windowScript(extra) {
  const args = ["-NoLogo", "-NoProfile", "-File", path.join(import.meta.dirname, "window.ps1"), "-Port", String(port), ...extra]
  const result = spawnSync("pwsh.exe", args, { encoding: "utf8" })
  if (result.status !== 0) throw new Error(`window.ps1 failed: ${result.stderr}`)
  return result.stdout
}

function sizeWindowWin(width, height) {
  return JSON.parse(windowScript(["-X", "40", "-Y", "40", "-Width", String(width), "-Height", String(height)]))
}

function linuxWindowSize(id) {
  const result = spawnSync("xwininfo", ["-id", id], { encoding: "utf8" })
  if (result.status !== 0) throw new Error(`xwininfo failed: ${result.stderr}`)
  const width = Number(result.stdout.match(/Width:\s+(\d+)/)?.[1] ?? 0)
  const height = Number(result.stdout.match(/Height:\s+(\d+)/)?.[1] ?? 0)
  return { width, height }
}

function sizeWindowLinux(id, width, height) {
  const result = spawnSync("xdotool", ["windowmove", id, "0", "0", "windowsize", "--sync", id, String(width), String(height)], { encoding: "utf8" })
  if (result.status !== 0) throw new Error(`xdotool failed: ${result.stderr}`)
  return linuxWindowSize(id)
}

async function viewport(target = VIEWPORT) {
  const dpr = await app.evaluate("devicePixelRatio")
  const current = async () => app.evaluate("[innerWidth, innerHeight]")
  let [width, height] = await current()
  if (width === target.width && height === target.height) return dpr
  if (isWindows) {
    let size = JSON.parse(windowScript([]))
    for (let attempt = 0; attempt < 16; attempt++) {
      const stepX = Math.abs(target.width - width) > 1 ? Math.round((target.width - width) * dpr) : Math.sign(target.width - width)
      const stepY = Math.abs(target.height - height) > 1 ? Math.round((target.height - height) * dpr) : Math.sign(target.height - height)
      size = sizeWindowWin(size.width + stepX, size.height + stepY)
      await sleep(700)
      ;[width, height] = await current()
      if (width === target.width && height === target.height) return dpr
    }
    throw new Error("could not size the capture window to the viewport")
  }
  let winId = null
  for (let attempt = 0; attempt < 20 && !winId; attempt++) {
    winId = findLinuxWindowId()
    if (!winId) await sleep(250)
  }
  if (!winId) throw new Error("could not find the Linux MediaFlick window")
  let size = linuxWindowSize(winId)
  for (let attempt = 0; attempt < 16; attempt++) {
    const stepX = Math.abs(target.width - width) > 1 ? Math.round((target.width - width) * dpr) : Math.sign(target.width - width)
    const stepY = Math.abs(target.height - height) > 1 ? Math.round((target.height - height) * dpr) : Math.sign(target.height - height)
    size = sizeWindowLinux(winId, Math.max(400, size.width + stepX), Math.max(300, size.height + stepY))
    await sleep(500)
    ;[width, height] = await current()
    if (width === target.width && height === target.height) return dpr
  }
  throw new Error(`could not size Linux capture window to ${target.width}x${target.height} (got ${width}x${height})`)
}

async function park() {
  await app.mouse("mouseMoved", PARK.x, PARK.y)
  await app.evaluate("document.activeElement?.blur?.(), true")
}

async function settled(extra = 700) {
  await app.waitFor(
    `(() => {
      const visible = (element) => {
        const rect = element.getBoundingClientRect()
        return rect.width > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth
      }
      const images = [...document.images].filter(visible)
      return images.every((image) => image.complete && image.naturalWidth > 0)
        && ![...document.querySelectorAll('[data-slot="skeleton"], .animate-pulse')].some(visible)
    })()`,
    { timeout: 30000 },
  ).catch(() => console.warn("  images still loading; capturing anyway"))
  await sleep(extra)
}

async function go(route) {
  await app.route(route)
  await sleep(450)
  await app.evaluate(`(() => {
    for (const element of document.querySelectorAll("*")) if (element.scrollTop > 0) element.scrollTop = 0
    scrollTo(0, 0)
    return true
  })()`)
  await settled()
}

async function linkFor(text) {
  const href = await app.waitFor(
    `[...document.querySelectorAll("a[href^='/item/']")].find((link) => link.textContent.trim().startsWith(${JSON.stringify(text)}))?.getAttribute("href")`,
    { timeout: 30000 },
  )
  return href
}

async function still(name) {
  const { data } = await app.send("Page.captureScreenshot", { format: "png" })
  const file = path.join(rawDir, `${name}.png`)
  await writeFile(file, Buffer.from(data, "base64"))
  return file
}

async function record(name, action, { tail = 800 } = {}) {
  const dir = path.join(rawDir, name)
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const frames = []
  const writes = []
  const off = app.on("Page.screencastFrame", (frame) => {
    const index = frames.length
    const file = `${String(index).padStart(5, "0")}.jpg`
    frames.push({ file, time: frame.metadata.timestamp })
    writes.push(writeFile(path.join(dir, file), Buffer.from(frame.data, "base64")))
    app.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {})
  })
  await app.send("Page.startScreencast", { format: "jpeg", quality: 92, everyNthFrame: 1 })
  const started = Date.now() / 1000
  await sleep(300)
  const meta = (await action()) ?? {}
  const from = meta.from
  await sleep(tail)
  const stopped = Date.now() / 1000
  await app.send("Page.stopScreencast")
  off()
  await Promise.all(writes)
  if (frames.length < 2) throw new Error(`screencast for ${name} produced ${frames.length} frames`)
  await writeFile(path.join(dir, "frames.json"), JSON.stringify({ started, stopped, from, frames }, null, 2))
  return { dir, started, stopped, from, frames, meta }
}

async function smoothScroll(targetY, durationMs) {
  await app.evaluate(`new Promise((resolve) => {
    const scroller = document.querySelector(".content-viewport") ?? document.scrollingElement
    if (!scroller) return resolve(false)
    const startY = scroller.scrollTop
    const maxY = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    const destY = Math.max(0, Math.min(maxY, ${Number(targetY)}))
    const delta = destY - startY
    const duration = Math.max(1, ${Number(durationMs)})
    const t0 = performance.now()
    const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2)
    const step = (now) => {
      const p = Math.min(1, (now - t0) / duration)
      scroller.scrollTop = startY + delta * ease(p)
      if (p < 1) requestAnimationFrame(step)
      else resolve(true)
    }
    requestAnimationFrame(step)
  })`)
}

async function glideMouse(fromPoint, toPoint, durationMs, steps = 20) {
  const interval = Math.max(16, Math.round(durationMs / steps))
  for (let i = 1; i <= steps; i++) {
    const p = i / steps
    const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2
    const x = Math.round(fromPoint.x + (toPoint.x - fromPoint.x) * eased)
    const y = Math.round(fromPoint.y + (toPoint.y - fromPoint.y) * eased)
    await app.mouse("mouseMoved", x, y)
    await sleep(interval)
  }
}

async function spaGo(route) {
  await app.route(route)
  await app.evaluate(`(() => {
    const scroller = document.querySelector(".content-viewport")
    if (scroller) scroller.scrollTop = 0
    scrollTo(0, 0)
    return true
  })()`)
}

async function setInputValue(selector, value) {
  await app.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)})
    if (!input) return false
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set
    setter.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event("input", { bubbles: true }))
    input.dispatchEvent(new Event("change", { bubbles: true }))
    return true
  })()`)
}

async function typeControlled(selector, text, delayMs = 125) {
  await app.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, { timeout: 10000 })
  await app.evaluate(`document.querySelector(${JSON.stringify(selector)})?.focus(), true`)
  for (let i = 1; i <= text.length; i++) {
    const partial = text.slice(0, i)
    await setInputValue(selector, partial)
    await app.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (el) el.setSelectionRange(${i}, ${i})
      return true
    })()`)
    await sleep(delayMs)
  }
}

async function signInShowcase(connection) {
  const signedIn = await app.evaluate(`!document.querySelector("#username")`)
  if (signedIn) return
  await setInputValue("#server", connection.proxyUrl)
  await sleep(200)
  await app.type("#username", connection.username)
  if (connection.password) await app.type("#password", connection.password)
  await app.click("button[type=submit]")
  await app.waitFor(`!!document.querySelector("a[href='/settings']")`, { timeout: 45000 })
  await app.waitFor(`!/Loading library/.test(document.querySelector("[data-sidebar=footer]")?.innerText ?? "")`, { timeout: 120000, interval: 500 })
}

async function signInToDemo() {
  const signedIn = await app.evaluate(`!document.querySelector("#username")`)
  if (signedIn) return
  await app.waitFor(`document.querySelector("#server")?.value === ${JSON.stringify(DEMO_URL)}`)
  await app.type("#username", "demo")
  await app.click("button[type=submit]")
  await app.waitFor(`!!document.querySelector("a[href='/settings']")`, { timeout: 30000 })
}

async function normalizeShowcaseChrome(proxyUrl) {
  const host = new URL(proxyUrl).host
  await app.evaluate(`(() => {
    const root = document.documentElement
    const keepSignal = () => { if (root.dataset.accent) delete root.dataset.accent }
    keepSignal()
    new MutationObserver(keepSignal).observe(root, { attributes: true, attributeFilter: ["data-accent"] })
    const style = document.createElement("style")
    style.textContent = ".sidebar-sync-progress { display: none !important }"
    document.head.append(style)
    const targetHost = ${JSON.stringify(host)}
    const rewrite = (node) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        if (text.nodeValue.includes(targetHost)) {
          text.nodeValue = text.nodeValue.replaceAll(targetHost, "jellyfin.local")
        }
      }
    }
    rewrite(document.body)
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "characterData") rewrite(record.target.parentNode ?? document.body)
        for (const added of record.addedNodes) rewrite(added.nodeType === Node.TEXT_NODE ? added.parentNode ?? document.body : added)
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
    return true
  })()`)
}

async function selectHeroBillboard(preferredTitles = ["Charge", "Tears of Steel", "Spring", "Sintel"]) {
  for (let attempt = 0; attempt < 24; attempt++) {
    const matched = await app.evaluate(`(() => {
      const preferred = ${JSON.stringify(preferredTitles)}
      const primary = preferred[0]
      const primaryBtn = document.querySelector(\`[aria-label="Show \${primary}"]\`)
      if (primaryBtn) {
        primaryBtn.click()
        return primary
      }
      const title = document.querySelector("#billboard-title")?.textContent?.trim() ?? ""
      const logo = document.querySelector("section[aria-labelledby='billboard-title'] img[alt]")?.getAttribute("alt") ?? ""
      if (title === primary || logo === primary) return primary
      return ""
    })()`)
    if (matched) {
      await sleep(700)
      return matched
    }
    await app.evaluate("location.reload()")
    await app.waitFor(`!!document.querySelector("section[aria-labelledby='billboard-title']")`, { timeout: 20000 })
    await normalizeShowcaseChrome(targetUrl)
    await sleep(500)
  }
  await app.evaluate(`(() => {
    for (const title of ${JSON.stringify(preferredTitles)}) {
      const btn = document.querySelector(\`[aria-label="Show \${title}"]\`)
      if (btn) { btn.click(); return title }
    }
    return ""
  })()`)
  await sleep(600)
  return ""
}

const showcaseScenes = {
  async intro() {
    await go("/")
    await selectHeroBillboard(["Charge", "Tears of Steel", "Spring", "Sintel"])
    await app.waitFor(
      `[...document.querySelectorAll(".card-rating-readout")].some((el) => el.querySelectorAll("dd").length >= 3)`,
      { timeout: 30000 },
    ).catch(() => {})
    await app.waitFor(
      `[...document.querySelectorAll("h2, h3")].some((el) => ["Releases", "Release Timeline"].includes(el.textContent.trim()))`,
      { timeout: 30000 },
    )
    const releasesOffset = await app.evaluate(`(() => {
      const scroller = document.querySelector(".content-viewport")
      const heading = [...document.querySelectorAll("h2, h3")].find((el) => ["Releases", "Release Timeline"].includes(el.textContent.trim()))
      if (!scroller || !heading) return 760
      return Math.max(0, Math.round(heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 20))
    })()`)
    await smoothScroll(releasesOffset, 300)
    await settled(600)
    await smoothScroll(0, 100)

    await go("/library?kind=Series")
    const lesVampiresHref = await linkFor("Les Vampires")
    await go(lesVampiresHref)
    await app.waitFor(
      `!!document.querySelector('[role="group"][aria-label^="Arriving:"]') && !!document.querySelector('[role="group"][aria-label^="Upgrade:"]') && document.querySelectorAll('[data-ghost-season]').length >= 2`,
      { timeout: 30000 },
    )
    await app.mouse("mouseMoved", 20, 620)
    await app.waitFor(
      `[...document.querySelectorAll("button, a, [role=button]")].some((el) => /Downloading\\s*·\\s*\\d+/.test(el.textContent ?? "") && el.getBoundingClientRect().width > 120)`,
      { timeout: 15000 },
    ).catch(() => {})
    await smoothScroll(240, 200)
    await settled(600)
    await park()

    await go("/discover")
    await smoothScroll(220, 200)
    await settled(600)

    await go("/requests")
    await app.waitFor(`document.querySelectorAll("main li").length >= 5`, { timeout: 30000 })
    await smoothScroll(180, 200)
    await settled(600)

    await go("/collections/franchises")
    await app.waitFor(`document.querySelectorAll("article.catalog-card").length >= 5`, { timeout: 45000 })
    const franchiseDetailHref = await app.evaluate(`(() => {
      const links = [...document.querySelectorAll('a[href^="/collections/franchises/"]')]
      const keaton = links.find((a) => (a.textContent ?? "").includes("Buster Keaton"))
      return (keaton ?? links[0])?.getAttribute("href") ?? ""
    })()`)
    await settled(600)
    if (franchiseDetailHref) {
      await go(franchiseDetailHref)
      await app.waitFor(`!!document.querySelector("[data-collection-owned-card]")`, { timeout: 30000 }).catch(() => {})
      await smoothScroll(160, 200)
      await settled(600)
    }

    const searchInput = `input[aria-label="Search the library"]`
    await go("/library?search=the%20great")
    await app.waitFor(`document.body.innerText.includes("The Great Gabbo")`, { timeout: 15000 }).catch(() => {})
    await settled(500)

    await go("/")
    await selectHeroBillboard(["Charge", "Tears of Steel", "Spring", "Sintel"])
    await app.waitFor(
      `[...document.querySelectorAll(".card-rating-readout")].some((el) => el.querySelectorAll("dd").length >= 3)`,
      { timeout: 30000 },
    ).catch(() => {})
    await park()
    await settled(900)

    const marks = []
    const mark = (id, num, label, caption) => {
      marks.push({ id, num, label, caption, absStart: Date.now() / 1000 })
    }

    const recorded = await record("intro", async () => {
      const from = Date.now() / 1000
      mark("home", "01", "Home & Releases", "Home with multi-source ratings and a release timeline anchored on today.")
      await sleep(150)
      await smoothScroll(releasesOffset, 2200)
      await sleep(450)
      const releaseTarget = await app.evaluate(`(() => {
        const heading = [...document.querySelectorAll("h2, h3")].find((el) => ["Releases", "Release Timeline"].includes(el.textContent.trim()))
        const section = heading?.closest("section")
        const cards = section ? [...section.querySelectorAll("a, article")] : []
        const card = cards[3] ?? cards[2] ?? cards[0]
        if (!card) return null
        const r = card.getBoundingClientRect()
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
      })()`)
      if (releaseTarget) {
        await glideMouse({ x: 900, y: 260 }, releaseTarget, 600)
        await sleep(1250)
        await park()
        await sleep(250)
      } else {
        await sleep(1900)
      }

      mark("living", "02", "Living Library", "Living Library on Les Vampires — arriving episodes, live upgrade progress, ghost seasons and Downloading · 7.")
      await spaGo(lesVampiresHref)
      await app.waitFor(
        `!!document.querySelector('[role="group"][aria-label^="Arriving:"]')`,
        { timeout: 10000 },
      ).catch(() => {})
      await sleep(1100)
      await glideMouse({ x: 420, y: 380 }, { x: 20, y: 620 }, 600)
      await sleep(950)
      await smoothScroll(240, 1100)
      await sleep(1200)
      await park()
      await sleep(250)

      mark("discover", "03", "Discover & Requests", "Seerr Discover and live request states — Downloading, In cinemas, Searching, Awaiting episodes and Unreleased.")
      await spaGo("/discover")
      await sleep(400)
      await smoothScroll(220, 1050)
      const discoverCard = await app.center("main a, main article")
      if (discoverCard) await glideMouse({ x: 900, y: 300 }, discoverCard, 500)
      await sleep(400)
      await park()
      await spaGo("/requests")
      await sleep(650)
      await smoothScroll(180, 1000)
      await sleep(900)

      mark("franchises", "04", "Movie Franchises", "TMDB movie franchises split into owned and missing titles, with Request on each gap.")
      await spaGo("/collections/franchises")
      await sleep(1050)
      const keatonCard = await app.evaluate(`(() => {
        const link = [...document.querySelectorAll('a[href^="/collections/franchises/"]')].find((a) => (a.textContent ?? "").includes("Buster Keaton"))
        if (!link) return null
        const r = link.getBoundingClientRect()
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
      })()`)
      if (keatonCard) {
        await glideMouse({ x: 760, y: 380 }, keatonCard, 500)
        await sleep(300)
      }
      if (franchiseDetailHref) {
        await spaGo(franchiseDetailHref)
        await sleep(650)
        await smoothScroll(140, 850)
        await sleep(850)
      } else {
        await smoothScroll(200, 1000)
        await sleep(900)
      }
      await park()

      mark("search", "05", "Instant Search", "Local SQLite search matches titles, original titles and genres as you type.")
      await spaGo("/")
      await app.waitFor(`!!document.querySelector(${JSON.stringify(searchInput)})`, { timeout: 5000 })
      await sleep(300)
      await typeControlled(searchInput, "the great", 125)
      await app.waitFor(`document.body.innerText.includes("The Great Gabbo")`, { timeout: 6000 }).catch(() => {})
      await park()
      await sleep(1400)
      await app.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
      return { from }
    }, { tail: 150 })

    const start = recorded.from
    const trimmed = recorded.frames.filter((frame, index) => (recorded.frames[index + 1]?.time ?? recorded.stopped) > start)
    const totalDuration = trimmed.reduce(
      (sum, frame, index) => sum + Math.max(1 / 60, (trimmed[index + 1]?.time ?? recorded.stopped) - Math.max(frame.time, start)),
      0,
    )
    const round2 = (value) => Math.round(value * 100) / 100
    const chapters = marks.map((entry, index) => {
      const chStart = index === 0 ? 0 : round2(Math.max(0, entry.absStart - start))
      const chEnd = index === marks.length - 1 ? round2(totalDuration) : round2(Math.max(chStart + 0.1, marks[index + 1].absStart - start))
      return { id: entry.id, num: entry.num, label: entry.label, caption: entry.caption, start: chStart, end: chEnd }
    })
    await writeFile(path.join(recorded.dir, "chapters.json"), JSON.stringify(chapters, null, 2))
    await spaGo("/")
    return { recording: recorded.dir, duration: round2(totalDuration), chapters }
  },
  async "home-full"() {
    await go("/")
    await selectHeroBillboard(["Charge", "Tears of Steel", "Spring", "Sintel"])
    await park()
    await app.waitFor(
      `[...document.querySelectorAll(".card-rating-readout")].some((el) => el.querySelectorAll("dd").length >= 3)`,
      { timeout: 30000 },
    ).catch(() => {})
    await settled(1800)
    return { still: await still("home-full") }
  },
  async "living-library"() {
    await go("/library?kind=Series")
    const href = await linkFor("Les Vampires")
    await go(href)
    await app.waitFor(
      `!!document.querySelector('[role="group"][aria-label^="Arriving:"]') && !!document.querySelector('[role="group"][aria-label^="Upgrade:"]') && document.querySelectorAll('[data-ghost-season]').length >= 2`,
      { timeout: 30000 },
    )
    await app.mouse("mouseMoved", 20, 620)
    await app.waitFor(
      `[...document.querySelectorAll("button, a, [role=button]")].some((el) => /Downloading\\s*·\\s*\\d+/.test(el.textContent ?? "") && el.getBoundingClientRect().width > 120)`,
      { timeout: 15000 },
    ).catch(() => {})
    await settled(1400)
    const spots = await app.evaluate(`(() => {
      const W = innerWidth
      const H = innerHeight
      const box = (el, padX = 4, padY = 4) => {
        if (!el) return null
        const r = el.getBoundingClientRect()
        const x = Math.max(0, Math.round(r.left - padX))
        const y = Math.max(0, Math.round(r.top - padY))
        const w = Math.min(W - x, Math.round(r.width + padX * 2))
        const h = Math.min(H - y, Math.round(r.height + padY * 2))
        return {
          px: { x, y, w, h },
          pct: {
            x: Number(((x / W) * 100).toFixed(2)),
            y: Number(((y / H) * 100).toFixed(2)),
            w: Number(((w / W) * 100).toFixed(2)),
            h: Number(((h / H) * 100).toFixed(2)),
          },
        }
      }
      const union = (els, padX = 6, padY = 6) => {
        if (!els.length) return null
        const rects = els.map((el) => el.getBoundingClientRect())
        const left = Math.min(...rects.map((r) => r.left))
        const top = Math.min(...rects.map((r) => r.top))
        const right = Math.max(...rects.map((r) => r.right))
        const bottom = Math.max(...rects.map((r) => r.bottom))
        const x = Math.max(0, Math.round(left - padX))
        const y = Math.max(0, Math.round(top - padY))
        const w = Math.min(W - x, Math.round(right - left + padX * 2))
        const h = Math.min(H - y, Math.round(bottom - top + padY * 2))
        return {
          px: { x, y, w, h },
          pct: {
            x: Number(((x / W) * 100).toFixed(2)),
            y: Number(((y / H) * 100).toFixed(2)),
            w: Number(((w / W) * 100).toFixed(2)),
            h: Number(((h / H) * 100).toFixed(2)),
          },
        }
      }
      const arrivingEl = document.querySelector('[role="group"][aria-label^="Arriving:"]')
      const upgradeEl = document.querySelector('[role="group"][aria-label^="Upgrade:"]')
      const ghostEls = [...document.querySelectorAll('[data-ghost-season]')]
      const queueEl = [...document.querySelectorAll("button, a, [role=button]")].find((el) => /Downloading\\s*·\\s*\\d+/.test(el.textContent ?? "") && el.getBoundingClientRect().width > 120)
      return {
        viewport: { width: W, height: H },
        arriving: box(arrivingEl, 4, 4),
        upgrade: box(upgradeEl, 4, 4),
        ghost: union(ghostEls, 6, 6),
        queue: box(queueEl, 4, 4),
        labels: {
          arriving: arrivingEl?.getAttribute("aria-label") ?? "",
          upgrade: upgradeEl?.getAttribute("aria-label") ?? "",
          queue: queueEl?.textContent?.trim() ?? "",
          ghostCount: ghostEls.length,
        },
      }
    })()`)
    await writeFile(path.join(rawDir, "living-spots.json"), JSON.stringify(spots, null, 2))
    const shot = await still("living-library")
    await park()
    return { still: shot, spots }
  },
  async timeline() {
    await go("/")
    await park()
    await app.waitFor(
      `[...document.querySelectorAll("h2, h3")].some((element) => ["Releases", "Release Timeline"].includes(element.textContent.trim()))`,
      { timeout: 30000 },
    )
    await app.evaluate(`(() => {
      const heading = [...document.querySelectorAll("h2, h3")].find((element) => ["Releases", "Release Timeline"].includes(element.textContent.trim()))
      if (!heading) return false
      heading.scrollIntoView({ block: "start" })
      document.querySelector("main")?.scrollBy?.(0, -24)
      return true
    })()`)
    await settled(1500)
    return { still: await still("timeline") }
  },
  async "rated-detail"() {
    await go("/library?kind=Movie")
    const href = await linkFor("Sintel")
    await go(href)
    await app.waitFor(
      `!!document.querySelector(".detail-rating-readout dd")`,
      { timeout: 30000 },
    ).catch(() => {})
    await park()
    await settled(1800)
    return { still: await still("rated-detail") }
  },
  async calendar() {
    await go("/calendar")
    await park()
    await settled(1500)
    return { still: await still("calendar") }
  },
  async discover() {
    await go("/discover")
    await park()
    await settled(1500)
    return { still: await still("discover") }
  },
  async requests() {
    await go("/requests")
    await app.waitFor(`document.querySelectorAll("main li").length >= 5`, { timeout: 30000 })
    await park()
    await settled(1800)
    return { still: await still("requests") }
  },
  async collections() {
    await go("/collections/franchises")
    await app.waitFor(`document.querySelectorAll("article.catalog-card").length >= 5`, { timeout: 45000 })
    await park()
    await settled(1800)
    return { still: await still("collections") }
  },
  async movies() {
    await go("/library?kind=Movie")
    await park()
    await settled(1500)
    return { still: await still("movies") }
  },
  async "movie-detail"() {
    await go("/library?kind=Movie")
    const href = await linkFor("Night of the Living Dead")
    await go(href)
    await park()
    await settled(1500)
    return { still: await still("movie-detail") }
  },
  async "series-detail"() {
    await go("/library?kind=Series")
    const href = await linkFor("Fantômas")
    await go(href)
    await park()
    await settled(1500)
    return { still: await still("series-detail") }
  },
  async appearance() {
    await go("/settings/appearance")
    await park()
    await settled(1500)
    return { still: await still("appearance") }
  },
  async search() {
    await go("/")
    await park()
    const input = `input[aria-label="Search the library"]`
    const recorded = await record("search", async () => {
      await app.mouse("mouseMoved", 640, 420)
      await sleep(500)
      await app.type(input, "the great", { delay: 140 })
      await sleep(1600)
      await park()
      await sleep(1600)
    })
    const result = { still: await still("search"), recording: recorded.dir }
    await app.route("/")
    return result
  },
  async "home-hover"() {
    await go("/")
    await park()
    const card = `article.signal-card a[aria-label="Open details for Caminandes: Llamigos"]`
    await app.waitFor(`!!document.querySelector(${JSON.stringify(card)})`, { timeout: 30000 })
    await app.evaluate(`document.querySelector(${JSON.stringify(card)}).scrollIntoView({ block: "center" }), true`)
    await settled(900)
    const recorded = await record("home-hover", async () => {
      await app.hover(card)
      await sleep(1300)
      const from = Date.now() / 1000
      await sleep(2400)
      await park()
      await sleep(1000)
      await app.hover(card)
      await sleep(2600)
      return { from }
    }, { tail: 0 })
    return { still: await still("home-hover"), recording: recorded.dir }
  },
}

const scenes = showcaseScenes
const report = { profile, viewport: VIEWPORT, capturedAt: new Date().toISOString(), scenes: {} }
const reportFile = path.join(rawDir, `report-${profile}.json`)
if (existsSync(reportFile) && only.size) Object.assign(report.scenes, JSON.parse(await readFile(reportFile, "utf8")).scenes)

let failed = false
try {
  await viewport()
  if (profile === "showcase") {
    const connection = await showcaseConnection()
    await app.waitFor(`!!(document.querySelector("#username") || document.querySelector("a[href='/settings']"))`, { timeout: 30000 })
    if ((!only.size || only.has("signin")) && await app.evaluate(`!!document.querySelector("#username")`)) {
      await app.waitFor(`!/Checking Quick Connect/.test(document.body.innerText)`, { timeout: 15000 }).catch(() => {})
      await park()
      await sleep(400)
      await app.evaluate(`(() => { const input = document.querySelector("#server"); if (input) input.value = "http://jellyfin.local"; return true })()`)
      report.scenes.signin = { ok: true, still: await still("signin") }
      await setInputValue("#server", connection.proxyUrl)
    }
    await signInShowcase(connection)
    await normalizeShowcaseChrome(connection.proxyUrl)
  } else {
    await signInToDemo()
  }
  for (const [name, scene] of Object.entries(scenes)) {
    if (only.size && !only.has(name)) continue
    console.log(`scene ${name}`)
    try {
      await viewport()
      const outputs = await scene()
      report.scenes[name] = { ok: true, route: await app.evaluate("location.pathname + location.search"), ...outputs }
    } catch (error) {
      failed = true
      report.scenes[name] = { ok: false, error: String(error?.message ?? error) }
      console.error(`  ${name} failed: ${error?.message ?? error}`)
    }
  }
} finally {
  await writeFile(reportFile, JSON.stringify(report, null, 2))
  app.close()
  await stop(profile)
}
console.log(`report: ${path.relative(root, reportFile)}`)
if (failed) process.exitCode = 1
