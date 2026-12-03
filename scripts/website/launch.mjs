import { spawn, execFileSync } from "node:child_process"
import { mkdir, rm, readFile, writeFile } from "node:fs/promises"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

export const PORTS = { demo: 9341, showcase: 9342 }
export const DEMO_URL = "https://demo.jellyfin.org/stable"

const root = path.resolve(import.meta.dirname, "../..")
const isWindows = process.platform === "win32"
const isLinux = process.platform === "linux"
const connectionFile = path.join(root, "build", "website-capture", "showcase-connection.json")

export async function showcaseConnection() {
  if (existsSync(connectionFile)) {
    return JSON.parse(await readFile(connectionFile, "utf8"))
  }
  if (process.env.MEDIAFLICK_SHOWCASE_URL) {
    return {
      proxyUrl: process.env.MEDIAFLICK_SHOWCASE_URL,
      username: "cinema",
      password: "showcase-password",
    }
  }
  throw new Error("showcase connection missing; start scripts/website/showcase-server.py first")
}

export async function launch(profile) {
  if (!(profile in PORTS)) throw new Error(`unknown profile ${profile}; use showcase or demo`)
  const exe = path.join(root, "build", isWindows ? "mediaflick-desktop.exe" : "mediaflick-desktop")
  if (!existsSync(exe)) throw new Error(`${path.relative(root, exe)} is missing; run \`just build\` first`)

  const base = path.join(root, "build", "website-capture", "profiles", profile)
  await stop(profile)
  await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })

  let configDir
  let env
  if (isWindows) {
    const roaming = path.join(base, "Roaming")
    const local = path.join(base, "Local")
    configDir = path.join(roaming, "mediaflick-desktop")
    await mkdir(configDir, { recursive: true })
    await mkdir(path.join(local, "mediaflick-desktop"), { recursive: true })
    env = { ...process.env, APPDATA: roaming, LOCALAPPDATA: local }
    const installedLibmpv = path.join(process.env.LOCALAPPDATA ?? "", "Programs", "MediaFlick Desktop", "libmpv-2.dll")
    if (!existsSync(path.join(root, "build", "libmpv-2.dll")) && existsSync(installedLibmpv)) {
      env.MEDIAFLICK_DESKTOP_LIBMPV_PATH = installedLibmpv
    }
  } else if (isLinux) {
    const configRoot = path.join(base, "config")
    const dataRoot = path.join(base, "data")
    const homeDir = path.join(base, "home")
    const cacheDir = path.join(base, "cache")
    const stateDir = path.join(base, "state")
    configDir = path.join(configRoot, "mediaflick-desktop")
    for (const dir of [configDir, path.join(dataRoot, "mediaflick-desktop"), homeDir, cacheDir, stateDir]) {
      await mkdir(dir, { recursive: true })
    }
    const cachedLibmpvDir = path.join(os.homedir(), ".cache", "mediaflick", "libmpv-linux-x86_64", "prefix", "lib")
    const cachedLibmpv = path.join(cachedLibmpvDir, "libmpv.so.2")
    env = {
      ...process.env,
      HOME: homeDir,
      XDG_CONFIG_HOME: configRoot,
      XDG_DATA_HOME: dataRoot,
      XDG_CACHE_HOME: cacheDir,
      XDG_STATE_HOME: stateDir,
      LD_LIBRARY_PATH: [path.join(root, "build"), existsSync(cachedLibmpvDir) ? cachedLibmpvDir : null, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":"),
    }
    if (process.env.XDG_RUNTIME_DIR) env.TMPDIR = process.env.XDG_RUNTIME_DIR
    const cef = path.join(root, "build", "libcef.so")
    if (existsSync(cef)) {
      env.MEDIAFLICK_DESKTOP_CEF_PRELOAD = cef
      env.LD_PRELOAD = [cef, process.env.LD_PRELOAD].filter(Boolean).join(" ")
    }
    if (!env.MEDIAFLICK_DESKTOP_LIBMPV_PATH && existsSync(cachedLibmpv)) {
      env.MEDIAFLICK_DESKTOP_LIBMPV_PATH = cachedLibmpv
    }
  } else {
    throw new Error(`website capture supports Linux and Windows, not ${process.platform}`)
  }

  for (const name of ["MEDIAFLICK_DESKTOP_REMOTE_DEBUGGING_PORT", "MEDIAFLICK_DESKTOP_LOG_FILE", "MEDIAFLICK_DESKTOP_LOG_LEVEL", "JELLYFIN_URL"]) {
    delete env[name]
  }

  const targetUrl = profile === "showcase" ? (await showcaseConnection()).proxyUrl : DEMO_URL
  const settings = {
    default_fullscreen: "windowed",
    webui_window: { width: 1600, height: 1000, maximized: false },
    appearance: {
      rating_sources: ["imdb", "tomatoes", "letterboxd"],
    },
    ...(isLinux ? { player_backend: "mpv" } : {}),
  }
  await writeFile(path.join(configDir, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`)

  const args = ["--remote-debugging-port", String(PORTS[profile]), "--log-level", "info", "--url", targetUrl]
  const child = spawn(exe, args, {
    cwd: path.dirname(exe),
    env,
    detached: true,
    stdio: "ignore",
  })
  child.unref()
  return { pid: child.pid, port: PORTS[profile], targetUrl }
}

export async function stop(profile) {
  const port = PORTS[profile]
  if (isWindows) {
    const script = `Get-CimInstance Win32_Process -Filter "Name = 'mediaflick-desktop.exe'" | Where-Object { $_.CommandLine -match '--remote-debugging-port[ =]${port}\\b' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
    await new Promise((resolve) => {
      spawn("pwsh.exe", ["-NoLogo", "-NoProfile", "-Command", script], { stdio: "ignore" }).on("exit", resolve)
    })
  } else if (isLinux) {
    const roots = []
    for (const entry of readdirSync("/proc")) {
      if (!/^\d+$/.test(entry)) continue
      try {
        const cmd = readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0").join(" ")
        if (cmd.includes("mediaflick-desktop") && cmd.includes(`--remote-debugging-port ${port}`)) {
          roots.push(Number(entry))
        }
      } catch {
      }
    }
    if (roots.length) {
      const children = [...roots]
      for (const entry of readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) continue
        try {
          const stat = readFileSync(`/proc/${entry}/stat`, "utf8")
          const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1])
          if (children.includes(ppid)) children.push(Number(entry))
        } catch {
        }
      }
      for (const pid of children) {
        try {
          process.kill(pid, "SIGKILL")
        } catch {
        }
      }
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 800))
}

export function findLinuxWindowId() {
  const tree = execFileSync("xwininfo", ["-root", "-tree"], { encoding: "utf8" })
  const match = tree.match(/^\s*(0x[0-9a-f]+) .*\("io\.github\.phob\.MediaFlickDesktop" /m)
  return match ? match[1] : null
}

if (import.meta.url === `file://${process.argv[1]}` || import.meta.url === `file:///${process.argv[1]?.replaceAll("\\", "/")}`) {
  const [profile = "showcase", action = "start"] = process.argv.slice(2)
  if (action === "stop") await stop(profile)
  else console.log(JSON.stringify(await launch(profile)))
}
