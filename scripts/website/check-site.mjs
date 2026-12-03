import { createServer } from "node:http"
import { readFile, stat, mkdir, writeFile, rm } from "node:fs/promises"
import { existsSync } from "node:fs"
import { spawn } from "node:child_process"
import { tmpdir } from "node:os"
import path from "node:path"
import { connect, sleep } from "./cdp.mjs"

const root = path.resolve(import.meta.dirname, "../..")
const siteDir = path.join(root, "website", "public")
const outDir = path.resolve(process.argv[2] ?? path.join(root, "build", "website-check"))
const CDP_PORT = Number(process.env.CDP_PORT ?? 9351)

const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml",
  ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm", ".xml": "application/xml", ".txt": "text/plain",
  ".json": "application/json", ".woff2": "font/woff2",
}

const COMPANION_GUID = "11d8f2bb-2b9d-4ce1-8c33-5a0f809dfd2f"
const REPOSITORY_URL = "https://flick.media/companion/manifest.json"
const SECTION_ORDER = ["top", "living", "companion", "playback", "browsing", "desktop", "screens", "download"]
const CYCLE_MS = 4500
const FONT_FAMILIES = ["Space Grotesk Variable", "Inter Variable", "JetBrains Mono Variable"]
const RELEASE_TAG = "v0.2.2"
const RELEASE_ASSETS = [
  "MediaFlickDesktop-Setup-0.2.2.exe",
  "MediaFlickDesktop-v0.2.2-windows-x64.zip",
  "MediaFlickDesktop-v0.2.2-linux-x86_64.AppImage",
  "MediaFlickDesktop-v0.2.2-macos-arm64.dmg",
  "MediaFlickDesktop-v0.2.2-macos-x86_64.dmg",
]
const assetUrl = (name) => `https://github.com/phob/MediaFlick-Desktop/releases/download/${RELEASE_TAG}/${name}`
const EXPECTED_CTA = {
  win32: { label: "Download for Windows", href: assetUrl(RELEASE_ASSETS[0]) },
  linux: { label: "Download for Linux", href: assetUrl(RELEASE_ASSETS[2]) },
  darwin: { label: "Download for macOS (alpha)", href: "#download" },
}[process.platform] ?? { label: "Download", href: "#download" }
const RELEASE = { tag_name: RELEASE_TAG, assets: RELEASE_ASSETS.map((name) => ({ name, browser_download_url: assetUrl(name) })) }

function manifestProblems(manifest) {
  if (!Array.isArray(manifest)) return ["manifest is not a JSON array"]
  const problems = []
  if (manifest.length > 1) problems.push(`manifest lists ${manifest.length} plugins`)
  for (const plugin of manifest) {
    if (plugin?.guid !== COMPANION_GUID) problems.push(`plugin guid ${plugin?.guid} is not the Companion's`)
    for (const field of ["name", "description", "overview", "owner", "category"]) {
      if (typeof plugin?.[field] !== "string" || !plugin[field]) problems.push(`plugin ${field} is missing`)
    }
    if (!Array.isArray(plugin?.versions) || plugin.versions.length === 0) {
      problems.push("plugin has no versions")
      continue
    }
    const seen = []
    for (const entry of plugin.versions) {
      const version = entry?.version
      if (typeof version !== "string" || !/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2,3}$/.test(version)) {
        problems.push(`version ${version} is not numeric`)
        continue
      }
      const asset = `https://github.com/phob/MediaFlick-Desktop/releases/download/companion-v${version}/mediaflick-companion_${version}.zip`
      if (entry.sourceUrl !== asset) problems.push(`${version}: sourceUrl ${entry.sourceUrl} is not ${asset}`)
      if (!/^[0-9a-f]{32}$/.test(entry.checksum ?? "")) problems.push(`${version}: checksum is not an MD5 hex digest`)
      if (!/^\d+\.\d+\.\d+\.\d+$/.test(entry.targetAbi ?? "")) problems.push(`${version}: targetAbi ${entry.targetAbi} is not a four-part version`)
      if (typeof entry.changelog !== "string") problems.push(`${version}: changelog is missing`)
      if (Number.isNaN(Date.parse(entry.timestamp))) problems.push(`${version}: timestamp ${entry.timestamp} is not a date`)
      const parts = [...version.split(".").map(Number), 0].slice(0, 4)
      const order = (other) => (other.map((part, index) => Math.sign(part - parts[index])).find((sign) => sign !== 0) ?? 0)
      if (seen.some((other) => order(other) === 0)) problems.push(`${version} is listed twice`)
      else if (seen.length && order(seen.at(-1)) < 0) problems.push(`${version} is listed after an older version`)
      seen.push(parts)
    }
  }
  return problems
}

const headersFile = await readFile(path.join(siteDir, "_headers"), "utf8")
const csp = headersFile.match(/^\s*Content-Security-Policy:\s*(.+)$/m)?.[1]
if (!csp) throw new Error("website/public/_headers has no Content-Security-Policy")

