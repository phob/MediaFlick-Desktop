import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, cpSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import net from "node:net"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { parseArgs } from "node:util"
import { readDatabaseCopy, userFileDigests } from "../../.claude/skills/verify-mediaflick/scripts/profile-state.mjs"
import { connect, sleep } from "../website/cdp.mjs"

const root = path.resolve(import.meta.dirname, "../..")
const verify = path.join(root, ".claude/skills/verify-mediaflick")
const out = path.join(root, "build/e2e/upgrade-0-2-3")
const isWindows = process.platform === "win32"
const isLinux = process.platform === "linux"

const RELEASED_ASSETS = {
  win32: {
    release: "v0.2.3",
    name: "MediaFlickDesktop-v0.2.3-windows-x64.zip",
    sha256: "5d192e5856a61e2174788cbf2d4374c97d81ec986c825a6f9dd4c1b04b8d93c3",
    schema: 25,
  },
  linux: {
    release: "v0.2.3",
    name: "MediaFlickDesktop-v0.2.3-linux-x86_64.AppImage",
    sha256: "25fbaf889a5bf6909c2c7f593521521ac6c5acb64217337570bb8edd41a7645a",
    schema: 25,
  },
}

const V26_INDEXES = [
  "series_aggregates_in_progress",
  "items_top_kind_tmdb",
  "items_top_missing_tmdb",
  "user_data_last_played_desc",
]

const { values: options } = parseArgs({
  options: {
    "app-check": { type: "boolean", default: false },
    profile: { type: "string" },
    mode: { type: "string" },
    result: { type: "string" },
    only: { type: "string" },
  },
})

const staged = path.join(root, "build", isWindows ? "mediaflick-desktop.exe" : "mediaflick-desktop")
const SCHEMA = Number(readFileSync(path.join(root, "src/library/db/migrate.rs"), "utf8").match(/^pub const SCHEMA_VERSION: i32 = (\d+);$/m)?.[1])
const PKG_VERSION = readFileSync(path.join(root, "Cargo.toml"), "utf8").match(/(?:^|\n)\[package\][\s\S]*?\nversion\s*=\s*"([^"]+)"/)?.[1]

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")
const sha256File = (file) => new Promise((resolve, reject) => {
  const digest = createHash("sha256")
  createReadStream(file).on("data", (chunk) => digest.update(chunk)).on("end", () => resolve(digest.digest("hex"))).on("error", reject)
})
const json = (value) => `${JSON.stringify(value, null, 2)}\n`
const log = (line) => console.log(`[upgrade-0-2-3] ${line}`)

function appDirs(profile) {
  if (isWindows) {
    return {
      config: path.join(profile, "Roaming/mediaflick-desktop"),
      data: path.join(profile, "Local/mediaflick-desktop"),
    }
  }
  return {
    config: path.join(profile, "config/mediaflick-desktop"),
    data: path.join(profile, "data/mediaflick-desktop"),
  }
}

function envFor(profile, binary) {
  if (isWindows) {
    return {
      ...process.env,
      USERPROFILE: path.join(profile, "home"),
      APPDATA: path.join(profile, "Roaming"),
      LOCALAPPDATA: path.join(profile, "Local"),
    }
  }
  const env = {
    ...process.env,
    HOME: path.join(profile, "home"),
    XDG_CONFIG_HOME: path.join(profile, "config"),
    XDG_DATA_HOME: path.join(profile, "data"),
    XDG_CACHE_HOME: path.join(profile, "cache"),
    XDG_STATE_HOME: path.join(profile, "state"),
  }
  if (binary === staged) {
    env.LD_LIBRARY_PATH = [path.dirname(staged), process.env.LD_LIBRARY_PATH].filter(Boolean).join(":")
    const cef = path.join(path.dirname(staged), "libcef.so")
    if (existsSync(cef)) env.LD_PRELOAD = [cef, process.env.LD_PRELOAD].filter(Boolean).join(" ")
  }
  return env
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function parseSemver(version) {
  const [withoutBuild] = version.trim().replace(/^[vV]/, "").split("+")
  const dash = withoutBuild.indexOf("-")
  const core = (dash === -1 ? withoutBuild : withoutBuild.slice(0, dash)).split(".").map(Number)
  const prerelease = dash === -1
    ? []
    : withoutBuild.slice(dash + 1).split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part))
  return { core, prerelease }
}

