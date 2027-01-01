import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const VERSION_DIR_PATTERN = /^\d+\.\d+\.\d+(?:[.+_-][0-9A-Za-z._-]+)?$/
const LEGACY_PLATFORM_DIR_PATTERN = /^(?:linux|windows|macos)-(?:x86_64|aarch64|arm64)$/
const ARCHIVE_FILE_PATTERN = /\.(?:tar\.bz2|tar\.gz|zip)$/i

export function defaultCefCacheDir(platform = process.platform, env = process.env, homeDir = os.homedir()) {
  if (platform === "win32") {
    return path.join(env.LOCALAPPDATA || homeDir, "MediaFlick", "cache", "cef")
  }
  const xdgCache = env.XDG_CACHE_HOME || path.join(homeDir, ".cache")
  return path.join(xdgCache, "mediaflick", "cef")
}

export function parsePinnedCefVersion(lockfileText) {
  const match = lockfileText.match(/^name = "cef-dll-sys"\r?\nversion = "[^"\r\n]+\+([^"\r\n]+)"/m)
  return match ? match[1] : null
}

export function readPinnedCefVersion(repoRoot) {
  const lockfilePath = path.join(repoRoot, "Cargo.lock")
  if (!existsSync(lockfilePath)) return null
  return parsePinnedCefVersion(readFileSync(lockfilePath, "utf8"))
}

function measureBytes(targetPath) {
  const stats = statSync(targetPath, { throwIfNoEntry: false })
  if (!stats) return 0
  if (!stats.isDirectory()) return stats.size
  let total = 0
  for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
    const childPath = path.join(targetPath, entry.name)
    if (entry.isSymbolicLink()) continue
    total += entry.isDirectory() ? measureBytes(childPath) : (statSync(childPath, { throwIfNoEntry: false })?.size ?? 0)
  }
  return total
}

function hasExtractedCefDir(versionDir) {
  for (const entry of readdirSync(versionDir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith("cef_") && existsSync(path.join(versionDir, entry.name, "archive.json"))) {
      return true
    }
  }
  return false
}

function isLegacyCefLayoutDir(dirPath) {
  const entries = readdirSync(dirPath, { withFileTypes: true })
  if (entries.length === 0) return true
  return entries.every(
    (entry) =>
      (entry.isDirectory() && (VERSION_DIR_PATTERN.test(entry.name) || entry.name.startsWith("cef_"))) ||
      (entry.isFile() && ARCHIVE_FILE_PATTERN.test(entry.name)),
  )
}

export function pruneCefCache({ cefPath, activeVersion, dryRun = false }) {
  if (!cefPath || !activeVersion || !existsSync(cefPath)) {
    return { removed: [], freedBytes: 0 }
  }
  const rootStats = statSync(cefPath, { throwIfNoEntry: false })
  if (!rootStats?.isDirectory()) {
    return { removed: [], freedBytes: 0 }
  }

  const candidates = []
  for (const entry of readdirSync(cefPath, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const entryPath = path.join(cefPath, entry.name)
    if (VERSION_DIR_PATTERN.test(entry.name)) {
      if (entry.name === activeVersion) {
        if (!hasExtractedCefDir(entryPath)) continue
        for (const child of readdirSync(entryPath, { withFileTypes: true })) {
          if (child.isFile() && ARCHIVE_FILE_PATTERN.test(child.name)) {
            candidates.push(path.join(entryPath, child.name))
          }
        }
      } else {
        candidates.push(entryPath)
      }
    } else if (LEGACY_PLATFORM_DIR_PATTERN.test(entry.name) && isLegacyCefLayoutDir(entryPath)) {
      candidates.push(entryPath)
    }
  }

  let freedBytes = 0
  for (const candidate of candidates) {
    freedBytes += measureBytes(candidate)
    if (!dryRun) {
      rmSync(candidate, { recursive: true, force: true })
    }
  }

  return { removed: candidates, freedBytes }
}

export function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${bytes} B`
}

function runCli(argv) {
  const dryRun = argv.includes("--dry-run")
  const repoRootIdx = argv.indexOf("--repo-root")
  const repoRoot = repoRootIdx !== -1 && argv[repoRootIdx + 1] ? path.resolve(argv[repoRootIdx + 1]) : path.resolve(import.meta.dirname, "..")
  const cefPathIdx = argv.indexOf("--cef-path")
  const cefPath =
    cefPathIdx !== -1 && argv[cefPathIdx + 1]
      ? path.resolve(argv[cefPathIdx + 1])
      : process.env.CEF_PATH || defaultCefCacheDir()

  const activeVersion = readPinnedCefVersion(repoRoot)
  if (!activeVersion) {
    console.error(`Could not find cef-dll-sys version in ${path.join(repoRoot, "Cargo.lock")}`)
    process.exit(1)
  }

  const { removed, freedBytes } = pruneCefCache({ cefPath, activeVersion, dryRun })
  if (removed.length === 0) {
    if (dryRun) console.log(`CEF cache at ${cefPath} is clean (keeping ${activeVersion}).`)
    return
  }

  const verb = dryRun ? "Would prune" : "Pruned"
  console.log(`${verb} ${removed.length} stale CEF cache ${removed.length === 1 ? "entry" : "entries"} in ${cefPath} (keeping ${activeVersion}, ${formatBytes(freedBytes)}).`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2))
}
