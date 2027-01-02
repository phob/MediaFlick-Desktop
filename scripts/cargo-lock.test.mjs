import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { resolveCargoTargetDir, withCargoLock } from "./cargo-lock.mjs"

const CLI = path.join(import.meta.dirname, "cargo-lock.mjs")
const LOCK_FILE = ".mediaflick-cargo-lock"
const TIMEOUT_MS = 20_000

const JOB = `
  const fs = require("node:fs")
  const [name, log, gate] = process.argv.slice(1)
  fs.appendFileSync(log, "enter " + name + "\\n")
  const finish = () => { fs.appendFileSync(log, "exit " + name + "\\n"); process.exit(0) }
  if (gate) setInterval(() => (fs.existsSync(gate) && finish()) || fs.existsSync(log) || process.exit(1), 10)
  else setTimeout(finish, 30)
`

async function until(condition, what) {
  const deadline = Date.now() + TIMEOUT_MS
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(10)
  }
}

function workspace(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mediaflick-cargo-lock-"))
  const children = []
  t.after(() => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    rmSync(dir, { recursive: true, force: true })
  })
  const log = path.join(dir, "events.log")
  return {
    dir,
    log,
    events: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
    run(targetDir, ...command) {
      const env = { ...process.env, CARGO_TARGET_DIR: targetDir }
      delete env.MEDIAFLICK_CARGO_LOCK_HELD
      const child = spawn(process.execPath, [CLI, "--", ...command], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] })
      children.push(child)
      const result = { child, stdout: "", stderr: "" }
      child.stdout.on("data", (data) => (result.stdout += data))
      child.stderr.on("data", (data) => (result.stderr += data))
      result.closed = once(child, "close").then(([code]) => code)
      return result
    },
  }
}

function writeDeadLock(targetDir) {
  const dead = spawnSync(process.execPath, ["-e", ""])
  mkdirSync(targetDir, { recursive: true })
  writeFileSync(path.join(targetDir, LOCK_FILE), JSON.stringify({ pid: dead.pid, token: "dead", cwd: "/gone", startedAt: 0 }))
}

test("resolveCargoTargetDir follows CARGO_TARGET_DIR relative to the root", (t) => {
  const original = process.env.CARGO_TARGET_DIR
  t.after(() => {
    if (original === undefined) delete process.env.CARGO_TARGET_DIR
    else process.env.CARGO_TARGET_DIR = original
  })
  const root = path.resolve("checkout")
  delete process.env.CARGO_TARGET_DIR
  assert.equal(resolveCargoTargetDir(root), path.join(root, "target"))
  process.env.CARGO_TARGET_DIR = "build/cargo-target"
  assert.equal(resolveCargoTargetDir(root), path.join(root, "build", "cargo-target"))
  process.env.CARGO_TARGET_DIR = path.resolve("shared")
  assert.equal(resolveCargoTargetDir(root), path.resolve("shared"))
})

test("a second job on the same target directory waits for the first and says so", { timeout: TIMEOUT_MS * 2 }, async (t) => {
  const { dir, log, events, run } = workspace(t)
  const target = path.join(dir, "shared")
  const gate = path.join(dir, "gate")
  const first = run(target, process.execPath, "-e", JOB, "first", log, gate)
  await until(() => events().includes("enter first"), "the first job")
  const second = run(target, process.execPath, "-e", JOB, "second", log)
  await until(() => second.stderr.includes("\n"), "the waiting message")
  await sleep(400)
  assert.deepEqual(events(), ["enter first"])

  writeFileSync(gate, "")
  assert.equal(await first.closed, 0)
  assert.equal(await second.closed, 0)
  assert.deepEqual(events(), ["enter first", "exit first", "enter second", "exit second"])
  assert.equal(first.stderr, "")
  assert.match(second.stderr, /^Waiting for another MediaFlick Cargo job in .*shared \(pid \d+, .+\)\.\.\.\n$/)
  assert.ok(second.stderr.includes(`pid ${first.child.pid},`))
  assert.deepEqual(readdirSync(target), [])
})

test("jobs on different target directories run at the same time", { timeout: TIMEOUT_MS * 2 }, async (t) => {
  const { dir, log, events, run } = workspace(t)
  const gate = path.join(dir, "gate")
  const jobs = ["one", "two"].map((name) => run(path.join(dir, name), process.execPath, "-e", JOB, name, log, gate))
  await until(() => events().length === 2, "both jobs to be inside their lock")
  assert.deepEqual(events().sort(), ["enter one", "enter two"])
  writeFileSync(gate, "")
  assert.deepEqual(await Promise.all(jobs.map((job) => job.closed)), [0, 0])
})