function compareSemver(left, right) {
  const a = parseSemver(left)
  const b = parseSemver(right)
  const len = Math.max(a.core.length, b.core.length)
  for (let index = 0; index < len; index++) {
    const diff = (a.core[index] ?? 0) - (b.core[index] ?? 0)
    if (diff !== 0) return diff
  }
  if (!a.prerelease.length && !b.prerelease.length) return 0
  if (!a.prerelease.length) return 1
  if (!b.prerelease.length) return -1
  const preLen = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < preLen; index++) {
    const x = a.prerelease[index]
    const y = b.prerelease[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (typeof x === typeof y) {
      if (x !== y) return x < y ? -1 : 1
    } else {
      return typeof x === "number" ? -1 : 1
    }
  }
  return 0
}

function parseHighlights(body) {
  const block = (body.split("\n### Highlights\n")[1] ?? "").split("\n### ")[0]
  return block
    .split("\n")
    .filter((line) => line.startsWith("- **"))
    .map((line) => {
      const [title, text] = line.slice(4).split(".** ")
      return { title: title.trim(), text: text.trim() }
    })
}

function changelogHighlights(version) {
  const changelog = readFileSync(path.join(root, "CHANGELOG.md"), "utf8").replaceAll("\r\n", "\n")
  const section = changelog.split("\n## [").find((part) => part.startsWith(`${version}]`)) ?? ""
  return parseHighlights(section)
}

function expectedHighlightsSince(seenVersion) {
  const changelog = readFileSync(path.join(root, "CHANGELOG.md"), "utf8").replaceAll("\r\n", "\n")
  return changelog
    .split("\n## [")
    .slice(1)
    .map((section) => {
      const close = section.indexOf("]")
      return close === -1 ? null : [section.slice(0, close), section.slice(close + 1)]
    })
    .filter((entry) => {
      if (!entry) return false
      const [version] = entry
      return /^\d/.test(version)
        && compareSemver(version, PKG_VERSION) <= 0
        && (seenVersion === null || compareSemver(version, seenVersion) > 0)
    })
    .map(([version, body]) => ({ version, highlights: parseHighlights(body) }))
    .filter((entry) => entry.highlights.length > 0)
    .sort((a, b) => compareSemver(b.version, a.version))
}

