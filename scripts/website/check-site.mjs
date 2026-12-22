import { createServer } from "node:http"
import { readFile, stat, mkdir, writeFile, rm } from "node:fs/promises"
import { existsSync } from "node:fs"
import { spawn } from "node:child_process"
import { tmpdir } from "node:os"
import path from "node:path"
import { connect, sleep } from "./cdp.mjs"
import { checkIntro, introState } from "./check-intro.mjs"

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
const SECTION_ORDER = ["top", "requests", "living", "releases", "franchises", "ratings", "browsing", "playback", "look", "screens", "companion", "download", "details"]
const NAV_SECTIONS = ["requests", "living", "playback", "companion", "details"]
const MAX_WORDS = 300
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
  const introSeen = await page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `if (location.protocol.startsWith("http")) localStorage.setItem("mf-intro", "seen")`,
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
      const video = document.getElementById("intro-video")
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      for (let i = 0; i < 30 && (video.readyState < 2 || video.paused || video.videoWidth === 0); i++) await wait(150)
      const rect = video.getBoundingClientRect()
      const visibleBottom = Math.min(rect.bottom, innerHeight) - 4
      const points = []
      for (const fx of [0.05, 0.5, 0.95]) for (const fy of [0.1, 0.5, 0.9]) {
        const y = rect.top + 4 + (visibleBottom - rect.top - 4) * fy
        if (y > rect.top && y < innerHeight) points.push([rect.left + rect.width * fx, y])
      }
      const occluded = points.filter(([x, y]) => document.elementFromPoint(x, y) !== video).map(([x, y]) => { const hit = document.elementFromPoint(x, y); return hit ? hit.tagName + "." + hit.className : "none" })
      const primary = document.querySelector("[data-download-primary]")
      return {
        title: document.title,
        headline: document.querySelector("h1").textContent.trim(),
        lede: document.querySelector(".hero-lede").textContent.trim(),
        stageTop: Math.round(rect.top),
        stageWidth: Math.round(rect.width),
        ratio: Math.round((rect.width / Math.max(1, rect.height)) * 100) / 100,
        video: {
          src: video.currentSrc,
          width: video.videoWidth,
          height: video.videoHeight,
          readyState: video.readyState,
          paused: video.paused,
          controls: video.controls,
        },
        occluded,
        fonts: [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replaceAll('"', "")),
        cta: { label: primary.querySelector("[data-download-label]").textContent, href: primary.getAttribute("href"), version: primary.querySelector("[data-release-version]").textContent },
      }
    })()`)
    const hero = result.hero
    if (!metrics.mobile && hero.stageTop > 400) fail(name, `hero video starts at ${hero.stageTop}px on a ${metrics.height}px viewport`)
    if (metrics.mobile && hero.stageTop > metrics.height * 0.6) fail(name, `hero video starts at ${hero.stageTop}px on a ${metrics.height}px phone`)
    if (!metrics.mobile && hero.stageWidth < metrics.width * 0.85) fail(name, `hero video is only ${hero.stageWidth}px wide`)
    if (Math.abs(hero.ratio - 1.6) > 0.03) fail(name, `hero video frame is ${hero.ratio}:1, not 16:10`)
    if (hero.video.width < 1280 || hero.video.readyState < 2 || hero.video.paused || hero.video.controls) fail(name, `hero intro video is not playing cleanly on load: ${JSON.stringify(hero.video)}`)
    if (/\bmpv\b/i.test(hero.title) || /\bmpv\b/i.test(hero.headline) || /\bmpv\b/i.test(hero.lede)) fail(name, `hero copy mentions mpv: ${JSON.stringify({ title: hero.title, headline: hero.headline, lede: hero.lede })}`)
    if (hero.occluded.length) fail(name, `hero video is covered by ${hero.occluded.join(", ")}`)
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
      words: [...document.querySelectorAll("main > section:not(#details)")].flatMap((section) => section.textContent.trim().split(/\\s+/)).length,
      openDetails: document.querySelectorAll("#details details[open]").length,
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
    if (pageState.words > MAX_WORDS) fail(name, `the page above the details has ${pageState.words} words, more than ${MAX_WORDS}`)
    if (pageState.openDetails) fail(name, `${pageState.openDetails} details start open`)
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
        seekToy: { introReady, ...afterSkip },
        topology,
        progress: { top, middle: progress() },
      }
    })()`)
    const motion = result.motion
    if (motion.backdrop < 3 || motion.seekDelta < 0.015) fail(name, `the backdrop or the seek bar is not moving: ${JSON.stringify(motion)}`)
    if (motion.canvas.state !== "running" || motion.canvas.delta < 3 || !motion.canvas.painted || motion.canvas.width === 0) fail(name, `the interactive canvas backdrop did not render across frames: ${JSON.stringify(motion.canvas)}`)
    if (!motion.seekToy.introReady || motion.seekToy.progress < 0.22 || motion.seekToy.count < 1 || !motion.seekToy.toast.includes("2:10")) fail(name, `the playable segment-skip demo did not respond: ${JSON.stringify(motion.seekToy)}`)
    if (motion.topology.service !== "mdblist" || motion.topology.bursts < 2) fail(name, `the Companion topology did not launch packet bursts: ${JSON.stringify(motion.topology)}`)
    if (!(motion.progress.top < 0.02) || Math.abs(motion.progress.middle - 0.5) > 0.05) fail(name, `the reading progress line does not follow the scroll: ${JSON.stringify(motion.progress)}`)

    step(`${name}: navigation tracking`)
    result.tracking = []
    for (const id of SECTION_ORDER.slice(1)) {
      await scrollTo(`#${id}`)
      await page.evaluate("scrollBy(0, 40)")
      await sleep(550)
      const state = await page.evaluate(`({
        current: [...document.querySelectorAll(".chrome [aria-current]")].map((element) => element.getAttribute("href") + "=" + element.getAttribute("aria-current")),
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
      if (state.current.join() !== (NAV_SECTIONS.includes(id) || id === "download" ? `#${id}=location` : "")) fail(name, `scrolled to #${id}, the header marks ${JSON.stringify(state.current)}`)
      const linked = NAV_SECTIONS.includes(id)
      if (state.ink && (linked ? state.ink.opacity !== "1" || Math.abs(state.ink.dx) > 1 || Math.abs(state.ink.dw) > 1 : state.ink.opacity !== "0")) fail(name, `the nav underline did not slide to #${id}: ${JSON.stringify(state.ink)}`)
    }

    step(`${name}: hero intro video motion and chapters`)
    await page.evaluate(`(() => {
      const video = document.getElementById("intro-video")
      const rect = video.getBoundingClientRect()
      scrollTo({ top: Math.round(rect.top + scrollY + rect.height * 0.72), behavior: "instant" })
    })()`)
    await sleep(350)
    const partialScrollPlaying = await page.evaluate(`(() => {
      const video = document.getElementById("intro-video")
      return Boolean(video && !video.paused)
    })()`)
    await page.evaluate(`document.querySelector(".frame-hero").scrollIntoView({ block: "center", behavior: "instant" })`)
    await sleep(350)
    result.intro = await page.evaluate(`(async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const video = document.getElementById("intro-video")
      const toggle = document.querySelector("[data-tour-toggle]")
      const restart = document.querySelector("[data-tour-restart]")
      const actions = document.querySelector("[data-tour-actions]")
      const timeEl = document.querySelector("[data-tour-time]")
      const rail = document.querySelector("[data-tour-rail]")
      const canvas = document.createElement("canvas")
      canvas.width = 96
      canvas.height = 60
      const ctx = canvas.getContext("2d", { willReadFrequently: true })
      const pixelHash = () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
        let nonZero = 0
        let hash = 2166136261
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2]
          if (r || g || b) nonZero++
          hash = Math.imul(hash ^ ((r << 16) | (g << 8) | b), 16777619) >>> 0
        }
        return nonZero === 0 ? "blank" : hash.toString(16)
      }
      restart?.click()
      await wait(300)
      const timeA = video.currentTime
      const framesA = video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0
      const hashA = pixelHash()
      await wait(1100)
      const timeB = video.currentTime
      const framesB = video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0
      const hashB = pixelHash()
      const playback = {
        timeA: Math.round(timeA * 100) / 100,
        timeB: Math.round(timeB * 100) / 100,
        framesA,
        framesB,
        hashA,
        hashB,
        state: timeEl?.dataset.tourState ?? "",
        clock: timeEl?.textContent.trim() ?? "",
        controlsVisible: !actions?.hidden && !timeEl?.hidden && !restart?.hidden && !toggle?.hidden && !rail?.hidden,
        overflow: document.documentElement.scrollWidth - innerWidth,
      }
      toggle?.click()
      await wait(180)
      const pauseA = video.currentTime
      await wait(550)
      const pauseB = video.currentTime
      const paused = {
        paused: video.paused,
        state: timeEl?.dataset.tourState ?? "",
        toggle: toggle?.textContent.trim() ?? "",
        frozen: Math.abs(pauseB - pauseA) < 0.05,
      }
      toggle?.click()
      await wait(650)
      const resumed = {
        paused: video.paused,
        state: timeEl?.dataset.tourState ?? "",
        toggle: toggle?.textContent.trim() ?? "",
        advanced: video.currentTime > pauseB + 0.25,
      }
      const ch3Btn = document.querySelector('[data-tour-chapter="discover"]')
      ch3Btn?.click()
      for (let i = 0; i < 15 && (video.seeking || video.currentTime < Number(ch3Btn?.dataset.start ?? 0) - 0.5); i++) await wait(100)
      await wait(250)
      const ch3 = {
        currentTime: Math.round(video.currentTime * 100) / 100,
        start: Number(ch3Btn?.dataset.start ?? 0),
        end: Number(ch3Btn?.dataset.end ?? 0),
        current: ch3Btn?.getAttribute("aria-current"),
        clock: timeEl?.textContent.trim() ?? "",
      }
      return { playback, paused, resumed, ch3 }
    })()`)
    result.intro.partialScrollPlaying = partialScrollPlaying
    if (!metrics.mobile) {
      await page.evaluate(`document.querySelector(".frame-hero").scrollIntoView({ block: "end", behavior: "instant" }), scrollBy(0, 20)`)
      await sleep(300)
      await capture("desktop-intro-chapter.png", metrics)
    }
    const introTail = await page.evaluate(`(async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const video = document.getElementById("intro-video")
      const timeEl = document.querySelector("[data-tour-time]")
      const ch5Btn = document.querySelector('[data-tour-chapter="search"]')
      ch5Btn?.click()
      for (let i = 0; i < 15 && (video.seeking || video.currentTime < Number(ch5Btn?.dataset.start ?? 0) - 0.5); i++) await wait(100)
      await wait(200)
      const ch5 = {
        currentTime: Math.round(video.currentTime * 100) / 100,
        start: Number(ch5Btn?.dataset.start ?? 0),
        current: ch5Btn?.getAttribute("aria-current"),
      }
      document.querySelector("[data-tour-restart]")?.click()
      await wait(400)
      const restarted = {
        currentTime: Math.round(video.currentTime * 100) / 100,
        paused: video.paused,
        state: timeEl?.dataset.tourState ?? "",
        firstCurrent: document.querySelector('[data-tour-chapter="home"]')?.getAttribute("aria-current"),
      }
      return { ch5, restarted }
    })()`)
    Object.assign(result.intro, introTail)
    const intro = result.intro
    if (!intro.partialScrollPlaying) fail(name, "hero intro video paused while still partially in view")
    if (!intro.playback.controlsVisible || intro.playback.state !== "playing" || !/^\d+:\d{2}\s*\/\s*\d+:\d{2}$/.test(intro.playback.clock)) fail(name, `hero intro controls or clock did not update: ${JSON.stringify(intro.playback)}`)
    if (!(intro.playback.timeB > intro.playback.timeA + 0.35) || intro.playback.hashA === "blank" || intro.playback.hashB === "blank" || intro.playback.hashA === intro.playback.hashB || (intro.playback.framesA > 0 && intro.playback.framesB <= intro.playback.framesA)) fail(name, `hero intro video pixels or time did not advance: ${JSON.stringify(intro.playback)}`)
    if (intro.playback.overflow > 1) fail(name, `intro chapter rail overflowed horizontally by ${intro.playback.overflow}px`)
    if (!intro.paused.paused || intro.paused.state !== "paused" || intro.paused.toggle !== "Play" || !intro.paused.frozen || intro.resumed.paused || intro.resumed.state !== "playing" || intro.resumed.toggle !== "Pause" || !intro.resumed.advanced) fail(name, `intro Pause/Play toggle did not freeze and resume: ${JSON.stringify({ paused: intro.paused, resumed: intro.resumed })}`)
    if (intro.ch3.current !== "true" || intro.ch3.currentTime < intro.ch3.start - 0.35 || intro.ch3.currentTime > intro.ch3.end + 0.5) fail(name, `clicking Chapter 3 (Discover & Requests) did not seek cleanly: ${JSON.stringify(intro.ch3)}`)
    if (intro.ch5.current !== "true" || intro.ch5.currentTime < intro.ch5.start - 0.35) fail(name, `clicking Chapter 5 (Instant Search) did not seek cleanly: ${JSON.stringify(intro.ch5)}`)
    if (intro.restarted.paused || intro.restarted.state !== "playing" || intro.restarted.currentTime >= 1.0 || intro.restarted.firstCurrent !== "true") fail(name, `Restart did not reset intro video to 0:00: ${JSON.stringify(intro.restarted)}`)

    step(`${name}: pictures that move and respond`)
    const sceneState = (id) => page.evaluate(`(() => { const style = getComputedStyle(document.getElementById(${JSON.stringify(id)})); return { p: Number(style.getPropertyValue("--p")), entered: Number(style.getPropertyValue("--in")) } })()`)
    if (!metrics.mobile) await page.mouse("mouseMoved", 5, 5)
    await page.evaluate(`(() => { const top = document.getElementById("living").getBoundingClientRect().top + scrollY; scrollTo({ top: top - innerHeight * 0.8, behavior: "instant" }) })()`)
    await sleep(900)
    const arriving = await sceneState("living")
    await scrollTo("#living .screen", "center")
    await sleep(900)
    const arrived = await sceneState("living")
    if (!(arriving.p < arrived.p) || !(arriving.entered < 0.8) || arrived.entered < 0.95) fail(name, `the Living Library picture does not follow the scroll: ${JSON.stringify({ arriving, arrived })}`)

    await scrollTo("#requests .wall-row:nth-child(2)", "center")
    await sleep(400)
    const wall = await page.evaluate(`(async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const posters = [...document.querySelectorAll("[data-wall] [data-request]")]
      for (let i = 0; i < 40 && !posters.some((poster) => poster.dataset.state); i++) await wait(100)
      const demo = posters.filter((poster) => poster.dataset.state).length
      const rects = posters.map((poster) => ({ poster, rect: poster.getBoundingClientRect() }))
      const free = rects.find(({ poster, rect }) => !poster.dataset.state && rect.left > 20 && rect.right < innerWidth - 20 && rect.top > 80 && rect.bottom < innerHeight - 20)
      free.poster.dataset.check = "picked"
      const x = free.rect.left + free.rect.width / 2, y = free.rect.top + free.rect.height / 2
      return { demo, unnamed: posters.filter((poster) => !poster.getAttribute("aria-label")).length, tabStops: posters.filter((poster) => poster.tabIndex === 0).length, hit: document.elementFromPoint(x, y) === free.poster, x, y }
    })()`)
    if (metrics.mobile) {
      await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: wall.x, y: wall.y }] })
      await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    } else {
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await page.mouse(type, wall.x, wall.y)
    }
    await sleep(200)
    const picked = () => page.evaluate(`document.querySelector('[data-check="picked"]').dataset.state ?? ""`)
    wall.loading = await picked()
    await sleep(2000)
    wall.ready = await picked()
    result.wall = wall
    if (!wall.demo || wall.unnamed || wall.tabStops !== 1 || !wall.hit || wall.loading !== "loading" || wall.ready !== "ready") fail(name, `clicking a poster does not request it: ${JSON.stringify(wall)}`)

    await scrollTo("#franchises [data-missing]", "center")
    await sleep(700)
    result.franchise = await page.evaluate(`(async () => {
      const missing = document.querySelector("#franchises [data-missing]")
      const owned = document.querySelector("[data-fan-owned]")
      const before = owned.textContent
      missing.click()
      for (let i = 0; i < 40 && missing.dataset.state !== "ready"; i++) await new Promise((resolve) => setTimeout(resolve, 100))
      return { before, after: owned.textContent }
    })()`)
    if (result.franchise.before !== "2" || result.franchise.after !== "3") fail(name, `the missing film does not complete the set: ${JSON.stringify(result.franchise)}`)

    await scrollTo("#ratings .scores", "center")
    await sleep(2000)
    result.scores = await page.evaluate(`[...document.querySelectorAll("[data-scores] [data-count]")].map((score) => [score.textContent, score.dataset.count])`)
    if (!result.scores.length || result.scores.some(([shown, value]) => shown !== value)) fail(name, `the rating scores do not settle on their values: ${JSON.stringify(result.scores)}`)

    for (const id of ["search-video", "player-video"]) {
      await scrollTo(`#${id}`, "center")
      await sleep(1300)
      const video = await page.evaluate(`(async () => {
        const video = document.getElementById("${id}")
        const toggle = document.querySelector('[data-video="${id}"]')
        const playing = !video.paused && video.currentTime > 0 && !video.controls
        toggle.click()
        await new Promise((resolve) => setTimeout(resolve, 150))
        const paused = video.paused && toggle.getAttribute("aria-label") === "Play the recording"
        toggle.click()
        await new Promise((resolve) => setTimeout(resolve, 150))
        return { playing, paused, resumed: !video.paused }
      })()`)
      result[id] = video
      if (!video.playing || !video.paused || !video.resumed) fail(name, `${id} does not play in view and follow its button: ${JSON.stringify(video)}`)
    }

    await page.evaluate(`location.hash = "#details-playback"`)
    await sleep(1200)
    result.details = await page.evaluate(`(() => { const details = document.getElementById("details-playback"); const rect = details.getBoundingClientRect(); return { open: details.open, top: Math.round(rect.top), text: details.textContent.includes("Ask me") } })()`)
    if (!result.details.open || result.details.top < 0 || result.details.top > metrics.height / 2 || !result.details.text) fail(name, `a link to the playback details does not open them: ${JSON.stringify(result.details)}`)
    await navigate(siteUrl)
    await sleep(700)
    if (!metrics.mobile) {
      for (const [id, file] of [["requests", "requests"], ["living", "living"], ["ratings", "ratings"], ["playback", "playback"], ["companion", "companion"]]) {
        await scrollTo(`#${id}`)
        await sleep(1900)
        await capture(`desktop-${file}.png`, metrics)
      }
    }

    step(`${name}: accent and lightbox`)
    await scrollTo("#look .swatches", "center")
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

    await scrollTo("#screens .reel", "center")
    await sleep(900)
    const shotCount = await page.evaluate(`document.querySelectorAll("a[data-shot]").length`)
    const firstShot = await page.evaluate(`(() => {
      const shots = [...document.querySelectorAll("a[data-shot]")]
      for (const [index, shot] of shots.entries()) {
        const rect = shot.getBoundingClientRect()
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
        if (x > 0 && x < innerWidth && y > 80 && y < innerHeight && shot.contains(document.elementFromPoint(x, y))) return { x, y, index }
      }
    })()`)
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
    const firstIndex = firstShot.index + 1
    if (!lightbox.opened.open || lightbox.opened.width < 1200 || lightbox.opened.count !== `${pad(firstIndex)} / ${pad(shotCount)}` || !lightbox.opened.caption || lightbox.opened.captionFont.includes("Mono")) fail(name, `lightbox did not open at full size with a readable caption: ${JSON.stringify(lightbox.opened)}`)
    if (lightbox.next.count !== `${pad(firstIndex + 1)} / ${pad(shotCount)}` || lightbox.next.src === lightbox.opened.src || lightbox.next.width === 0) fail(name, `ArrowRight did not step the lightbox: ${JSON.stringify(lightbox.next)}`)
    if (lightbox.previous.src !== lightbox.opened.src) fail(name, `the previous button did not step back: ${JSON.stringify(lightbox.previous)}`)
    if (lightbox.closed.open || lightbox.closed.focused !== "A[data-shot]") fail(name, `Esc did not close the lightbox and return focus: ${JSON.stringify(lightbox.closed)}`)

    if (!metrics.mobile) {
      await page.evaluate("document.activeElement?.blur()")
      await scrollTo("#download")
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
  step("intro")
  await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: introSeen.identifier })
  report.intro = await checkIntro({ page, siteUrl, viewports, problems, fail, navigate, capture, key })

  step("reduced motion")
  problems.length = 0
  await page.send("Emulation.setDeviceMetricsOverride", viewports.desktop)
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: false })
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
  await navigate(siteUrl)
  const reducedIntro = await introState(page)
  if (reducedIntro.state || reducedIntro.overlay) fail("reduced-motion", `the intro plays under reduced motion: ${JSON.stringify(reducedIntro)}`)
  if (await page.evaluate(`getComputedStyle(document.querySelector("[data-intro-replay]")).display`) !== "none") fail("reduced-motion", "Replay intro is offered under reduced motion")
  await sleep(600)
  await page.evaluate(`document.querySelector("#living").scrollIntoView({ behavior: "instant" })`)
  await sleep(600)
  const still = await page.evaluate(`(() => {
    const poster = document.querySelector("[data-wall] [data-request]")
    const demo = document.querySelectorAll("[data-wall] [data-state]").length
    poster.click()
    return { inline: [...document.querySelectorAll("[data-scene]")].filter((scene) => scene.style.length).length, demo, clicked: poster.dataset.state ?? "" }
  })()`)
  await page.evaluate(`document.querySelector("#playback").scrollIntoView({ behavior: "instant" })`)
  await sleep(1200)
  report.reducedMotion = await page.evaluate(`(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const canvas = document.querySelector(".cinema-canvas")
    const bar = document.querySelector("[data-seekbar]")
    const framesBefore = Number(canvas?.dataset.backdropFrames ?? -1)
    const seekBefore = bar?.dataset.seekProgress ?? ""
    await wait(600)
    const video = document.getElementById("intro-video")
    for (let i = 0; i < 20 && video && video.readyState < 1; i++) await wait(100)
    const ch3Btn = document.querySelector('[data-tour-chapter="discover"]')
    const initialPaused = Boolean(video?.paused)
    const initialControls = Boolean(video?.controls)
    const railVisible = !document.querySelector("[data-tour-rail]")?.hidden
    const actionsHidden = Boolean(document.querySelector("[data-tour-actions]")?.hidden)
    ch3Btn?.click()
    for (let i = 0; i < 15 && video?.seeking; i++) await wait(100)
    await wait(250)
    const introReduced = {
      initialPaused,
      initialControls,
      railVisible,
      actionsHidden,
      seekedTime: Math.round((video?.currentTime ?? 0) * 100) / 100,
      ch3Start: Number(ch3Btn?.dataset.start ?? 0),
      stayedPaused: Boolean(video?.paused),
      ch3Current: ch3Btn?.getAttribute("aria-current"),
    }
    return {
      running: document.getAnimations().filter((animation) => animation instanceof CSSAnimation && animation.timeline instanceof DocumentTimeline && animation.playState === "running").map((animation) => animation.animationName),
      motionClass: document.documentElement.classList.contains("motion"),
      canvasState: canvas?.dataset.backdropState ?? "",
      canvasFrames: [framesBefore, Number(canvas?.dataset.backdropFrames ?? -1)],
      seekFrozen: seekBefore === (bar?.dataset.seekProgress ?? ""),
      introReduced,
      videos: [...document.querySelectorAll("video[data-loop]")].map((entry) => ({ paused: entry.paused, controls: entry.controls })),
      toggles: [...document.querySelectorAll("[data-video-toggle]")].map((toggle) => toggle.hidden),
      hiddenReveals: [...document.querySelectorAll(".reveal")].filter((element) => getComputedStyle(element).opacity !== "1").length,
      escapedControls: [...document.querySelectorAll("video[controls]")].filter((entry) => { const own = entry.getBoundingClientRect(); const box = entry.parentElement.getBoundingClientRect(); return own.width > box.width + 1 || own.height > box.height + 1 || own.right > box.right + 1 || own.bottom > box.bottom + 1 }).map((entry) => entry.currentSrc || entry.querySelector("source").getAttribute("src")),
    }
  })()`)
  const reduced = report.reducedMotion
  reduced.scenes = still
  if (reduced.running.length) fail("reduced-motion", `animations still run: ${[...new Set(reduced.running)].join(", ")}`)
  if (reduced.canvasState !== "static" || reduced.canvasFrames[0] !== 0 || reduced.canvasFrames[1] !== 0) fail("reduced-motion", `the interactive canvas did not stay static under reduced motion: ${JSON.stringify(reduced)}`)
  if (!reduced.seekFrozen) fail("reduced-motion", `the seek bar kept advancing under reduced motion`)
  if (!reduced.introReduced.initialPaused || !reduced.introReduced.initialControls || !reduced.introReduced.railVisible || !reduced.introReduced.actionsHidden || !reduced.introReduced.stayedPaused || reduced.introReduced.ch3Current !== "true" || reduced.introReduced.seekedTime < reduced.introReduced.ch3Start - 0.35) fail("reduced-motion", `the intro video did not stay paused with quiet chapter seeking under reduced motion: ${JSON.stringify(reduced.introReduced)}`)
  if (still.inline || still.demo || still.clicked !== "ready") fail("reduced-motion", `the scenes move under reduced motion: ${JSON.stringify(still)}`)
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
    introVideo: (() => {
      const video = document.getElementById("intro-video")
      return { controls: Boolean(video?.hasAttribute("controls")), height: Math.round(video?.getBoundingClientRect().height ?? 0) }
    })(),
    tourChromeHidden: [document.querySelector("[data-tour-actions]"), document.querySelector("[data-tour-rail]")].every((el) => !el || getComputedStyle(el).display === "none"),
    posters: [...document.querySelectorAll(".poster")].filter((poster) => poster.getBoundingClientRect().height > 60).length,
    details: document.querySelectorAll("#details summary").length,
    brokenImages: [...document.images].filter((image) => image.complete && image.currentSrc && image.naturalWidth === 0).map((image) => image.currentSrc),
    videosWithControls: [...document.querySelectorAll("video")].every((video) => video.hasAttribute("controls")),
    overflow: document.documentElement.scrollWidth - innerWidth,
    escapedControls: [...document.querySelectorAll("video[controls]")].filter((video) => { const own = video.getBoundingClientRect(); const box = video.parentElement.getBoundingClientRect(); return own.width > box.width + 1 || own.height > box.height + 1 || own.right > box.right + 1 || own.bottom > box.bottom + 1 }).map((video) => video.currentSrc || video.querySelector("source").getAttribute("src")),
  })`)
  const noScript = report.noScript
  if (!noScript.introVideo.controls || noScript.introVideo.height < 100 || !noScript.tourChromeHidden) fail("no-script", `intro video or controls broken without JavaScript: ${JSON.stringify(noScript)}`)
  if (noScript.posters < 40 || noScript.details < 8) fail("no-script", `pictures or details are missing without JavaScript: ${JSON.stringify(noScript)}`)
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
