import { spawn } from "node:child_process"
import { once } from "node:events"
import { accessSync, constants, existsSync, readdirSync } from "node:fs"
import { rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { connect, sleep } from "./cdp.mjs"

export const browserPath = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((candidate) => candidate && existsSync(candidate))
if (!browserPath) throw new Error("no Chrome or Edge found; set CHROME_PATH")

function hasLinuxGpu() {
  if (process.platform !== "linux") return false
  try {
    return readdirSync("/dev/dri").some((name) => {
      if (!name.startsWith("renderD")) return false
      accessSync(`/dev/dri/${name}`, constants.R_OK | constants.W_OK)
      return true
    })
  } catch {
    return false
  }
}
const linuxGpu = hasLinuxGpu()
export const softwareRendering = process.platform === "linux" && !linuxGpu

export async function openSession({ port, siteUrl, outDir, release, firstVisit = false }) {
  const profileDir = path.join(tmpdir(), `mediaflick-site-check-${process.pid}-${port}`)
  const browser = spawn(browserPath, [
    "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`,
    "--no-first-run", "--no-default-browser-check", "--autoplay-policy=no-user-gesture-required",
    "--hide-scrollbars", "--mute-audio", "--password-store=basic",
    ...(linuxGpu ? ["--use-angle=gl-egl", "--ignore-gpu-blocklist"] : []),
    ...(process.env.CHROME_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
    "about:blank",
  ], { stdio: "ignore" })
  const exited = once(browser, "exit")
  const problems = []
  const screenshots = []
  const session = { problems, screenshots, releaseRequests: 0 }
  let page

  session.close = async () => {
    page?.close()
    browser.kill()
    const forced = setTimeout(() => browser.kill("SIGKILL"), 5000)
    await exited
    clearTimeout(forced)
    await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
  }

  session.navigate = async (url) => {
    const loaded = new Promise((resolve) => {
      const off = page.on("Page.loadEventFired", () => {
        off()
        resolve()
      })
    })
    await page.send("Page.navigate", { url })
    await loaded
  }

  session.emulate = async (metrics) => {
    await page.send("Emulation.setDeviceMetricsOverride", metrics)
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: metrics.mobile })
  }

  session.capture = async (file, metrics, full = false) => {
    const options = { format: "png" }
    if (full) {
      const height = await page.evaluate("document.documentElement.scrollHeight")
      options.captureBeyondViewport = true
      options.clip = { x: 0, y: 0, width: metrics.width, height, scale: Math.min(1, 16000 / (height * metrics.deviceScaleFactor)) }
    }
    const { data } = await page.send("Page.captureScreenshot", options)
    await writeFile(path.join(outDir, file), Buffer.from(data, "base64"))
    screenshots.push(file)
    return file
  }

  session.scrollTo = async (selector, block = "start", settle = 900) => {
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: ${JSON.stringify(block)}, behavior: "instant" })`)
    await sleep(settle)
  }

  session.key = async (keyName, code) => {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: keyName, code: keyName, windowsVirtualKeyCode: code })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code: keyName, windowsVirtualKeyCode: code })
    await sleep(250)
  }

  session.until = async (expression, done, limit) => {
    const deadline = Date.now() + limit
    let state = await page.evaluate(expression)
    while (!done(state) && Date.now() < deadline) {
      await sleep(50)
      state = await page.evaluate(expression)
    }
    return state
  }

  try {
    page = await connect(port, (target) => target.url === "about:blank" || target.url.startsWith(siteUrl))
    session.page = page
    page.on("Runtime.consoleAPICalled", (event) => {
      if (event.type === "error" || event.type === "assert") problems.push(`console.${event.type}: ${event.args.map((arg) => arg.value ?? arg.description).join(" ")}`)
    })
    page.on("Runtime.exceptionThrown", (event) => problems.push(`exception: ${event.exceptionDetails.exception?.description ?? event.exceptionDetails.text}`))
    page.on("Log.entryAdded", ({ entry }) => {
      if (entry.level === "error") problems.push(`log.${entry.source}: ${entry.text}${entry.url ? ` (${entry.url})` : ""}`)
    })
    page.on("Fetch.requestPaused", (event) => {
      session.releaseRequests += 1
      const found = event.request.url === "https://api.github.com/repos/phob/MediaFlick-Desktop/releases/latest"
      page.send("Fetch.fulfillRequest", {
        requestId: event.requestId,
        responseCode: found ? 200 : 404,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }, { name: "Access-Control-Allow-Origin", value: "*" }],
        body: Buffer.from(JSON.stringify(found ? release : { message: "Not Found" })).toString("base64"),
      }).catch((error) => problems.push(`release fixture: ${error.message}`))
    })
    await page.send("Runtime.enable")
    await page.send("Log.enable")
    await page.send("Page.enable")
    await page.send("Fetch.enable", { patterns: [{ urlPattern: "https://api.github.com/*" }] })
    await page.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__cspViolations = []; document.addEventListener("securitypolicyviolation", (event) => window.__cspViolations.push(event.violatedDirective + " " + event.blockedURI))`,
    })
    if (!firstVisit) await page.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `if (location.protocol.startsWith("http")) localStorage.setItem("mf-intro", "seen")`,
    })
  } catch (error) {
    await session.close()
    throw error
  }
  return session
}