async function runAppCheck(profile, mode, resultFile) {
  const port = await freePort()
  const env = envFor(profile, staged)
  const child = spawn(staged, ["--remote-debugging-port", String(port), "--log-level", "debug"], {
    cwd: path.dirname(staged),
    env,
    stdio: "ignore",
  })
  const checks = []
  const check = (ok, message, detail) => checks.push({ ok: Boolean(ok), message, ...(detail === undefined ? {} : { detail }) })
  const api = async (app, method, apiPath, body) => app.evaluate(
    `fetch(${JSON.stringify(apiPath)}, { method: ${JSON.stringify(method)}, headers: { "Content-Type": "application/json" }${body ? `, body: ${JSON.stringify(JSON.stringify(body))}` : ""} }).then(async (response) => ({ status: response.status, body: await response.json().catch(() => null) }))`,
  )
  let app = null
  try {
    app = await connect(port)
    await app.send("Runtime.enable")
    let statusRes = null
    for (let attempt = 0; attempt < 60; attempt++) {
      statusRes = await api(app, "GET", "/api/status").catch(() => null)
      if (statusRes?.status === 200) break
      await sleep(500)
    }
    check(statusRes?.status === 200, "app API answers 200 on upgraded 0.2.3 profile", statusRes)

    const settingsRes = await api(app, "GET", "/api/settings")
    check(settingsRes.status === 200, "GET /api/settings answers 200", settingsRes.status)
    const client = settingsRes.body?.client ?? {}
    check(client.player?.audioPassthrough === true, "0.2.3 audio_passthrough setting is kept", client.player?.audioPassthrough)
    check(client.player?.defaultFullscreen === "windowed", "0.2.3 default_fullscreen setting is kept", client.player?.defaultFullscreen)
    check(client.application?.showScrollbars === true, "0.2.3 show_scrollbars setting is kept", client.application?.showScrollbars)

    const whatsNewRes = await api(app, "GET", "/api/settings/whats-new")
    check(whatsNewRes.status === 200, "GET /api/settings/whats-new answers 200", whatsNewRes.status)
    check(whatsNewRes.body?.version === PKG_VERSION, `whats-new reports version ${PKG_VERSION}`, whatsNewRes.body?.version)

    const releases = Array.isArray(whatsNewRes.body?.releases) ? whatsNewRes.body.releases : null
    if (mode === "seen") {
      const expected = expectedHighlightsSince("0.2.3")
      check(releases !== null && !releases.some((entry) => entry.version === "0.2.3"), "whats-new omits 0.2.3 when whats_new_version is 0.2.3", releases)
      check(releases !== null && releases.every((entry) => compareSemver(entry.version, "0.2.3") > 0 && compareSemver(entry.version, PKG_VERSION) <= 0), "every returned release is strictly newer than 0.2.3 and <= current version", releases)
      check(JSON.stringify(releases) === JSON.stringify(expected), "whats-new releases match CHANGELOG.md entries newer than 0.2.3", releases)
    } else if (mode === "unseen") {
      const expected = changelogHighlights("0.2.3")
      const entry023 = releases?.find((entry) => entry.version === "0.2.3")
      check(Boolean(entry023), "unseen upgrade includes 0.2.3 highlights", releases)
      check(JSON.stringify(entry023?.highlights) === JSON.stringify(expected), "0.2.3 highlights match CHANGELOG.md", entry023?.highlights)
      const markRes = await api(app, "POST", "/api/settings/whats-new/seen", { version: PKG_VERSION })
      check(markRes.status === 200, "POST /api/settings/whats-new/seen accepts current version", markRes.status)
      check(Array.isArray(markRes.body?.releases) && markRes.body.releases.length === 0, "whats-new clears releases after marking seen", markRes.body?.releases)
    }
  } finally {
    app?.close()
    if (!child.killed) {
      if (isWindows) {
        try {
          execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" })
        } catch {
          child.kill()
        }
      } else {
        child.kill("SIGTERM")
      }
    }
    await sleep(1500)
  }
  const passed = checks.every((item) => item.ok)
  writeFileSync(resultFile, json({ passed, mode, checks }))
  if (!passed) process.exitCode = 1
}

if (options["app-check"]) {
  if (!options.profile || !options.mode || !options.result) {
    throw new Error("--app-check requires --profile, --mode, and --result")
  }
  await runAppCheck(options.profile, options.mode, options.result)
  process.exit(process.exitCode ?? 0)
}

if (!isWindows && !isLinux) {
  throw new Error("upgrade-0-2-3 runs on Windows or Linux")
}
if (!existsSync(staged)) throw new Error(`${path.relative(root, staged)} is missing; run \`just build\``)
if (!SCHEMA) throw new Error("could not read SCHEMA_VERSION from src/library/db/migrate.rs")
if (!PKG_VERSION) throw new Error("could not read package version from Cargo.toml")

const RELEASED = RELEASED_ASSETS[process.platform]
const only = options.only ? new Set(options.only.split(",")) : null
const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim()

function findFile(dir, targetName) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const found = findFile(full, targetName)
      if (found) return found
    } else if (entry.name.toLowerCase() === targetName.toLowerCase()) {
      return full
    }
  }
  return null
}

