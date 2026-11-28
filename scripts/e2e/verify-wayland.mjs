import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { parseArgs } from "node:util"
import { connect, sleep } from "../website/cdp.mjs"

const root = path.resolve(import.meta.dirname, "../..")
const buildDir = path.join(root, "build")
const exe = path.resolve(process.env.MEDIAFLICK_DESKTOP_EXE ?? path.join(buildDir, "mediaflick-desktop"))
const outDir = path.join(buildDir, "e2e", "wayland")
const { values: options } = parseArgs({
  options: {
    account: { type: "string" },
    "negative-control": { type: "string" },
  },
})
const negativeControl = options["negative-control"] ?? null
if (
  negativeControl !== null
  && negativeControl !== "forced-exit"
  && negativeControl !== "escalated-exit"
  && negativeControl !== "protocol-error"
) {
  throw new Error(
    `unknown negative control "${negativeControl}"; expected "forced-exit", "escalated-exit", or "protocol-error"`,
  )
}

if (process.platform !== "linux") throw new Error("verify-wayland.mjs supports Linux only")
if (!process.env.WAYLAND_DISPLAY) throw new Error("WAYLAND_DISPLAY is not set; run against a live Wayland compositor")
if (!existsSync(exe)) throw new Error(`${exe} is missing; run \`just build\` first`)

function allocatePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitForLog(logFile, pattern, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const text = await readFile(logFile, "utf8").catch(() => "")
    if (pattern.test(text)) return text
    await sleep(200)
  }
  const latest = await readFile(logFile, "utf8").catch(() => "")
  throw new Error(`timed out waiting for log pattern (${label}):\n${latest.slice(-2000)}`)
}

function buildIsolatedEnv(profileRoot, logFile, extraEnv = {}) {
  const env = { ...process.env }
  delete env.MEDIAFLICK_FORCE_X11
  delete env.MEDIAFLICK_WAYLAND_FORCE_SW_FALLBACK
  delete env.MEDIAFLICK_DESKTOP_REMOTE_DEBUGGING_PORT
  delete env.MEDIAFLICK_DESKTOP_LOG_LEVEL
  env.HOME = path.join(profileRoot, "home")
  env.XDG_CONFIG_HOME = path.join(profileRoot, "config")
  env.XDG_DATA_HOME = path.join(profileRoot, "data")
  env.XDG_CACHE_HOME = path.join(profileRoot, "cache")
  env.XDG_STATE_HOME = path.join(profileRoot, "state")
  env.MEDIAFLICK_DESKTOP_LOG_FILE = logFile
  const cef = path.join(buildDir, "libcef.so")
  if (exe === path.join(buildDir, "mediaflick-desktop")) {
    env.LD_LIBRARY_PATH = [buildDir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":")
    if (existsSync(cef)) {
      env.MEDIAFLICK_DESKTOP_CEF_PRELOAD = cef
      env.LD_PRELOAD = [cef, process.env.LD_PRELOAD].filter(Boolean).join(" ")
    }
  }
  return { ...env, ...extraEnv }
}

async function stopChild(
  child,
  exited,
  app,
  { forceSignal = null, gracefulTimeoutMs = 8000, stderrClosed = Promise.resolve() } = {},
) {
  const signalGroup = (sig) => {
    try {
      process.kill(-child.pid, sig)
    } catch {
      try {
        child.kill(sig)
      } catch {
      }
    }
  }
  const finishStderr = async () => {
    if (child.stderr) {
      await Promise.race([stderrClosed, sleep(500)])
      child.stderr.destroy()
    }
  }
  if (child.exitCode !== null || child.signalCode !== null) {
    signalGroup("SIGKILL")
    await finishStderr()
    return { code: child.exitCode, signal: child.signalCode, escalated: false }
  }
  if (forceSignal) {
    app?.close()
    signalGroup(forceSignal)
    const forced = await Promise.race([exited, sleep(4000).then(() => null)])
    signalGroup("SIGKILL")
    const result = forced ?? (await exited)
    await finishStderr()
    return { ...result, escalated: false }
  }
  try {
    await Promise.race([app?.evaluate("window.close(), true"), sleep(3000)])
  } catch {
  }
  app?.close()
  const winner = await Promise.race([exited, sleep(gracefulTimeoutMs).then(() => null)])
  if (winner) {
    signalGroup("SIGKILL")
    await finishStderr()
    return { ...winner, escalated: false }
  }
  try {
    child.kill("SIGTERM")
  } catch {
  }
  const termed = await Promise.race([exited, sleep(4000).then(() => null)])
  if (termed) {
    signalGroup("SIGKILL")
    await finishStderr()
    return { ...termed, escalated: true }
  }
  signalGroup("SIGKILL")
  const killed = await exited
  await finishStderr()
  return { ...killed, escalated: true }
}

