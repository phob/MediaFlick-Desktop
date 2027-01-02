import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const LOCK_FILE = ".mediaflick-cargo-lock"
const HELD_ENV = "MEDIAFLICK_CARGO_LOCK_HELD"

export function resolveCargoTargetDir(root) {
  return path.resolve(root, process.env.CARGO_TARGET_DIR || "target")
}

function ignoreCode(code, action) {
  try {
    return action()
  } catch (error) {
    if (error.code !== code) throw error
    return null
  }
}

function createLockFile(file, token) {
  const fd = ignoreCode("EEXIST", () => openSync(file, "wx"))
  if (fd === null) return false
  try {
    writeFileSync(fd, JSON.stringify({ pid: process.pid, token, cwd: process.cwd(), startedAt: Date.now() }))
  } finally {
    closeSync(fd)
  }
  return true
}

function readOwner(file) {
  try {
    const owner = JSON.parse(readFileSync(file, "utf8"))
    return Number.isInteger(owner?.pid) && owner.pid > 0 ? owner : null
  } catch {
    return null
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== "ESRCH"
  }
}

function inspectLock(file, staleAfterMs) {
  const owner = readOwner(file)
  const stats = statSync(file, { throwIfNoEntry: false })
  if (!stats) return { state: "free" }
  const stale = owner ? !isAlive(owner.pid) : Date.now() - stats.mtimeMs > staleAfterMs
  return { state: stale ? "stale" : "held", owner }
}

function recoverStaleLock(lockPath, token, staleAfterMs) {
  const guard = `${lockPath}.recovery`
  if (!createLockFile(guard, token)) {
    if (inspectLock(guard, staleAfterMs).state === "stale") rmSync(guard, { force: true })
    return
  }
  try {
    if (inspectLock(lockPath, staleAfterMs).state !== "stale") return
    const aside = `${lockPath}.stale.${token}`
    ignoreCode("ENOENT", () => renameSync(lockPath, aside))
    rmSync(aside, { force: true })
  } finally {
    rmSync(guard, { force: true })
  }
}

async function acquire(targetDir, lockPath, token, { pollMs = 150, staleAfterMs = 5000 }) {
  let announced = false
  while (!createLockFile(lockPath, token)) {
    const { state, owner } = inspectLock(lockPath, staleAfterMs)
    if (state === "free") continue
    if (state === "stale") recoverStaleLock(lockPath, token, staleAfterMs)
    if (state === "held" && owner && !announced) {
      announced = true
      console.error(`Waiting for another MediaFlick Cargo job in ${targetDir} (pid ${owner.pid}, ${owner.cwd})...`)
    }
    await sleep(pollMs)
  }
}

export async function withCargoLock(targetDir, fn, options = {}) {
  const resolvedDir = path.resolve(targetDir)
  const lockPath = path.join(resolvedDir, LOCK_FILE)
  const previous = process.env[HELD_ENV]
  if (previous === lockPath) return fn()

  const token = randomUUID()
  mkdirSync(resolvedDir, { recursive: true })
  await acquire(resolvedDir, lockPath, token, options)
  process.env[HELD_ENV] = lockPath
  try {
    return await fn()
  } finally {
    if (previous === undefined) delete process.env[HELD_ENV]
    else process.env[HELD_ENV] = previous
    if (readOwner(lockPath)?.token === token) rmSync(lockPath, { force: true })
  }
}

export async function waitForChild(child) {
  const signals = ["SIGINT", "SIGTERM"]
  const forward = (signal) => child.kill(signal)
  for (const signal of signals) process.on(signal, forward)
  try {
    const [code, signal] = await once(child, "close")
    return code ?? 128 + os.constants.signals[signal]
  } finally {
    for (const signal of signals) process.off(signal, forward)
  }
}

async function runCli([separator, command, ...args]) {
  if (separator !== "--" || !command) {
    console.error("Usage: node scripts/cargo-lock.mjs -- <command> [args...]")
    return 2
  }
  return withCargoLock(resolveCargoTargetDir(process.cwd()), () => waitForChild(spawn(command, args, { stdio: "inherit" })))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runCli(process.argv.slice(2))
}