async function releasedBinary() {
  const dir = path.join(root, "build/e2e/mediaflick-0.2.3")
  const archive = path.join(dir, RELEASED.name)
  if (!existsSync(archive) || (await sha256File(archive)) !== RELEASED.sha256) {
    mkdirSync(dir, { recursive: true })
    const url = `https://github.com/phob/MediaFlick-Desktop/releases/download/${RELEASED.release}/${RELEASED.name}`
    log(`downloading ${url}`)
    const reply = await fetch(url)
    if (!reply.ok) throw new Error(`${url}: HTTP ${reply.status}`)
    await pipeline(Readable.fromWeb(reply.body), createWriteStream(archive))
    const digest = await sha256File(archive)
    if (digest !== RELEASED.sha256) throw new Error(`${RELEASED.name} has SHA-256 ${digest}, not ${RELEASED.sha256}`)
  }
  if (isLinux) {
    execFileSync("chmod", ["+x", archive])
    return archive
  }
  const extracted = path.join(dir, "extracted")
  let exe = existsSync(extracted) ? findFile(extracted, "mediaflick-desktop.exe") : null
  if (!exe) {
    rmSync(extracted, { recursive: true, force: true })
    mkdirSync(extracted, { recursive: true })
    execFileSync("pwsh.exe", ["-NoLogo", "-NoProfile", "-Command", `Expand-Archive -Path '${archive.replace(/'/g, "''")}' -DestinationPath '${extracted.replace(/'/g, "''")}' -Force`], { stdio: "inherit" })
    exe = findFile(extracted, "mediaflick-desktop.exe")
  }
  if (!exe) throw new Error(`mediaflick-desktop.exe not found in ${archive}`)
  return exe
}

function seed023Profile(profileDir, { whatsNewVersion }) {
  rmSync(profileDir, { recursive: true, force: true })
  const { config, data } = appDirs(profileDir)
  mkdirSync(config, { recursive: true })
  mkdirSync(data, { recursive: true })
  mkdirSync(path.join(profileDir, "home"), { recursive: true })

  const prefFixture = path.join(root, "fixtures/preferences/released/0.2.0")
  for (const name of readdirSync(prefFixture)) {
    copyFileSync(path.join(prefFixture, name), path.join(config, name))
  }
  const settings = JSON.parse(readFileSync(path.join(config, "settings.json"), "utf8"))
  settings.audio_passthrough = true
  if (whatsNewVersion === undefined) delete settings.whats_new_version
  else settings.whats_new_version = whatsNewVersion
  writeFileSync(path.join(config, "settings.json"), json(settings))

  const collections = JSON.parse(readFileSync(path.join(config, "collections.json"), "utf8"))
  const posterId = collections?.accounts?.[0]?.profiles?.[0]?.customPosterId
  if (posterId) {
    mkdirSync(path.join(config, "custom-art"), { recursive: true })
    copyFileSync(path.join(root, "scripts/e2e/profile-0-2-0-poster.png"), path.join(config, "custom-art", `${posterId}.png`))
  }

  const db = new DatabaseSync(path.join(data, "library.db"))
  try {
    db.exec("PRAGMA foreign_keys = ON;")
    db.exec(readFileSync(path.join(root, "fixtures/library-db/released/schema-25.sql"), "utf8"))
    db.exec(readFileSync(path.join(root, "fixtures/library-db/released/rows-23.sql"), "utf8"))
    db.exec("UPDATE credentials SET token = NULL WHERE id = 1;")
    db.exec("DELETE FROM external_profiles;")
    db.exec("DELETE FROM legacy_item_playback_preferences;")
    db.exec("UPDATE items SET index_number_end = 4 WHERE id = 6;")
    db.exec("UPDATE user_data SET played = 1, play_count = 1, last_played_date = '2026-12-28T20:00:00.0000000Z' WHERE jellyfin_id = 'f1c70000000000000000000000000027';")
    db.exec(`INSERT INTO items (id, jellyfin_id, kind, name, original_title, sort_name, year, tmdb_id, imdb_id, genres, studios, tags, image_tags, search_genres, is_virtual, synced_at)
      VALUES (8, 'f1c70000000000000000000000000088', 'Movie', 'No TMDB Movie', 'No TMDB Movie', 'no tmdb movie', 2024, NULL, 'tt9000088', '["Drama"]', '[]', '[]', '{}', 'Drama', 0, 1794944920);`)
    db.exec(`INSERT INTO playstate_outbox (server_id, user_id, item_id, play_session_id, kind, position_ticks, is_paused, failed, play_method, device_id, payload_json, attempts, next_retry_at, revision, created_at, updated_at)
      VALUES ('f1c70000000000000000000000000001', 'f1c70000000000000000000000000002', 'f1c7000000000000000000000000000f', 'sess-1', 'progress', 120000000, 0, 0, 'DirectPlay', 'f1c70000000000000000000000000003', '{"ItemId":"f1c7000000000000000000000000000f"}', 0, 0, 1, 1794944920, 1794944920);`)
    db.exec(`PRAGMA user_version = ${RELEASED.schema};`)
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);")
  } finally {
    db.close()
  }
  return profileDir
}