test("a nested job runs under the lock its parent holds", { timeout: TIMEOUT_MS }, async (t) => {
  const { dir, run } = workspace(t)
  const target = path.join(dir, "shared")
  const inner = `console.log(require("node:fs").existsSync(${JSON.stringify(path.join(target, LOCK_FILE))}))`
  const outer = run(target, process.execPath, CLI, "--", process.execPath, CLI, "--", process.execPath, "-e", inner)
  assert.equal(await outer.closed, 0)
  assert.equal(outer.stdout.trim(), "true")
  assert.equal(outer.stderr, "")
  assert.deepEqual(readdirSync(target), [])
})

test("jobs racing for a dead owner's lock still run one at a time", { timeout: TIMEOUT_MS * 2 }, async (t) => {
  const { dir, log, events, run } = workspace(t)
  const target = path.join(dir, "shared")
  writeDeadLock(target)
  const names = ["a", "b", "c", "d", "e", "f"]
  const jobs = names.map((name) => run(target, process.execPath, "-e", JOB, name, log))
  assert.deepEqual(await Promise.all(jobs.map((job) => job.closed)), names.map(() => 0))
  const entered = events().filter((_, index) => index % 2 === 0).map((event) => event.replace("enter ", ""))
  assert.deepEqual(events(), entered.flatMap((name) => [`enter ${name}`, `exit ${name}`]))
  assert.deepEqual(entered.sort(), names)
  assert.deepEqual(readdirSync(target), [])
})

test("an unreadable lock is recovered only once it is old", { timeout: TIMEOUT_MS }, async (t) => {
  const { dir } = workspace(t)
  const lockPath = path.join(dir, LOCK_FILE)
  writeFileSync(lockPath, "")
  let entered = false
  const job = withCargoLock(dir, () => (entered = true), { pollMs: 10, staleAfterMs: 60_000 })
  await sleep(200)
  assert.equal(entered, false)
  const old = new Date(Date.now() - 120_000)
  utimesSync(lockPath, old, old)
  assert.equal(await job, true)
  assert.deepEqual(readdirSync(dir), [])
})

test("a failing job keeps its exit code and removes the lock", { timeout: TIMEOUT_MS }, async (t) => {
  const { dir, run } = workspace(t)
  const target = path.join(dir, "shared")
  assert.equal(await run(target, process.execPath, "-e", "process.exit(37)").closed, 37)
  assert.deepEqual(readdirSync(target), [])
  assert.notEqual(await run(target, path.join(dir, "missing-command")).closed, 0)
  assert.deepEqual(readdirSync(target), [])
})

test("release leaves a lock that now belongs to someone else", async (t) => {
  const { dir } = workspace(t)
  const lockPath = path.join(dir, LOCK_FILE)
  const other = JSON.stringify({ pid: process.pid, token: "other" })
  await withCargoLock(dir, () => writeFileSync(lockPath, other))
  assert.equal(readFileSync(lockPath, "utf8"), other)
  assert.equal(process.env.MEDIAFLICK_CARGO_LOCK_HELD === lockPath, false)
})

for (const signal of ["SIGINT", "SIGTERM"]) {
  test(`${signal} reaches the job and the lock outlives its cleanup`, { skip: process.platform === "win32", timeout: TIMEOUT_MS }, async (t) => {
    const { dir, log, events, run } = workspace(t)
    const target = path.join(dir, "shared")
    const lockPath = path.join(target, LOCK_FILE)
    const trap = `
      const fs = require("node:fs")
      process.on("${signal}", () => setTimeout(() => {
        fs.appendFileSync(process.argv[1], "locked " + fs.existsSync(process.argv[2]) + "\\n")
        process.exit(9)
      }, 200))
      fs.appendFileSync(process.argv[1], "ready\\n")
      setInterval(() => fs.existsSync(process.argv[1]) || process.exit(1), 100)
    `
    const trapped = run(target, process.execPath, "-e", trap, log, lockPath)
    await until(() => events().includes("ready"), "the trapping job")
    trapped.child.kill(signal)
    assert.equal(await trapped.closed, 9)
    assert.deepEqual(events(), ["ready", "locked true"])
    assert.equal(existsSync(lockPath), false)

    const plain = run(target, process.execPath, "-e", JOB, "plain", log, path.join(dir, "never"))
    await until(() => events().includes("enter plain"), "the plain job")
    plain.child.kill(signal)
    assert.equal(await plain.closed, 128 + os.constants.signals[signal])
    assert.equal(existsSync(lockPath), false)
  })
}