async function runPhase({
  name,
  bwrapDri,
  extraEnv = {},
  waitLogsBeforeConnect = false,
  requiredLogs,
  forceSignal = null,
  blockWindowClose = false,
  gracefulTimeoutMs = 8000,
  injectShutdownProtocolError = false,
}) {
  const profileRoot = await mkdtemp(path.join(os.tmpdir(), `mf-wayland-${name}-`))
  const logFile = path.join(profileRoot, "app.log")
  const screenshotPath = path.join(outDir, `${name}.png`)
  const port = await allocatePort()
  const env = buildIsolatedEnv(profileRoot, logFile, extraEnv)
  const appArgs = ["--remote-debugging-port", String(port), "--log-level", "debug,cef.osr=debug,wayland=debug,wayland.host=debug"]
  const [cmd, args] = bwrapDri
    ? ["bwrap", ["--die-with-parent", "--dev-bind", "/", "/", "--tmpfs", "/dev/dri", "--", exe, ...appArgs]]
    : injectShutdownProtocolError
      ? [
          "sh",
          [
            "-c",
            '"$@"; status=$?; printf "Protocol error 0 on object wl_surface@11: simulated shutdown error\\n" >&2; exit "$status"',
            "--",
            exe,
            ...appArgs,
          ],
        ]
      : [exe, appArgs]

  const child = spawn(cmd, args, { env, detached: true, stdio: ["ignore", "ignore", "pipe"] })
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })))
  const stderrClosed = child.stderr
    ? new Promise((resolve) => {
        child.stderr.once("close", resolve)
        child.stderr.once("error", resolve)
      })
    : Promise.resolve()
  let stderr = ""
  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString("utf8")
  })
  let app = null
  try {
    let logText = ""
    if (waitLogsBeforeConnect) {
      for (const check of requiredLogs) {
        logText = await waitForLog(logFile, check.pattern, check.label, 25000)
      }
    }
    app = await connect(port)
    await app.waitFor(
      `document.readyState === "complete" && (document.body?.innerText?.trim().length ?? 0) > 0 && document.documentElement.clientWidth > 0 && document.documentElement.clientHeight > 0`,
      { timeout: 30000 },
    )
    const metrics = await app.evaluate(`({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight, textLength: document.body.innerText.trim().length })`)
    const shot = await app.send("Page.captureScreenshot", { format: "png" })
    const bytes = Buffer.from(shot.data, "base64")
    if (bytes.byteLength < 1024) throw new Error(`${name} screenshot unexpectedly small (${bytes.byteLength} bytes)`)
    await writeFile(screenshotPath, bytes)

    if (!waitLogsBeforeConnect) {
      for (const check of requiredLogs) {
        logText = await waitForLog(logFile, check.pattern, check.label, 15000)
      }
    }
    if (blockWindowClose) {
      await app.evaluate("window.close = () => false; true")
    }
    const exit = await stopChild(child, exited, app, { forceSignal, gracefulTimeoutMs, stderrClosed })
    const finalLog = await readFile(logFile, "utf8").catch(() => logText)
    const protocolError = /Wayland protocol error|wl_display.*error|Protocol error \d+ on object/i.test(
      `${finalLog}\n${stderr}`,
    )
    if (protocolError) throw new Error(`${name} logged a Wayland protocol error`)
    if (exit.code !== 0 || exit.signal !== null || exit.escalated) {
      const details = exit.escalated
        ? `code=${exit.code}, signal=${exit.signal}, escalated`
        : `code=${exit.code}, signal=${exit.signal}`
      const error = new Error(`${name} did not exit cleanly (${details})`)
      error.exit = { code: exit.code, signal: exit.signal, ...(exit.escalated ? { escalated: true } : {}) }
      throw error
    }
    return {
      name,
      passed: true,
      waylandDisplay: process.env.WAYLAND_DISPLAY,
      bwrapDri,
      metrics,
      screenshot: path.relative(root, screenshotPath),
      matchedLogs: requiredLogs.map((entry) => entry.label),
      exit: { code: exit.code, signal: exit.signal },
    }
  } finally {
    await stopChild(child, exited, app, { stderrClosed }).catch(() => {})
    await rm(profileRoot, { recursive: true, force: true }).catch(() => {})
  }
}