function rowsDigest(db, table, columns) {
  const list = columns.map((column) => `"${column}"`).join(", ")
  const rows = db.prepare(`SELECT ${list} FROM "${table}"`).all().map((row) => JSON.stringify(columns.map((column) => {
    const value = row[column]
    return value instanceof Uint8Array ? `blob:${sha256(value)}` : typeof value === "bigint" ? value.toString() : value
  }))).sort()
  return { rows: rows.length, digest: sha256(rows.join("\n")) }
}

async function snapshot(profile, columnsFrom = null) {
  const { config, data } = appDirs(profile)
  const database = await readDatabaseCopy(data, (db) => {
    const tables = {}
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name)
    const virtual = db.prepare("SELECT name FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL TABLE%'").all().map((row) => row.name)
    for (const name of names.filter((table) => !virtual.some((owner) => table.startsWith(`${owner}_`)))) {
      const columns = db.prepare(`SELECT name FROM pragma_table_xinfo('${name}') WHERE hidden = 0`).all().map((row) => row.name)
      const held = columnsFrom?.tables[name]?.columns
      const compared = held && held.every((column) => columns.includes(column)) ? held : columns
      tables[name] = { columns, ...rowsDigest(db, name, compared) }
    }
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name)
    const hasStat1 = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'").get() !== undefined
    return {
      userVersion: db.prepare("PRAGMA user_version").get().user_version,
      quickCheck: db.prepare("PRAGMA quick_check").all().map((row) => row.quick_check),
      foreignKeyCheck: db.prepare("PRAGMA foreign_key_check").all(),
      indexes,
      hasStat1,
      tables,
    }
  })
  return { ...database, files: userFileDigests(config) }
}

function compareData(before, after, expectedSchema) {
  const checks = []
  const check = (ok, message, detail) => checks.push({ ok: Boolean(ok), message, ...(detail === undefined ? {} : { detail }) })
  check(after.userVersion === expectedSchema, `library.db is at schema ${expectedSchema}`, after.userVersion)
  check(after.quickCheck.length === 1 && after.quickCheck[0] === "ok", "quick_check is ok", after.quickCheck)
  check(after.foreignKeyCheck.length === 0, "no foreign key is broken", after.foreignKeyCheck)
  for (const [table, held] of Object.entries(before.tables)) {
    const now = after.tables[table]
    const columns = now && held.columns.every((column) => now.columns.includes(column))
    check(columns, `${table} keeps its columns`, columns ? undefined : now?.columns ?? "table gone")
    if (!columns) continue
    check(now.rows === held.rows && now.digest === held.digest, `${table} keeps all ${held.rows} rows, value for value`, now.rows === held.rows && now.digest === held.digest ? undefined : { before: held.rows, now: now.rows })
  }
  return checks
}

function runCli(binary, args, env) {
  try {
    const stdout = execFileSync(binary, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120000 })
    return { code: 0, stdout, stderr: "" }
  } catch (error) {
    return { code: error.status ?? -1, stdout: error.stdout ?? "", stderr: error.stderr ?? String(error) }
  }
}

function readLog(configDir) {
  const file = path.join(configDir, "mediaflick-desktop.log")
  return existsSync(file) ? readFileSync(file, "utf8") : ""
}