const requests = []
const server = createServer(async (request, response) => {
  let pathname = decodeURIComponent(new URL(request.url ?? "/", "http://site").pathname)
  if (pathname.endsWith("/")) pathname += "index.html"
  const file = path.join(siteDir, pathname)
  if (!file.startsWith(siteDir)) {
    response.writeHead(403).end()
    return
  }
  try {
    const info = await stat(file)
    const data = await readFile(file)
    const headers = { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Content-Security-Policy": csp, "Accept-Ranges": "bytes" }
    const range = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? "")
    requests.push({ path: pathname, status: range ? 206 : 200 })
    if (range) {
      const start = Number(range[1])
      const end = range[2] ? Number(range[2]) : info.size - 1
      response.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${info.size}`, "Content-Length": end - start + 1 })
      response.end(data.subarray(start, end + 1))
    } else {
      response.writeHead(200, { ...headers, "Content-Length": info.size })
      response.end(data)
    }
  } catch {
    requests.push({ path: pathname, status: 404 })
    response.writeHead(404).end("not found")
  }
})
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const address = server.address()
if (typeof address !== "object" || !address) throw new Error("static server has no address")
const siteUrl = `http://127.0.0.1:${address.port}/`

const browserPath = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((candidate) => candidate && existsSync(candidate))
if (!browserPath) throw new Error("no Chrome or Edge found; set CHROME_PATH")

const profileDir = path.join(tmpdir(), `mediaflick-site-check-${process.pid}`)
const browser = spawn(browserPath, [
  "--headless=new", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profileDir}`,
  "--no-first-run", "--no-default-browser-check", "--autoplay-policy=no-user-gesture-required",
  "--hide-scrollbars", "--mute-audio", "--password-store=basic",
  ...(process.env.CHROME_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
  "about:blank",
], { stdio: "ignore" })

const report = { site: siteUrl, browser: path.basename(browserPath), checkedAt: new Date().toISOString(), release: { source: "fixture", tag: RELEASE_TAG }, viewports: {}, screenshots: [], failures: [] }
const fail = (scope, message) => report.failures.push(`${scope}: ${message}`)
const step = (message) => console.log(`  · ${message}`)

const viewports = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
  mobile: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
}

let page
try {
  page = await connect(CDP_PORT, (target) => target.url === "about:blank" || target.url.startsWith(siteUrl))
  const problems = []
  page.on("Runtime.consoleAPICalled", (event) => {
    if (event.type === "error" || event.type === "assert") problems.push(`console.${event.type}: ${event.args.map((arg) => arg.value ?? arg.description).join(" ")}`)
  })
  page.on("Runtime.exceptionThrown", (event) => problems.push(`exception: ${event.exceptionDetails.exception?.description ?? event.exceptionDetails.text}`))
  page.on("Log.entryAdded", ({ entry }) => {
    if (entry.level === "error") problems.push(`log.${entry.source}: ${entry.text}${entry.url ? ` (${entry.url})` : ""}`)
  })
  let releaseRequests = 0
  page.on("Fetch.requestPaused", (event) => {
    releaseRequests += 1
    const found = event.request.url === "https://api.github.com/repos/phob/MediaFlick-Desktop/releases/latest"
    page.send("Fetch.fulfillRequest", {
      requestId: event.requestId,
      responseCode: found ? 200 : 404,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }, { name: "Access-Control-Allow-Origin", value: "*" }],
      body: Buffer.from(JSON.stringify(found ? RELEASE : { message: "Not Found" })).toString("base64"),
    }).catch((error) => problems.push(`release fixture: ${error.message}`))
  })
  await page.send("Runtime.enable")
  await page.send("Log.enable")
  await page.send("Page.enable")
  await page.send("Fetch.enable", { patterns: [{ urlPattern: "https://api.github.com/*" }] })
  await page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.__cspViolations = []; document.addEventListener("securitypolicyviolation", (event) => window.__cspViolations.push(event.violatedDirective + " " + event.blockedURI))`,
  })
  await mkdir(outDir, { recursive: true })

  const navigate = async (url) => {
    const loaded = new Promise((resolve) => {
      const off = page.on("Page.loadEventFired", () => {
        off()
        resolve()
      })
    })
    await page.send("Page.navigate", { url })
    await loaded
  }

  const capture = async (file, metrics, full = false) => {
    const options = { format: "png" }
    if (full) {
      const height = await page.evaluate("document.documentElement.scrollHeight")
      options.captureBeyondViewport = true
      options.clip = { x: 0, y: 0, width: metrics.width, height, scale: Math.min(1, 16000 / (height * metrics.deviceScaleFactor)) }
    }
    const { data } = await page.send("Page.captureScreenshot", options)
    const shot = path.join(outDir, file)
    await writeFile(shot, Buffer.from(data, "base64"))
    report.screenshots.push(file)
    return file
  }

  const scrollTo = async (selector, block = "start") => {
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: ${JSON.stringify(block)}, behavior: "instant" })`)
    await sleep(900)
  }

  const key = async (keyName, code) => {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: keyName, code: keyName, windowsVirtualKeyCode: code })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code: keyName, windowsVirtualKeyCode: code })
    await sleep(250)
  }

  for (const [name, metrics] of Object.entries(viewports)) {
    problems.length = 0
    const result = {}
    step(`${name}: load`)
    await page.send("Emulation.setDeviceMetricsOverride", metrics)
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: metrics.mobile })
    await navigate(siteUrl)
    await sleep(1200)

    result.hero = await page.evaluate(`(async () => {
      await document.fonts.ready
      const frame = document.querySelector(".frame-hero")
      const image = frame.querySelector("#stage-home img")
      const rect = image.getBoundingClientRect()
      const visibleBottom = Math.min(rect.bottom, innerHeight) - 4
      const points = []
      for (const fx of [0.05, 0.5, 0.95]) for (const fy of [0.1, 0.5, 0.9]) {
        const y = rect.top + 4 + (visibleBottom - rect.top - 4) * fy
        if (y > rect.top && y < innerHeight) points.push([rect.left + rect.width * fx, y])
      }
      const occluded = points.filter(([x, y]) => document.elementFromPoint(x, y) !== image).map(([x, y]) => { const hit = document.elementFromPoint(x, y); return hit ? hit.tagName + "." + hit.className : "none" })
      const primary = document.querySelector("[data-download-primary]")
      return {
        headline: document.querySelector("h1").textContent.trim(),
        stageTop: Math.round(rect.top),
        stageWidth: Math.round(rect.width),
        imageSource: image.currentSrc,
        occluded,
        fonts: [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replaceAll('"', "")),
        cta: { label: primary.querySelector("[data-download-label]").textContent, href: primary.getAttribute("href"), version: primary.querySelector("[data-release-version]").textContent },
      }
    })()`)
    const hero = result.hero
    if (!metrics.mobile && hero.stageTop > 400) fail(name, `hero screen starts at ${hero.stageTop}px on a ${metrics.height}px viewport`)
    if (metrics.mobile && hero.stageTop > metrics.height * 0.6) fail(name, `hero screen starts at ${hero.stageTop}px on a ${metrics.height}px phone`)
    if (!metrics.mobile && hero.stageWidth < metrics.width * 0.85) fail(name, `hero screen is only ${hero.stageWidth}px wide`)
    const heroImage = metrics.mobile ? "/media/home-full-mobile.webp" : "/media/home-full.webp"
    if (!new URL(hero.imageSource).pathname.endsWith(heroImage)) fail(name, `hero shows ${hero.imageSource}, expected ${heroImage}`)
    if (hero.occluded.length) fail(name, `hero screenshot is covered by ${hero.occluded.join(", ")}`)
    for (const family of FONT_FAMILIES) if (!hero.fonts.includes(family)) fail(name, `font ${family} did not load (loaded: ${hero.fonts.join(", ")})`)
    if (hero.cta.label !== EXPECTED_CTA.label || hero.cta.href !== EXPECTED_CTA.href || hero.cta.version !== RELEASE_TAG) fail(name, `hero download button did not follow the platform and release: ${JSON.stringify(hero.cta)}, expected ${JSON.stringify(EXPECTED_CTA)}`)
    await capture(`${name}-hero.png`, metrics)

    step(`${name}: scroll the page`)
    const height = await page.evaluate("document.documentElement.scrollHeight")
    for (let y = 0; y < height; y += Math.round(metrics.height * 0.6)) {
      await page.evaluate(`scrollTo(0, ${y})`)
      await sleep(160)
    }
    await sleep(900)

    result.page = await page.evaluate(`(() => ({
      sections: [...document.querySelectorAll("main > section[id]")].map((section) => section.id),
      hidden: [...document.querySelectorAll(".reveal:not(.is-visible)")].map((element) => element.textContent.trim().slice(0, 40)),
      brokenImages: [...document.images].filter((image) => image.complete && image.currentSrc && image.naturalWidth === 0).map((image) => image.currentSrc),
      overflow: document.documentElement.scrollWidth - innerWidth,
      wide: [...document.querySelectorAll("body *")].filter((element) => element.getBoundingClientRect().right > innerWidth + 1 && !element.closest("dialog, .frame-zoom")).slice(0, 5).map((element) => element.tagName + "." + element.className),
      downloads: Object.fromEntries([...document.querySelectorAll("a[data-asset-suffix]")].map((link) => [link.dataset.assetSuffix, link.href])),
      text: document.body.textContent.replace(/\\s+/g, " "),
      emptyCurrent: document.querySelectorAll('[aria-current=""]').length,
      dots: [...document.querySelectorAll(".dots button")].map((button) => button.getBoundingClientRect()).filter((rect) => rect.width > 0).map((rect) => [Math.round(rect.width), Math.round(rect.height)]),
      clippedHeader: [...document.querySelectorAll(".chrome-row > *, .chrome-actions > *")].filter((element) => { const rect = element.getBoundingClientRect(); return rect.width > 0 && (rect.right > innerWidth || rect.left < 0) }).map((element) => element.className || element.tagName),
    }))()`)
    const pageState = result.page
    if (pageState.sections.join() !== SECTION_ORDER.join()) fail(name, `sections are ${pageState.sections.join(", ")}, expected ${SECTION_ORDER.join(", ")}`)
    if (pageState.hidden.length) fail(name, `${pageState.hidden.length} elements never revealed: ${pageState.hidden.join(" | ")}`)
    if (pageState.brokenImages.length) fail(name, `images failed: ${pageState.brokenImages.join(", ")}`)
    if (pageState.overflow > 1) fail(name, `page overflows horizontally by ${pageState.overflow}px (${pageState.wide.join(", ")})`)
    if (pageState.clippedHeader.length) fail(name, `header items run off the screen: ${pageState.clippedHeader.join(", ")}`)
    if (pageState.dots.length !== 4 || pageState.dots.some(([width, height]) => width < 24 || height < 24)) fail(name, `header accent dots are not four 24×24 targets: ${JSON.stringify(pageState.dots)}`)
    if (pageState.emptyCurrent) fail(name, `${pageState.emptyCurrent} elements carry an empty aria-current`)
    for (const phrase of ["Untested alpha", "Jellyfin 10.11", "Jellyfin 12.0"]) if (!pageState.text.includes(phrase)) fail(name, `the page never says "${phrase}"`)
    for (const [suffix, href] of Object.entries(pageState.downloads)) {
      const expected = RELEASE_ASSETS.find((asset) => asset.endsWith(suffix))
      if (!expected || href !== assetUrl(expected)) fail(name, `download link for ${suffix} points at ${href}`)
    }
    delete pageState.text

    result.assets = await page.evaluate(`(async () => {
      const urls = new Set()
      const add = (value) => { for (const candidate of (value ?? "").split(",")) if (candidate.trim()) urls.add(new URL(candidate.trim().split(" ")[0], location.href).href) }
      for (const image of document.images) { add(image.getAttribute("src")); add(image.getAttribute("srcset")) }
      for (const source of document.querySelectorAll("picture source")) add(source.getAttribute("srcset"))
      for (const link of document.querySelectorAll("a[data-shot]")) urls.add(link.href)
      for (const video of document.querySelectorAll("video[poster]")) urls.add(video.poster)
      const failed = []
      for (const url of [...urls].filter((url) => url.startsWith(location.origin))) {
        const image = new Image()
        image.src = url
        await image.decode().catch(() => failed.push(url))
      }
      const videos = [...document.querySelectorAll("video")]
      await Promise.all(videos.map((video) => (video.readyState >= 1 ? null : (video.preload = "metadata", video.load(), new Promise((resolve) => { video.addEventListener("loadedmetadata", resolve, { once: true }); video.addEventListener("error", resolve, { once: true }); setTimeout(resolve, 5000) })))))
      return { checked: urls.size, failed, videos: videos.map((video) => ({ src: video.currentSrc, ok: video.readyState >= 1 && video.videoWidth > 0 })) }
    })()`)
    if (result.assets.failed.length) fail(name, `images do not decode: ${result.assets.failed.join(", ")}`)
    for (const video of result.assets.videos) if (!video.ok) fail(name, `video did not load: ${video.src}`)

    step(`${name}: living motion and interactive toys`)
    await scrollTo(".seekbar", "center")
    await sleep(400)
    result.motion = await page.evaluate(`(async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const running = (selector) => [...document.querySelectorAll(selector)].flatMap((element) => element.getAnimations()).filter((animation) => animation.playState === "running")
      const canvas = document.querySelector(".cinema-canvas")
      const framesBefore = Number(canvas?.dataset.backdropFrames ?? 0)
      const bar = document.querySelector("[data-seekbar]")
      const seekBefore = Number(bar?.dataset.seekProgress ?? 0)
      await wait(600)
      const framesAfter = Number(canvas?.dataset.backdropFrames ?? 0)
      const seekAfter = Number(bar?.dataset.seekProgress ?? 0)
      const ctx = canvas?.getContext("2d")
      let painted = false
      if (ctx && canvas.width > 0 && canvas.height > 0) {
        const sample = ctx.getImageData(0, 0, canvas.width, Math.min(canvas.height, 240)).data
        for (let i = 3; i < sample.length; i += 64) if (sample[i] > 0) { painted = true; break }
      }

      document.querySelector('[data-seek-segment="intro"]')?.click()
      await wait(120)
      const skipButton = document.querySelector("[data-seek-skip]")
      const introReady = bar?.dataset.seekSegment === "intro" && Boolean(skipButton?.hasAttribute("data-visible"))
      skipButton?.click()
      await wait(140)
      const afterSkip = {
        progress: Number(bar?.dataset.seekProgress ?? 0),
        count: Number(bar?.dataset.skipCount ?? 0),
        toast: document.querySelector("[data-seek-toast]")?.textContent.trim() ?? "",
      }
      document.querySelector('[data-skip-mode="hide"]')?.click()
      const hiddenMode = bar?.dataset.seekMode ?? ""
      document.querySelector('[data-skip-mode="ask"]')?.click()

      const schematic = document.querySelector(".schematic")
      schematic?.scrollIntoView({ block: "center", behavior: "instant" })
      await wait(180)
      schematic?.querySelector('[data-service="sonarr"]')?.click()
      await wait(120)
      schematic?.querySelector('[data-service="mdblist"]')?.click()
      await wait(120)
      const topology = {
        service: schematic?.dataset.activeService ?? "",
        bursts: Number(schematic?.dataset.burstCount ?? 0),
      }

      const progress = () => parseFloat(getComputedStyle(document.querySelector(".chrome"), "::after").scale)
      scrollTo({ top: 0, behavior: "instant" })
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const top = progress()
      scrollTo({ top: (document.documentElement.scrollHeight - innerHeight) / 2, behavior: "instant" })
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return {
        backdrop: running(".backdrop i").length,
        canvas: { state: canvas?.dataset.backdropState ?? "", delta: framesAfter - framesBefore, width: canvas?.width ?? 0, height: canvas?.height ?? 0, painted },
        seekDelta: Math.abs(seekAfter - seekBefore),
        seekToy: { introReady, ...afterSkip, hiddenMode },
        topology,
        progress: { top, middle: progress() },
      }
    })()`)
    const motion = result.motion
    if (motion.backdrop < 3 || motion.seekDelta < 0.015) fail(name, `the backdrop or the seek bar is not moving: ${JSON.stringify(motion)}`)
    if (motion.canvas.state !== "running" || motion.canvas.delta < 3 || !motion.canvas.painted || motion.canvas.width === 0) fail(name, `the interactive canvas backdrop did not render across frames: ${JSON.stringify(motion.canvas)}`)
    if (!motion.seekToy.introReady || motion.seekToy.progress < 0.22 || motion.seekToy.count < 1 || !motion.seekToy.toast.includes("2:10") || motion.seekToy.hiddenMode !== "hide") fail(name, `the playable segment-skip demo did not respond: ${JSON.stringify(motion.seekToy)}`)
    if (motion.topology.service !== "mdblist" || motion.topology.bursts < 2) fail(name, `the Companion topology did not launch packet bursts: ${JSON.stringify(motion.topology)}`)
    if (!(motion.progress.top < 0.02) || Math.abs(motion.progress.middle - 0.5) > 0.05) fail(name, `the reading progress line does not follow the scroll: ${JSON.stringify(motion.progress)}`)

    step(`${name}: navigation tracking`)
    result.tracking = []
    for (const id of SECTION_ORDER.slice(1)) {
      await scrollTo(`#${id}`)
      await page.evaluate("scrollBy(0, 40)")
      await sleep(550)
      const state = await page.evaluate(`({
        current: [...document.querySelectorAll("[aria-current]")].map((element) => element.getAttribute("href") + "=" + element.getAttribute("aria-current")),
        ink: (() => {
          const nav = document.querySelector(".chrome-nav")
          if (getComputedStyle(nav).display === "none") return null
          const ink = nav.querySelector(".nav-ink")
          const link = nav.querySelector("a[aria-current]")
          const rect = ink.getBoundingClientRect()
          const target = link?.getBoundingClientRect()
          return { opacity: getComputedStyle(ink).opacity, dx: target ? Math.round(rect.left - target.left) : null, dw: target ? Math.round(rect.width - target.width) : null }
        })(),
      })`)
      result.tracking.push({ id, ...state })
      if (state.current.join() !== `#${id}=location`) fail(name, `scrolled to #${id}, the header marks ${JSON.stringify(state.current)}`)
      const linked = id !== "download"
      if (state.ink && (linked ? state.ink.opacity !== "1" || Math.abs(state.ink.dx) > 1 || Math.abs(state.ink.dw) > 1 : state.ink.opacity !== "0")) fail(name, `the nav underline did not slide to #${id}: ${JSON.stringify(state.ink)}`)
    }

    step(`${name}: tabs`)
    result.tabs = []
    const groups = await page.evaluate(`[...document.querySelectorAll("[data-tabs]")].map((group, index) => (group.dataset.check = String(index), [...group.querySelectorAll("[role=tab]")].map((tab) => tab.id)))`)
    for (const [index, tabIds] of groups.entries()) {
      const group = { tabs: tabIds, clicks: [], keyboard: [] }
      await scrollTo(`[data-check="${index}"]`, "center")
      for (const id of tabIds) {
        const state = await page.evaluate(`(async () => {
          document.getElementById(${JSON.stringify(id)}).click()
          await new Promise((resolve) => setTimeout(resolve, 250))
          const group = document.querySelector('[data-check="${index}"]')
          const tabs = [...group.querySelectorAll("[role=tab]")]
          const panels = tabs.map((tab) => document.getElementById(tab.getAttribute("aria-controls")))
          const own = panels[tabs.findIndex((tab) => tab.id === ${JSON.stringify(id)})]
          const images = [...own.querySelectorAll("img")]
          const decoded = (await Promise.all(images.map((image) => image.decode().then(() => image.naturalWidth > 0, () => false)))).every(Boolean)
          return {
            selected: tabs.filter((tab) => tab.getAttribute("aria-selected") === "true").map((tab) => tab.id),
            visible: panels.filter((panel) => panel.getBoundingClientRect().height > 0).map((panel) => panel.id),
            own: own.id,
            decoded,
          }
        })()`)
        group.clicks.push(state)
        if (state.selected.join() !== id || state.visible.join() !== state.own || !state.decoded) fail(name, `tab ${id} did not show its panel alone: ${JSON.stringify(state)}`)
      }
      await page.evaluate(`document.getElementById(${JSON.stringify(tabIds[0])}).click(), document.getElementById(${JSON.stringify(tabIds[0])}).focus()`)
      for (const [keyName, code, expected] of [["ArrowRight", 39, 1], ["End", 35, tabIds.length - 1], ["ArrowRight", 39, 0], ["ArrowLeft", 37, tabIds.length - 1], ["Home", 36, 0]]) {
        await key(keyName, code)
        const state = await page.evaluate(`({ focused: document.activeElement.id, selected: document.querySelector('[data-check="${index}"] [role=tab][aria-selected="true"]').id })`)
        group.keyboard.push({ key: keyName, ...state })
        if (state.focused !== tabIds[expected] || state.selected !== tabIds[expected]) fail(name, `${keyName} in tab list ${tabIds.join("/")} selected ${state.selected}, expected ${tabIds[expected]}`)
      }
      result.tabs.push(group)
    }
    await page.evaluate("document.activeElement?.blur()")

    step(`${name}: interactive 5-stop tour and controls`)
    await page.evaluate(`(() => {
      const frame = document.querySelector(".frame-hero")
      const top = frame.getBoundingClientRect().top + scrollY
      scrollTo({ top: Math.round(top + frame.offsetHeight * 0.75), behavior: "instant" })
    })()`)
    await sleep(300)
    await page.evaluate(`document.getElementById("stage-tab-tour").click()`)
    await sleep(480)
    result.tour = await page.evaluate(`(async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const waitVisible = async (el) => {
        for (let i = 0; i < 12 && getComputedStyle(el).opacity !== "1"; i++) await wait(100)
        return getComputedStyle(el).opacity
      }
      const stageEl = document.querySelector("[data-tour-stage]")
      const toggle = document.querySelector("[data-tour-toggle]")
      const restart = document.querySelector("[data-tour-restart]")
      const actions = document.querySelector("[data-tour-actions]")
      const timeEl = document.querySelector("[data-tour-time]")
      const rail = document.querySelector("[data-tour-rail]")
      const tourCap = document.querySelector('[data-caption-for="tour"]')
      const livingSlide = document.querySelector('[data-tour-slide="living"]')
      const livingBtn = document.querySelector('[data-tour-chapter="living"]')
      const box = stageEl.getBoundingClientRect()
      const caption = () => [...document.querySelectorAll("[data-caption-for]")].filter((element) => !element.hidden).map((element) => element.dataset.captionFor)
      const chBefore = parseFloat(livingBtn.style.getPropertyValue("--ch-p") || "0")
      const transformBefore = getComputedStyle(livingSlide).transform
      const clockBefore = timeEl?.textContent.trim() ?? ""
      await wait(900)
      const chAfter = parseFloat(livingBtn.style.getPropertyValue("--ch-p") || "0")
      const transformAfter = getComputedStyle(livingSlide).transform
      const clockAfter = timeEl?.textContent.trim() ?? ""
      const before = {
        state: timeEl?.dataset.tourState ?? "",
        livingOpacity: getComputedStyle(livingSlide).opacity,
        livingDecoded: livingSlide.complete && livingSlide.naturalWidth > 0,
        toggleVisible: !toggle?.hidden,
        restartVisible: !restart?.hidden,
        timeVisible: !timeEl?.hidden,
        railVisible: !rail?.hidden,
        actionsVisible: !actions?.hidden,
        ratio: Math.round((box.width / box.height) * 100) / 100,
        caption: caption(),
        chBefore,
        chAfter,
        transformBefore,
        transformAfter,
        clockBefore,
        clockAfter,
        overflow: document.documentElement.scrollWidth - innerWidth,
      }
      await wait(2600)
      const timelineSlide = document.querySelector('[data-tour-slide="timeline"]')
      const timelineBtn = document.querySelector('[data-tour-chapter="timeline"]')
      const timelineOpacity = await waitVisible(timelineSlide)
      const advanced = {
        current: timelineBtn?.getAttribute("aria-current"),
        opacity: timelineOpacity,
        decoded: timelineSlide.complete && timelineSlide.naturalWidth > 0,
        captionText: tourCap?.textContent.trim() ?? "",
      }
      toggle?.click()
      await wait(120)
      const pauseChBefore = parseFloat(timelineBtn.style.getPropertyValue("--ch-p") || "0")
      await wait(500)
      const pauseChAfter = parseFloat(timelineBtn.style.getPropertyValue("--ch-p") || "0")
      const paused = {
        state: timeEl?.dataset.tourState ?? "",
        toggle: toggle?.textContent.trim() ?? "",
        frozen: pauseChAfter === pauseChBefore,
      }
      toggle?.click()
      await wait(550)
      const resumeChAfter = parseFloat(timelineBtn.style.getPropertyValue("--ch-p") || "0")
      const resumed = {
        state: timeEl?.dataset.tourState ?? "",
        toggle: toggle?.textContent.trim() ?? "",
        advanced: resumeChAfter > pauseChAfter + 0.05 || document.querySelector('[data-tour-chapter="details"]')?.getAttribute("aria-current") === "true",
      }
      const playerBtn = document.querySelector('[data-tour-chapter="player"]')
      const playerSlide = document.querySelector('[data-tour-slide="player"]')
      playerBtn?.click()
      await wait(450)
      const playerOpacity = await waitVisible(playerSlide)
      const chapter = {
        current: playerBtn?.getAttribute("aria-current"),
        opacity: playerOpacity,
        decoded: playerSlide.complete && playerSlide.naturalWidth > 0,
        clock: timeEl?.textContent.trim() ?? "",
        state: timeEl?.dataset.tourState ?? "",
        captionText: tourCap?.textContent.trim() ?? "",
      }
      return { before, advanced, paused, resumed, chapter }
    })()`)
    if (!metrics.mobile) {
      await page.evaluate(`document.querySelector(".frame-hero").scrollIntoView({ block: "end", behavior: "instant" }), scrollBy(0, 20)`)
      await sleep(350)
      await capture("desktop-tour.png", metrics)
    }
    const tourControls = await page.evaluate(`(async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const toggle = document.querySelector("[data-tour-toggle]")
      const restart = document.querySelector("[data-tour-restart]")
      const actions = document.querySelector("[data-tour-actions]")
      const timeEl = document.querySelector("[data-tour-time]")
      const rail = document.querySelector("[data-tour-rail]")
      const livingSlide = document.querySelector('[data-tour-slide="living"]')
      const livingBtn = document.querySelector('[data-tour-chapter="living"]')
      const caption = () => [...document.querySelectorAll("[data-caption-for]")].filter((element) => !element.hidden).map((element) => element.dataset.captionFor)
      restart?.click()
      await wait(350)
      for (let i = 0; i < 10 && getComputedStyle(livingSlide).opacity !== "1"; i++) await wait(100)
      const restarted = {
        current: livingBtn?.getAttribute("aria-current"),
        opacity: getComputedStyle(livingSlide).opacity,
        clock: timeEl?.textContent.trim() ?? "",
        state: timeEl?.dataset.tourState ?? "",
      }
      document.getElementById("stage-tab-home").click()
      await wait(200)
      return {
        restarted,
        pausedWhenHidden: timeEl?.dataset.tourState === "paused",
        actionsHiddenOnHome: actions?.hidden ?? true,
        toggleHiddenOnHome: toggle?.hidden ?? true,
        restartHiddenOnHome: restart?.hidden ?? true,
        timeHiddenOnHome: timeEl?.hidden ?? true,
        railHiddenOnHome: rail?.hidden ?? true,
        captionOnHome: caption(),
      }
    })()`)
    Object.assign(result.tour, tourControls)
    const tour = result.tour
    const chapterSec = Number((tour.chapter.clock.split("/")[0] ?? "0:00").split(":")[1] ?? 0)
    if (tour.before.state !== "playing" || tour.before.livingOpacity !== "1" || !tour.before.livingDecoded || !tour.before.toggleVisible || !tour.before.restartVisible || !tour.before.timeVisible || !tour.before.railVisible) fail(name, `tour did not start cleanly with its controls: ${JSON.stringify(tour.before)}`)
    if (!(tour.before.chAfter > tour.before.chBefore + 0.12) || tour.before.transformAfter === tour.before.transformBefore || tour.before.transformAfter === "none") fail(name, `tour progress or Ken Burns glide did not advance: ${JSON.stringify(tour.before)}`)
    if (!/^\d+:\d{2}\s*\/\s*0:17$/.test(tour.before.clockAfter) || tour.before.clockAfter === "0:00 / 0:17") fail(name, `tour clock did not update: ${JSON.stringify(tour.before)}`)
    if (tour.before.overflow > 1) fail(name, `tour rail overflowed horizontally by ${tour.before.overflow}px`)
    if (Math.abs(tour.before.ratio - 1.6) > 0.02) fail(name, `tour frame is ${tour.before.ratio}:1, not 16:10`)
    if (tour.advanced.current !== "true" || tour.advanced.opacity !== "1" || !tour.advanced.decoded || !tour.advanced.captionText.includes("Release timeline")) fail(name, `tour did not auto-advance to Stop 02 Release Timeline: ${JSON.stringify(tour.advanced)}`)
    if (tour.paused.state !== "paused" || tour.paused.toggle !== "Play" || !tour.paused.frozen || tour.resumed.state !== "playing" || tour.resumed.toggle !== "Pause" || !tour.resumed.advanced) fail(name, `tour Pause/Play toggle did not freeze and resume: ${JSON.stringify({ paused: tour.paused, resumed: tour.resumed })}`)
    if (tour.chapter.current !== "true" || tour.chapter.opacity !== "1" || !tour.chapter.decoded || chapterSec < 14 || tour.chapter.state !== "playing") fail(name, `clicking the Built-in Player stop did not jump the tour: ${JSON.stringify(tour.chapter)}`)
    if (tour.restarted.current !== "true" || tour.restarted.opacity !== "1" || tour.restarted.state !== "playing" || !/^0:0[01]\s*\/\s*0:17$/.test(tour.restarted.clock)) fail(name, `Restart did not reset the tour to 0:00: ${JSON.stringify(tour.restarted)}`)
    if (tour.before.caption.join() !== "tour" || tour.captionOnHome.join() !== "home") fail(name, `stage caption did not follow the tab: ${JSON.stringify(tour)}`)
    if (!tour.pausedWhenHidden || !tour.actionsHiddenOnHome || !tour.toggleHiddenOnHome || !tour.restartHiddenOnHome || !tour.timeHiddenOnHome || !tour.railHiddenOnHome) fail(name, `leaving the tour tab did not pause it and hide its controls: ${JSON.stringify(tour)}`)

    step(`${name}: Living Library`)
    if (!metrics.mobile) await page.mouse("mouseMoved", 5, 5)
    await scrollTo(".living-rail", "center")
    result.spots = []
    const cycleState = () => page.evaluate(`({ active: document.querySelector("[data-living]").dataset.spot, cycling: document.querySelector("[data-living]").hasAttribute("data-cycling") })`)
    const spotState = (spot) => page.evaluate(`({
      spot: ${JSON.stringify(spot)},
      active: document.querySelector("[data-living]").dataset.spot,
      pressed: [...document.querySelectorAll("[data-spot-button]")].filter((button) => button.getAttribute("aria-pressed") === "true").map((button) => button.dataset.spotButton),
      lit: [...document.querySelectorAll(".spot")].filter((element) => getComputedStyle(element).opacity === "1" && element.getBoundingClientRect().width > 0).map((element) => element.className.replace("spot ", "")),
      reticle: document.querySelector(".spot-reticle")?.dataset.reticleSpot ?? "",
      loupe: [...document.querySelectorAll(".loupe img")].filter((image) => image.getBoundingClientRect().height > 0 && image.naturalWidth > 0).map((image) => image.className),
      pointer: getComputedStyle(document.querySelector('[data-spot-button="${spot}"]')).cursor,
    })`)
    const checkSpot = async (spot, how) => {
      const lit = metrics.mobile ? [] : [`spot-${spot}`]
      const settled = (state) => state.active === spot && state.pressed.join() === spot && state.lit.join() === lit.join() && state.reticle === spot && state.loupe.join() === `loupe-${spot}` && state.pointer === "pointer"
      let state = await spotState(spot)
      for (let attempt = 0; attempt < 8 && !settled(state); attempt++) {
        await sleep(200)
        state = await spotState(spot)
      }
      result.spots.push({ how, ...state })
      if (!settled(state)) fail(name, `${how} on ${spot} did not light its part of the screen: ${JSON.stringify(state)}`)
    }
    await checkSpot("arriving", "default")
    result.cycle = { start: await cycleState() }
    await sleep(CYCLE_MS + 900)
    result.cycle.later = await cycleState()
    if (!result.cycle.start.cycling || result.cycle.later.active !== "upgrade" || !result.cycle.later.cycling) fail(name, `the Living Library did not step through its spots on its own: ${JSON.stringify(result.cycle)}`)
    for (const spot of ["upgrade", "ghost", "queue", "arriving"]) {
      const point = await page.center(`[data-spot-button="${spot}"]`)
      if (metrics.mobile) {
        await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: point.x, y: point.y }] })
        await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      } else {
        await page.mouse("mouseMoved", point.x, point.y)
      }
      await sleep(350)
      await checkSpot(spot, metrics.mobile ? "tap" : "hover")
    }
    await page.evaluate(`document.querySelector('[data-spot-button="ghost"]').focus({ focusVisible: true })`)
    await sleep(600)
    await checkSpot("ghost", "focus")
    await page.evaluate(`document.querySelector('[data-spot-button="arriving"]').click(), document.activeElement.blur()`)
    if (!metrics.mobile) await page.mouse("mouseMoved", 5, 5)
    await sleep(CYCLE_MS + 900)
    result.cycle.afterClick = await cycleState()
    if (result.cycle.afterClick.active !== "arriving" || result.cycle.afterClick.cycling) fail(name, `the Living Library kept cycling after a click: ${JSON.stringify(result.cycle)}`)
    if (!metrics.mobile) {
      await page.mouse("mouseMoved", 5, 5)
      await scrollTo("#living .kicker")
      await page.evaluate("scrollBy(0, -24)")
      await sleep(500)
      await capture("desktop-living.png", metrics)
      await scrollTo("#companion .bento")
      await page.evaluate("scrollBy(0, -40)")
      await sleep(500)
      await capture("desktop-companion.png", metrics)
    }

    step(`${name}: playback`)
    await scrollTo("#player-builtin video", "center")
    await sleep(1500)
    result.player = await page.evaluate(`(() => {
      const video = document.querySelector("#player-builtin video")
      return { playing: !video.paused, controls: video.controls, time: video.currentTime }
    })()`)
    if (!result.player.playing) fail(name, `built-in player recording does not play in view: ${JSON.stringify(result.player)}`)
    await page.evaluate(`document.getElementById("player-tab-external").click()`)
    await sleep(250)
    result.config = await page.evaluate(`[...document.querySelectorAll(".config td:nth-child(2)")].map((cell) => ({ text: cell.textContent, display: getComputedStyle(cell).display, height: cell.getBoundingClientRect().height }))`)
    for (const cell of result.config) if (cell.display === "none" || cell.height === 0) fail(name, `External mpv row "${cell.text}" is hidden`)
    await page.evaluate(`document.getElementById("player-tab-builtin").click(), document.activeElement?.blur()`)
    if (!metrics.mobile) {
      await scrollTo("#playback .kicker")
      await page.evaluate("scrollBy(0, -24)")
      await sleep(1200)
      await capture("desktop-playback.png", metrics)
      await scrollTo("#browsing .kicker")
      await page.evaluate("scrollBy(0, -24)")
      await sleep(1500)
      await capture("desktop-speed.png", metrics)
      await scrollTo("#desktop .kicker")
      await page.evaluate("scrollBy(0, -24)")
      await sleep(500)
      await capture("desktop-desktop.png", metrics)
    }

    step(`${name}: accent and lightbox`)
    await scrollTo("#browsing .swatches", "center")
    result.accent = await page.evaluate(`(async () => {
      const primary = () => getComputedStyle(document.documentElement).getPropertyValue("--primary").trim()
      const canvasWavesBefore = Number(document.querySelector(".cinema-canvas")?.dataset.waveCount ?? 0)
      const domWavesBefore = Number(document.querySelector(".accent-wave")?.dataset.waveCount ?? 0)
      const visible = !document.querySelector("[data-swatches]").hidden
      document.querySelector('.swatches [data-accent-choice="amber"]').click()
      await new Promise((resolve) => setTimeout(resolve, 100))
      const amber = { primary: primary(), pressed: [...document.querySelectorAll('[data-accent-choice="amber"]')].map((button) => button.getAttribute("aria-pressed")), stored: localStorage.getItem("mf-accent") }
      const dots = getComputedStyle(document.querySelector(".dots")).display !== "none"
      if (dots) document.querySelector('.dots [data-accent-choice="violet"]').click()
      const violet = primary()
      document.querySelector('.swatches [data-accent-choice="signal"]').click()
      const canvasWavesAfter = Number(document.querySelector(".cinema-canvas")?.dataset.waveCount ?? 0)
      const domWavesAfter = Number(document.querySelector(".accent-wave")?.dataset.waveCount ?? 0)
      return { visible, amber, dots, violet, after: primary(), canvasWaves: canvasWavesAfter - canvasWavesBefore, domWaves: domWavesAfter - domWavesBefore }
    })()`)
    const accent = result.accent
    if (!accent.visible || accent.amber.primary !== "#ffbd4a" || accent.amber.pressed.some((value) => value !== "true") || accent.amber.stored !== "amber" || accent.after !== "#2bff88" || (accent.dots && accent.violet !== "#b69cff") || accent.canvasWaves < 2 || accent.domWaves < 2) fail(name, `accent swatches did not recolor the page with a color-wave: ${JSON.stringify(accent)}`)

    await scrollTo("#screens .shots", "center")
    const shotCount = await page.evaluate(`document.querySelectorAll("a[data-shot]").length`)
    const firstShot = await page.center("#screens a[data-shot]")
    await page.mouse("mouseMoved", firstShot.x, firstShot.y)
    await page.mouse("mousePressed", firstShot.x, firstShot.y)
    await page.mouse("mouseReleased", firstShot.x, firstShot.y)
    await sleep(700)
    const lightboxState = () => page.evaluate(`(async () => {
      const lightbox = document.querySelector("[data-lightbox]")
      const image = lightbox.querySelector("[data-lightbox-image]")
      await image.decode().catch(() => {})
      const caption = lightbox.querySelector("[data-lightbox-caption]")
      return { open: lightbox.open, src: image.getAttribute("src"), width: image.naturalWidth, count: lightbox.querySelector("[data-lightbox-count]").textContent, caption: caption.textContent, captionFont: getComputedStyle(caption).fontFamily, focused: document.activeElement.tagName + (document.activeElement.dataset.shot !== undefined ? "[data-shot]" : "") }
    })()`)
    const lightbox = { opened: await lightboxState() }
    await key("ArrowRight", 39)
    lightbox.next = await lightboxState()
    await page.evaluate(`document.querySelector("[data-lightbox-prev]").click()`)
    await sleep(250)
    lightbox.previous = await lightboxState()
    await key("Escape", 27)
    await sleep(300)
    lightbox.closed = await lightboxState()
    result.lightbox = lightbox
    const pad = (value) => String(value).padStart(2, "0")
    const firstIndex = await page.evaluate(`[...document.querySelectorAll("a[data-shot]")].indexOf(document.querySelector("#screens a[data-shot]")) + 1`)
    if (!lightbox.opened.open || lightbox.opened.width < 1200 || lightbox.opened.count !== `${pad(firstIndex)} / ${pad(shotCount)}` || !lightbox.opened.caption || lightbox.opened.captionFont.includes("Mono")) fail(name, `lightbox did not open at full size with a readable caption: ${JSON.stringify(lightbox.opened)}`)
    if (lightbox.next.count !== `${pad(firstIndex + 1)} / ${pad(shotCount)}` || lightbox.next.src === lightbox.opened.src || lightbox.next.width === 0) fail(name, `ArrowRight did not step the lightbox: ${JSON.stringify(lightbox.next)}`)
    if (lightbox.previous.src !== lightbox.opened.src) fail(name, `the previous button did not step back: ${JSON.stringify(lightbox.previous)}`)
    if (lightbox.closed.open || lightbox.closed.focused !== "A[data-shot]") fail(name, `Esc did not close the lightbox and return focus: ${JSON.stringify(lightbox.closed)}`)

    if (!metrics.mobile) {
      await page.evaluate("document.activeElement?.blur()")
      await scrollTo("#download .kicker")
      await page.evaluate("scrollBy(0, -40)")
      await sleep(400)
      await capture("desktop-download.png", metrics)
    }

    await page.evaluate("document.activeElement?.blur(), scrollTo(0, 0)")
    await sleep(900)
    result.csp = await page.evaluate("window.__cspViolations")
    if (result.csp.length) fail(name, `CSP violations: ${result.csp.join("; ")}`)
    result.screenshot = await capture(`${name}-full.png`, metrics, true)
    for (const problem of problems) fail(name, problem)
    report.viewports[name] = { ...metrics, ...result }
  }
  step("reduced motion")
  problems.length = 0
  await page.send("Emulation.setDeviceMetricsOverride", viewports.desktop)
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: false })
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
  await navigate(siteUrl)
  await sleep(600)
  await page.evaluate(`document.querySelector("#living").scrollIntoView({ behavior: "instant" })`)
  await sleep(CYCLE_MS + 900)
  const livingReduced = await page.evaluate(`({ active: document.querySelector("[data-living]").dataset.spot, cycling: document.querySelector("[data-living]").hasAttribute("data-cycling") })`)
  await page.evaluate(`document.querySelector("#playback").scrollIntoView({ behavior: "instant" })`)
  await sleep(1200)
  report.reducedMotion = await page.evaluate(`(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const canvas = document.querySelector(".cinema-canvas")
    const bar = document.querySelector("[data-seekbar]")
    const framesBefore = Number(canvas?.dataset.backdropFrames ?? -1)
    const seekBefore = bar?.dataset.seekProgress ?? ""
    await wait(600)
    document.getElementById("stage-tab-tour")?.click()
    await wait(650)
    const livingReducedCurrent = document.querySelector('[data-tour-chapter="living"]')?.getAttribute("aria-current")
    const tourRailVisible = !document.querySelector("[data-tour-rail]")?.hidden
    const tourActionsHidden = Boolean(document.querySelector("[data-tour-actions]")?.hidden)
    document.querySelector('[data-tour-chapter="player"]')?.click()
    await wait(250)
    const playerSlide = document.querySelector('[data-tour-slide="player"]')
    const tourReduced = {
      stayedOnFirst: livingReducedCurrent === "true",
      railVisible: tourRailVisible,
      actionsHidden: tourActionsHidden,
      playerOpacity: playerSlide ? getComputedStyle(playerSlide).opacity : "0",
      playerCurrent: document.querySelector('[data-tour-chapter="player"]')?.getAttribute("aria-current"),
      playerTransform: playerSlide ? getComputedStyle(playerSlide).transform : "",
    }
    document.getElementById("stage-tab-home")?.click()
    await wait(150)
    return {
      running: document.getAnimations().filter((animation) => animation instanceof CSSAnimation && animation.timeline instanceof DocumentTimeline && animation.playState === "running").map((animation) => animation.animationName),
      motionClass: document.documentElement.classList.contains("motion"),
      canvasState: canvas?.dataset.backdropState ?? "",
      canvasFrames: [framesBefore, Number(canvas?.dataset.backdropFrames ?? -1)],
      seekFrozen: seekBefore === (bar?.dataset.seekProgress ?? ""),
      tourReduced,
      videos: [...document.querySelectorAll("video[data-loop]")].map((video) => ({ paused: video.paused, controls: video.controls })),
      toggles: [...document.querySelectorAll("[data-video-toggle]")].map((toggle) => toggle.hidden),
      hiddenReveals: [...document.querySelectorAll(".reveal")].filter((element) => getComputedStyle(element).opacity !== "1").length,
      escapedControls: [...document.querySelectorAll("video[controls]")].filter((video) => { const own = video.getBoundingClientRect(); const box = video.parentElement.getBoundingClientRect(); return own.width > box.width + 1 || own.height > box.height + 1 || own.right > box.right + 1 || own.bottom > box.bottom + 1 }).map((video) => video.currentSrc || video.querySelector("source").getAttribute("src")),
    }
  })()`)
  const reduced = report.reducedMotion
  reduced.living = livingReduced
  if (reduced.running.length) fail("reduced-motion", `animations still run: ${[...new Set(reduced.running)].join(", ")}`)
  if (reduced.canvasState !== "static" || reduced.canvasFrames[0] !== 0 || reduced.canvasFrames[1] !== 0) fail("reduced-motion", `the interactive canvas did not stay static under reduced motion: ${JSON.stringify(reduced)}`)
  if (!reduced.seekFrozen) fail("reduced-motion", `the seek bar kept advancing under reduced motion`)
  if (!reduced.tourReduced.stayedOnFirst || !reduced.tourReduced.railVisible || !reduced.tourReduced.actionsHidden || reduced.tourReduced.playerOpacity !== "1" || reduced.tourReduced.playerCurrent !== "true" || reduced.tourReduced.playerTransform !== "none") fail("reduced-motion", `the Tour rail did not switch stops quietly under reduced motion: ${JSON.stringify(reduced.tourReduced)}`)
  if (livingReduced.cycling || livingReduced.active !== "arriving") fail("reduced-motion", `the Living Library cycles under reduced motion: ${JSON.stringify(livingReduced)}`)
  if (reduced.motionClass || reduced.hiddenReveals || reduced.videos.some((video) => !video.paused || !video.controls) || reduced.toggles.some((hidden) => !hidden)) fail("reduced-motion", JSON.stringify(reduced))
  if (reduced.escapedControls.length) fail("reduced-motion", `videos with controls are scaled past their frame: ${reduced.escapedControls.join(", ")}`)
  for (const problem of problems) fail("reduced-motion", problem)
  await page.send("Emulation.setEmulatedMedia", { features: [] })

  step("no script")
  problems.length = 0
  await page.send("Emulation.setScriptExecutionDisabled", { value: true })
  await navigate(siteUrl)
  await sleep(600)
  report.noScript = await page.evaluate(`({
    panels: [...document.querySelectorAll("[role=tabpanel]")].map((panel) => ({ id: panel.id, height: Math.round(panel.getBoundingClientRect().height) })),
    tablists: [...document.querySelectorAll("[role=tablist]")].map((list) => getComputedStyle(list).display),
    brokenImages: [...document.images].filter((image) => image.complete && image.currentSrc && image.naturalWidth === 0).map((image) => image.currentSrc),
    videosWithControls: [...document.querySelectorAll("video")].every((video) => video.hasAttribute("controls")),
    overflow: document.documentElement.scrollWidth - innerWidth,
    escapedControls: [...document.querySelectorAll("video[controls]")].filter((video) => { const own = video.getBoundingClientRect(); const box = video.parentElement.getBoundingClientRect(); return own.width > box.width + 1 || own.height > box.height + 1 || own.right > box.right + 1 || own.bottom > box.bottom + 1 }).map((video) => video.currentSrc || video.querySelector("source").getAttribute("src")),
  })`)
  const noScript = report.noScript
  if (noScript.panels.some((panel) => panel.height < 100)) fail("no-script", `panels hidden without JavaScript: ${JSON.stringify(noScript.panels)}`)
  if (noScript.tablists.some((display) => display !== "none")) fail("no-script", "tab lists still show without JavaScript")
  if (noScript.brokenImages.length) fail("no-script", `broken images without JavaScript: ${noScript.brokenImages.join(", ")}`)
  if (!noScript.videosWithControls) fail("no-script", "a video has no controls without JavaScript")
  if (noScript.overflow > 1) fail("no-script", `page overflows horizontally by ${noScript.overflow}px`)
  if (noScript.escapedControls.length) fail("no-script", `videos with controls are scaled past their frame: ${noScript.escapedControls.join(", ")}`)
  for (const problem of problems) fail("no-script", problem)
  await page.send("Emulation.setScriptExecutionDisabled", { value: false })
  if (releaseRequests === 0) fail("release", "the page never asked GitHub for the latest release")

  const manifestResponse = await fetch(`${siteUrl}companion/manifest.json`)
  const manifestText = await manifestResponse.text()
  let manifest = null
  try {
    manifest = JSON.parse(manifestText)
  } catch (error) {
    report.failures.push(`companion manifest is not JSON: ${error.message}`)
  }
  const manifestIssues = manifest === null ? [] : manifestProblems(manifest)
  for (const issue of manifestIssues) report.failures.push(`companion manifest: ${issue}`)
  const contentType = manifestResponse.headers.get("content-type") ?? ""
  if (manifestResponse.status !== 200 || !contentType.startsWith("application/json")) report.failures.push(`companion manifest answered ${manifestResponse.status} ${contentType}`)
  report.companionManifest = {
    status: manifestResponse.status,
    contentType,
    plugins: Array.isArray(manifest) ? manifest.length : null,
    versions: Array.isArray(manifest) ? manifest.flatMap((plugin) => (Array.isArray(plugin?.versions) ? plugin.versions.map((entry) => entry?.version) : [])) : null,
    problems: manifestIssues,
  }

  await page.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: siteUrl.replace(/\/$/, "") })
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true })
  step("Companion guide")
  report.companionPage = {}
  for (const [name, metrics] of Object.entries(viewports)) {
    problems.length = 0
    await page.send("Emulation.setDeviceMetricsOverride", metrics)
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: metrics.mobile })
    await navigate(`${siteUrl}companion/`)
    await sleep(400)
    await page.evaluate(`localStorage.setItem("mf-accent", "cobalt")`)
    await navigate(`${siteUrl}companion/`)
    await sleep(750)
    const guide = await page.evaluate(`(async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const accent = { value: document.documentElement.dataset.accent, pressed: document.querySelector('[data-accent-choice="cobalt"]').getAttribute("aria-pressed") }
      localStorage.removeItem("mf-accent")
      await document.fonts.ready
      const canvas = document.querySelector(".cinema-canvas")
      const framesBefore = Number(canvas?.dataset.backdropFrames ?? 0)
      const button = document.querySelector("[data-copy]")
      const visible = !!button && !button.hidden && getComputedStyle(button).display !== "none"
      button?.click()
      await wait(350)
      const framesAfter = Number(canvas?.dataset.backdropFrames ?? 0)
      const copied = await navigator.clipboard.readText().catch((error) => "error: " + error)
      return {
        title: document.title,
        heading: document.querySelector("h1")?.textContent.trim(),
        steps: [...document.querySelectorAll(".install-step h2")].map((heading) => heading.textContent.trim()),
        hiddenSteps: [...document.querySelectorAll(".install-step")].filter((step) => parseFloat(getComputedStyle(step).opacity) < 0.99).length,
        canvas: { state: canvas?.dataset.backdropState ?? "", delta: framesAfter - framesBefore },
        url: document.querySelector("[data-copy-source]")?.textContent.trim(),
        requires: document.querySelector(".install-requires")?.textContent.replace(/\\s+/g, " ").trim(),
        copyVisible: visible,
        copyLabel: document.querySelector("[data-copy-label]")?.textContent,
        copied,
        accent,
        backLink: document.querySelector(".back-link")?.getAttribute("href"),
        clippedHeader: [...document.querySelectorAll(".chrome-row > *, .chrome-actions > *")].filter((element) => { const rect = element.getBoundingClientRect(); return rect.width > 0 && (rect.right > innerWidth || rect.left < 0 || rect.height > 44) }).map((element) => element.className || element.tagName),
        text: document.body.textContent.replace(/\\s+/g, " "),
        fonts: [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replaceAll('"', "")),
        overflow: document.documentElement.scrollWidth - innerWidth,
        csp: window.__cspViolations,
        brokenImages: [...document.images].filter((image) => image.complete && image.naturalWidth === 0).map((image) => image.currentSrc),
      }
    })()`)
    if (guide.url !== REPOSITORY_URL) fail(`companion-${name}`, `repository URL is ${guide.url}`)
    if (guide.steps.length !== 3 || guide.hiddenSteps > 0) fail(`companion-${name}`, `the guide steps are missing or hidden: ${JSON.stringify({ steps: guide.steps, hiddenSteps: guide.hiddenSteps })}`)
    if (guide.canvas.state !== "running" || guide.canvas.delta < 2) fail(`companion-${name}`, `the companion backdrop canvas is not animating: ${JSON.stringify(guide.canvas)}`)
    if (!guide.requires?.includes("Jellyfin 12.0.0 or newer")) fail(`companion-${name}`, `the guide does not state the Jellyfin 12.0.0 minimum: ${guide.requires}`)
    if (!guide.copyVisible) fail(`companion-${name}`, "copy button is hidden")
    if (guide.copied !== REPOSITORY_URL || guide.copyLabel !== "Copied") fail(`companion-${name}`, `copy button put ${JSON.stringify(guide.copied)} on the clipboard (label ${guide.copyLabel})`)
    if (guide.accent.value !== "cobalt" || guide.accent.pressed !== "true") fail(`companion-${name}`, `the guide did not keep the chosen accent: ${JSON.stringify(guide.accent)}`)
    if (guide.clippedHeader.length) fail(`companion-${name}`, `header items run off the screen or wrap: ${guide.clippedHeader.join(", ")}`)
    if (guide.backLink !== "/") fail(`companion-${name}`, `the guide has no link back to the overview`)
    if (!guide.text.includes("Jellyfin 12.0")) fail(`companion-${name}`, "the guide never says Jellyfin 12.0")
    if (!guide.fonts.includes("Space Grotesk Variable") || !guide.fonts.includes("Inter Variable")) fail(`companion-${name}`, `fonts did not load: ${guide.fonts.join(", ")}`)
    delete guide.text
    if (guide.overflow > 1) fail(`companion-${name}`, `page overflows horizontally by ${guide.overflow}px`)
    if (guide.csp.length) fail(`companion-${name}`, `CSP violations: ${guide.csp.join("; ")}`)
    if (guide.brokenImages.length) fail(`companion-${name}`, `images failed: ${guide.brokenImages.join(", ")}`)
    for (const problem of problems) fail(`companion-${name}`, problem)
    report.companionPage[name] = { ...guide, screenshot: await capture(`companion-${name}.png`, metrics, true) }
  }

  report.notFound = [...new Set(requests.filter((entry) => entry.status === 404).map((entry) => entry.path))]
  for (const missing of report.notFound) report.failures.push(`404: ${missing}`)
} finally {
  page?.close()
  browser.kill()
  server.close()
  await sleep(500)
  await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
}

await mkdir(outDir, { recursive: true })
await writeFile(path.join(outDir, "report.json"), JSON.stringify(report, null, 2))
console.log(`report: ${path.join(outDir, "report.json")}`)
if (report.failures.length) {
  console.error(report.failures.map((failure) => `  ✗ ${failure}`).join("\n"))
  process.exitCode = 1
} else {
  console.log(`  ✓ desktop, mobile, reduced motion, no-script and the Companion guide passed (${report.screenshots.length} screenshots)`)
}