await mkdir(outDir, { recursive: true })
const phases = [
  {
    name: "wayland-dmabuf",
    bwrapDri: false,
    requiredLogs: [
      { label: "DMA-BUF CEF frame", pattern: /received first Wayland DMA-BUF CEF frame/ },
      { label: "Wayland DMA-BUF commit", pattern: /committed first Wayland UI surface buffer.*kind="?dmabuf"?/ },
    ],
  },
  {
    name: "wayland-shm-fallback",
    bwrapDri: true,
    requiredLogs: [
      { label: "GBM unavailable fallback warning", pattern: /Wayland GBM DMA-BUF copier unavailable; falling back to CEF wl_shm painting/ },
      { label: "SHM CEF frame", pattern: /received first Wayland SHM CEF frame/ },
      { label: "Wayland SHM commit", pattern: /committed first Wayland UI surface buffer.*kind="?shm"?/ },
    ],
  },
  {
    name: "wayland-runtime-sw-fallback",
    bwrapDri: false,
    extraEnv: { MEDIAFLICK_WAYLAND_FORCE_SW_FALLBACK: "1" },
    waitLogsBeforeConnect: true,
    requiredLogs: [
      { label: "initial DMA-BUF CEF frame", pattern: /received first Wayland DMA-BUF CEF frame/ },
      { label: "runtime fallback trigger", pattern: /switching browser to software painting/ },
      { label: "recreated browser SHM CEF frame", pattern: /received first Wayland SHM CEF frame/ },
      { label: "Wayland SHM commit", pattern: /committed first Wayland UI surface buffer.*kind="?shm"?/ },
    ],
  },
]

const selectedPhases =
  negativeControl === "forced-exit"
    ? [{ ...phases[0], forceSignal: "SIGKILL" }]
    : negativeControl === "escalated-exit"
      ? [{ ...phases[0], blockWindowClose: true, gracefulTimeoutMs: 1000 }]
      : negativeControl === "protocol-error"
        ? [{ ...phases[0], injectShutdownProtocolError: true }]
        : phases
const reportPath = path.join(
  outDir,
  negativeControl ? `negative-control-${negativeControl}-report.json` : "report.json",
)
const results = []
let failed = false
for (const phase of selectedPhases) {
  try {
    results.push(await runPhase(phase))
  } catch (error) {
    failed = true
    results.push({
      name: phase.name,
      passed: false,
      error: error instanceof Error ? error.message : String(error),
      ...(error?.exit ? { exit: error.exit } : {}),
    })
  }
}

const report = {
  checkedAt: new Date().toISOString(),
  account: options.account ?? null,
  waylandDisplay: process.env.WAYLAND_DISPLAY,
  ...(negativeControl ? { negativeControl } : {}),
  passed: !failed,
  phases: results,
}
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`)
console.log(JSON.stringify(report, null, 2))
if (failed) process.exit(1)