function runIsolated(args, timeoutS = 240) {
  return new Promise((resolve) => {
    const wrapper = isWindows
      ? ["pwsh.exe", ["-NoLogo", "-NoProfile", "-File", path.join(verify, "scripts/isolate-windows.ps1"), ...args]]
      : ["bash", [path.join(verify, "scripts/isolate-linux.sh"), ...args]]
    const child = spawn(wrapper[0], wrapper[1], {
      cwd: root,
      env: { ...process.env, MEDIAFLICK_VERIFY_HARD_TIMEOUT: String(timeoutS) },
      stdio: ["ignore", "pipe", "pipe"],
    })
    const chunks = []
    child.stdout.on("data", (chunk) => chunks.push(chunk))
    child.stderr.on("data", (chunk) => chunks.push(chunk))
    child.once("exit", (code) => resolve({ code: code ?? -1, output: Buffer.concat(chunks).toString("utf8") }))
  })
}

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const released = await releasedBinary()

const report = {
  generatedAt: new Date().toISOString(),
  platform: process.platform,
  git: { head: git("rev-parse", "HEAD"), branch: git("rev-parse", "--abbrev-ref", "HEAD"), dirty: git("status", "--porcelain") !== "" },
  schema: SCHEMA,
  packageVersion: PKG_VERSION,
  builds: {
    staged: { path: path.relative(root, staged), modified: statSync(staged).mtime.toISOString(), sha256: await sha256File(staged) },
    released: { release: RELEASED.release, path: path.relative(root, released), sha256: RELEASED.sha256 },
  },
  scenarios: [],
  failures: [],
}

let migratedProfile = null

const SCENARIOS = [
  {
    id: "1-seed-0.2.3-valid",
    title: "Released v0.2.3 opens the seeded schema-25 profile cleanly without modifying rows",
    run: async () => {
      const profile = seed023Profile(path.join(out, "1-seed-0.2.3-valid/profile"), { whatsNewVersion: "0.2.3" })
      const before = await snapshot(profile)
      const res = runCli(released, ["--library-stats", "--log-level", "debug"], envFor(profile, released))
      const after = await snapshot(profile, before)
      const appLog = readLog(appDirs(profile).config)
      const checks = [
        { ok: res.code === 0, message: "released v0.2.3 --library-stats exits 0", detail: res.code === 0 ? undefined : res.stderr.trim() },
        { ok: !/recreating the .*library database/.test(appLog), message: "v0.2.3 recreates nothing" },
        ...compareData(before, after, RELEASED.schema),
      ]
      return { passed: checks.every((item) => item.ok), checks }
    },
  },
  {
    id: "2-presync-migrate-25-to-26",
    title: "This build migrates schema 25 -> 26 row-for-row with new indexes, ANALYZE, and idempotent reopen",
    run: async () => {
      const profile = seed023Profile(path.join(out, "2-presync-migrate-25-to-26/profile"), { whatsNewVersion: "0.2.3" })
      const before = await snapshot(profile)
      const first = runCli(staged, ["--library-stats", "--log-level", "debug"], envFor(profile, staged))
      const after = await snapshot(profile, before)
      const appLog = readLog(appDirs(profile).config)
      const second = runCli(staged, ["--library-stats", "--log-level", "debug"], envFor(profile, staged))
      const afterSecond = await snapshot(profile, before)
      const secondLog = readLog(appDirs(profile).config)
      const secondMigrations = secondLog.match(/library schema migrated/g) ?? []
      const checks = [
        { ok: first.code === 0, message: "first --library-stats exits 0", detail: first.code === 0 ? undefined : first.stderr.trim() },
        { ok: new RegExp(`library schema migrated ${RELEASED.schema} → ${SCHEMA}`).test(appLog), message: `log records ${RELEASED.schema} -> ${SCHEMA} migration` },
        { ok: !/recreating the .*library database/.test(appLog), message: "log records no recreation" },
        ...compareData(before, after, SCHEMA),
        ...V26_INDEXES.map((index) => ({ ok: after.indexes.includes(index), message: `schema 26 index ${index} exists` })),
        { ok: after.hasStat1, message: "ANALYZE populated sqlite_stat1" },
        { ok: JSON.stringify(after.files) === JSON.stringify(before.files), message: "all user JSON files and custom-art stay untouched" },
        { ok: second.code === 0, message: "second --library-stats exits 0", detail: second.code === 0 ? undefined : second.stderr.trim() },
        { ok: secondMigrations.length === 0, message: "reopen does not migrate a second time", detail: secondMigrations.length },
        ...compareData(before, afterSecond, SCHEMA),
      ]
      migratedProfile = profile
      return { passed: checks.every((item) => item.ok), checks }
    },
  },
  {
    id: "3-app-upgrade-whats-new-seen",
    title: "Upgrading from 0.2.3 with whats_new_version='0.2.3' keeps choices and does not re-show 0.2.3 highlights",
    run: async () => {
      const dir = path.join(out, "3-app-upgrade-whats-new-seen")
      const profile = seed023Profile(path.join(dir, "profile"), { whatsNewVersion: "0.2.3" })
      const before = await snapshot(profile)
      const resultFile = path.join(dir, "app-check.json")
      const isolated = await runIsolated([process.execPath, import.meta.filename, "--app-check", "--profile", profile, "--mode", "seen", "--result", resultFile])
      writeFileSync(path.join(dir, "wrapper.log"), isolated.output)
      const appCheck = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, "utf8")) : { passed: false, checks: [{ ok: false, message: `isolated run exited ${isolated.code}`, detail: isolated.output.slice(-400) }] }
      const after = await snapshot(profile, before)
      const appLog = readLog(appDirs(profile).config)
      const settings = JSON.parse(readFileSync(path.join(appDirs(profile).config, "settings.json"), "utf8"))
      const checks = [
        ...appCheck.checks,
        { ok: settings.whats_new_version === "0.2.3", message: "settings.json preserves whats_new_version='0.2.3'", detail: settings.whats_new_version },
        { ok: JSON.stringify(after.files) === JSON.stringify(before.files), message: "startup leaves user JSON files untouched" },
        { ok: !/recreating the .*library database/.test(appLog), message: "app log shows no recreation" },
        ...compareData(before, after, SCHEMA),
      ]
      return { passed: isolated.code === 0 && checks.every((item) => item.ok), checks }
    },
  },
  {
    id: "4-app-upgrade-whats-new-unseen",
    title: "Upgrading a schema-25 profile without whats_new_version offers 0.2.3 highlights and persists dismissal",
    run: async () => {
      const dir = path.join(out, "4-app-upgrade-whats-new-unseen")
      const profile = seed023Profile(path.join(dir, "profile"), { whatsNewVersion: undefined })
      const before = await snapshot(profile)
      const resultFile = path.join(dir, "app-check.json")
      const isolated = await runIsolated([process.execPath, import.meta.filename, "--app-check", "--profile", profile, "--mode", "unseen", "--result", resultFile])
      writeFileSync(path.join(dir, "wrapper.log"), isolated.output)
      const appCheck = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, "utf8")) : { passed: false, checks: [{ ok: false, message: `isolated run exited ${isolated.code}`, detail: isolated.output.slice(-400) }] }
      const after = await snapshot(profile, before)
      const settings = JSON.parse(readFileSync(path.join(appDirs(profile).config, "settings.json"), "utf8"))
      const checks = [
        ...appCheck.checks,
        { ok: settings.whats_new_version === PKG_VERSION, message: `settings.json persisted whats_new_version='${PKG_VERSION}'`, detail: settings.whats_new_version },
        { ok: settings.audio_passthrough === true, message: "settings.json kept audio_passthrough after saving whats_new_version", detail: settings.audio_passthrough },
        ...compareData(before, after, SCHEMA),
      ]
      return { passed: isolated.code === 0 && checks.every((item) => item.ok), checks }
    },
  },
  {
    id: "5-way-back-0.2.3-refuses-schema-26",
    title: "Released v0.2.3 refuses the migrated schema-26 library.db untouched and this build reopens it cleanly",
    run: async () => {
      const profile = path.join(out, "5-way-back-0.2.3-refuses-schema-26/profile")
      if (!migratedProfile) {
        const tmp = seed023Profile(profile, { whatsNewVersion: "0.2.3" })
        const prep = runCli(staged, ["--library-stats"], envFor(tmp, staged))
        if (prep.code !== 0) throw new Error(`could not prepare schema-26 profile: ${prep.stderr}`)
      } else {
        cpSync(migratedProfile, profile, { recursive: true })
      }
      const dbFile = path.join(appDirs(profile).data, "library.db")
      const beforeBytes = await sha256File(dbFile)
      const back = runCli(released, ["--library-stats"], envFor(profile, released))
      const afterBytes = await sha256File(dbFile)
      const forward = runCli(staged, ["--library-stats"], envFor(profile, staged))
      const checks = [
        { ok: back.code !== 0, message: "released v0.2.3 refuses schema-26 library.db", detail: back.code },
        { ok: /newer MediaFlick/i.test(back.stderr) && /left as it was/i.test(back.stderr), message: "v0.2.3 refusal names a newer MediaFlick and says the file was left as it was", detail: back.stderr.trim() },
        { ok: !/remove library\.db|delete library\.db/i.test(back.stderr), message: "v0.2.3 refusal does not tell the user to delete library.db" },
        { ok: afterBytes === beforeBytes, message: "v0.2.3 left library.db byte-for-byte untouched" },
        { ok: forward.code === 0, message: "this build still opens the untouched schema-26 library.db cleanly", detail: forward.code === 0 ? undefined : forward.stderr.trim() },
      ]
      return { passed: checks.every((item) => item.ok), checks }
    },
  },
  {
    id: "6-newer-schema-refused",
    title: "This build refuses a schema-27 library.db untouched",
    run: async () => {
      const profile = seed023Profile(path.join(out, "6-newer-schema-refused/profile"), { whatsNewVersion: "0.2.3" })
      const dbFile = path.join(appDirs(profile).data, "library.db")
      const db = new DatabaseSync(dbFile)
      try {
        db.exec(`PRAGMA user_version = ${SCHEMA + 1};`)
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);")
      } finally {
        db.close()
      }
      const beforeBytes = await sha256File(dbFile)
      const run = runCli(staged, ["--library-stats"], envFor(profile, staged))
      const afterBytes = await sha256File(dbFile)
      const checks = [
        { ok: run.code !== 0, message: `this build refuses schema ${SCHEMA + 1}`, detail: run.code },
        { ok: /newer MediaFlick/i.test(run.stderr) && /left as it was/i.test(run.stderr), message: "refusal says a newer MediaFlick wrote library.db and left it as it was", detail: run.stderr.trim() },
        { ok: afterBytes === beforeBytes, message: "library.db is byte-for-byte untouched" },
      ]
      return { passed: checks.every((item) => item.ok), checks }
    },
  },
]

for (const scenario of SCENARIOS) {
  if (only && !only.has(scenario.id)) continue
  let result
  try {
    result = await scenario.run()
  } catch (error) {
    result = { passed: false, error: error.message, checks: [] }
  }
  const failedChecks = (result.checks ?? []).filter((item) => !item.ok).map((item) => item.message)
  const entry = { id: scenario.id, title: scenario.title, ...result, ...(failedChecks.length && !result.error ? { error: failedChecks.join("; ") } : {}) }
  report.scenarios.push(entry)
  if (!entry.passed) report.failures.push(`${scenario.id}: ${entry.error ?? "failed"}`)
  log(`${scenario.id}: ${entry.passed ? "passed" : `FAILED ${entry.error ?? ""}`}`)
  writeFileSync(path.join(out, "report.json"), json(report))
}

log(`report: ${path.relative(root, path.join(out, "report.json"))}`)
for (const scenario of report.scenarios) log(`  ${scenario.passed ? "ok  " : "FAIL"} ${scenario.id}`)
if (report.failures.length) process.exitCode = 1
