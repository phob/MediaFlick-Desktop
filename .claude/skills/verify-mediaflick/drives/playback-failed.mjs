import { writeFileSync } from "node:fs"
import path from "node:path"
import { listProcesses } from "../scripts/platform.mjs"

const ALBUM = "Test Tones"
const ALBUM_ARTIST = "MediaFlick Fixtures"
const FAILED = "Playback failed"
const CRASHED = "The player crashed. Try again."
const TRANSLATED = { failed: "Wiedergabe fehlgeschlagen", copy: "Kopieren" }
const SECRET = "verify0secret0value"
const REPORTED = "player backend reported a playback failure"
const STAGED = path.resolve("build", "mediaflick-desktop")
const QUIET_MS = 4000
const TAIL_S = 40
const ONLY = process.env.MEDIAFLICK_VERIFY_PLAYBACK_FAILED

const logSince = (ctx, marker) => ctx.appLog().slice(marker)
const notice = (title, detail) => JSON.stringify([{ title, detail }])

function brokenServer() {
  let broken = null
  let held = null
  const waiting = []
  const streams = (url, id) => id !== null && url.pathname.toLowerCase().includes(`/videos/${id}/`)
  return {
    breakStream(id) { broken = id?.toLowerCase() ?? null },
    hold(id) { held = id.toLowerCase() },
    release() {
      held = null
      for (const resolve of waiting.splice(0)) resolve()
    },
    corruptPlaybackInfo: new Set(),
    answer(url, method) {
      if (streams(url, broken)) return { status: 200, body: Buffer.from("this is not a video\n".repeat(4096)) }
      const info = method === "POST" && url.pathname.match(/^\/Items\/([^/]+)\/PlaybackInfo$/i)
      if (info && this.corruptPlaybackInfo.has(info[1].toLowerCase())) return { status: 200, body: { MediaSources: `http://media.invalid/Audio/1/stream?static=true&api_key=${SECRET}&tag=1` } }
      return null
    },
    delay(url) {
      return streams(url, held) ? new Promise((resolve) => waiting.push(resolve)) : 0
    },
  }
}

const notices = (ctx) => ctx.app.evaluate(`[
  ...[...document.querySelectorAll('[data-sonner-toast][data-type="error"]')].map((toast) => ({
    title: toast.querySelector("[data-title]")?.textContent ?? "",
    detail: toast.querySelector("[data-description]")?.textContent ?? null,
  })),
  ...(document.getElementById("__mediaFlickDesktopErrorToast") ? [{ title: "native error toast", detail: null }] : []),
]`)

async function watchNotices(ctx, ms = QUIET_MS) {
  const until = Date.now() + ms
  let most = []
  while (Date.now() < until) {
    const now = await notices(ctx)
    if (now.length >= most.length) most = now
    await ctx.sleep(200)
  }
  return most
}

async function openMovie(ctx, movie) {
  await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.fill({ role: "textbox", name: "Search the library" }, movie.Name)
  await ctx.until(async () => (await ctx.pathname()).startsWith("/library?search="), "the search route")
  await ctx.press({ role: "link", name: `Open details for ${movie.Name}` }, { nth: 0 })
  await ctx.until(async () => (await ctx.pathname()) === `/item/${movie.Id}`, `the page of ${movie.Name}`)
}

async function startFrom(ctx, names) {
  const target = await ctx.until(async () => {
    for (const name of names) if (await ctx.exists({ role: "button", name })) return { role: "button", name }
    return null
  }, `a ${names.join(" or ")} button`, 30000)
  await ctx.press(target)
}

async function playing(ctx, movie, fromMs = 1500) {
  await ctx.until(async () => {
    const now = await ctx.player()
    return now?.active && now.itemId === movie.Id && now.positionMs > fromMs
  }, `${movie.Name} to play`, 90000)
}

async function stop(ctx, builtIn) {
  if (builtIn) await ctx.key("q", { code: "KeyQ", keyCode: 81 })
  else {
    const direct = { role: "button", name: "Stop" }
    if (await ctx.exists(direct)) await ctx.press(direct)
    else {
      await ctx.press({ role: "button", name: "More playback controls" })
      await ctx.press({ role: "menuitem", name: "Stop playback" })
    }
  }
}

const idle = (ctx, timeout = 30000) => ctx.until(async () => !(await ctx.player())?.active, "playback to end", timeout)

function endFileError(log) {
  const event = log.split("\n").filter((line) => line.includes("received raw mpv event") && line.includes('"end-file"')).at(-1)
  return event?.match(/"file_error":"([^"]*)"/)?.[1] ?? null
}

async function pickMovies(ctx, count) {
  const { Items } = await ctx.jellyfin(`/Items?userId=${ctx.account.userId}&recursive=true&includeItemTypes=Movie&isPlayed=false&sortBy=SortName&fields=MediaStreams&limit=300`)
  const names = Items.map((item) => item.Name)
  const movies = Items.filter((item) => {
    const video = item.MediaStreams?.find((stream) => stream.Type === "Video")
    return !item.UserData?.Played && !item.UserData?.PlaybackPositionTicks && video?.Codec === "h264" && video.Height <= 1080 && item.RunTimeTicks > 10 * 60 * 1e7 && names.indexOf(item.Name) === names.lastIndexOf(item.Name)
  }).slice(0, count)
  if (movies.length < count) throw new Error(`needs ${count} unplayed H.264 movies with unique names and no resume point`)
  return movies
}

export default async function playbackFailed(ctx) {
  if (!ctx.account?.signedOut) throw new Error("playback-failed needs --account SERVER --signed-out")
  const linux = process.platform === "linux"
  const report = { checks: [], cases: {} }
  const check = (ok, message, detail) => {
    report.checks.push({ ok: Boolean(ok), message, ...(detail === undefined ? {} : { detail }) })
    ctx.step(`${ok ? "ok" : "FAILED"}: ${message}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`)
  }
  const server = brokenServer()
  const proxy = await ctx.proxy({ upstream: ctx.account.server, answer: (url, method) => server.answer(url, method), delay: (url) => server.delay(url) })

  await ctx.fill({ role: "textbox", name: "Server" }, proxy.url)
  await ctx.quickConnect({ approve: true, timeout: 60000 })
  ctx.revokeAppSessionAfterRun()
  const ready = () => ctx.until(async () => {
    const status = (await ctx.api("/api/status")).body
    return status?.bootstrap?.state === "ready" && status.syncProgress?.active === false
  }, "the library sync to finish", 300000)
  await ready()
  const { client } = (await ctx.api("/api/settings")).body
  const builtIn = client.player.playerBackend === "libmpv"
  report.backend = client.player.playerBackend
  const [broken, healthy] = await pickMovies(ctx, 2)
  for (const movie of [broken, healthy]) ctx.restoreItemAfterRun(movie.Id)
  report.titles = { broken: broken.Name, healthy: healthy.Name }

  const capture = async (name) => {
    await ctx.screenshot(name)
    if (linux) ctx.displayCapture(`${name}-display`)
  }
  const observe = async (name, marker, options = {}) => {
    const shown = await watchNotices(ctx)
    const log = logSince(ctx, marker)
    const seen = { shown, reported: log.split(REPORTED).length - 1, fileError: endFileError(log) }
    report.cases[name] = seen
    await capture(options.capture ?? name)
    return seen
  }
  const expectOne = (seen, name, title, detail) => {
    check(JSON.stringify(seen.shown) === notice(title, detail), `${name}: exactly one message, "${title}" with ${detail === null ? "no detail" : JSON.stringify(detail)}`, seen.shown)
    check(seen.reported === 1, `${name}: the player reported one failure`, seen.reported)
  }
  const expectNone = (seen, name) => check(seen.shown.length === 0 && seen.reported === 0, `${name}: no message`, seen)
  const playBroken = async () => {
    server.breakStream(broken.Id)
    await openMovie(ctx, broken)
    const marker = ctx.appLog().length
    await startFrom(ctx, ["Play", "From start"])
    await ctx.until(() => /end-file reason=error/.test(logSince(ctx, marker)), "mpv to give up on the file", 60000)
    await idle(ctx)
    server.breakStream(null)
    return marker
  }

  const cases = {
    async unplayable() {
      const seen = await observe("unplayable", await playBroken(), { capture: "01-unplayable" })
      check(seen.fileError, "unplayable: mpv gave a reason", seen.fileError)
      expectOne(seen, "unplayable", FAILED, seen.fileError)
      check((await ctx.player()).active === false, "unplayable: nothing is playing")
      if (!seen.shown.length) return
      await ctx.app.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: "mediaflick-desktop://app" })
      await ctx.press({ role: "button", name: "Copy" })
      await ctx.find({ role: "button", name: "Copied" })
      const clipboard = await ctx.app.evaluate("navigator.clipboard.readText()")
      check(clipboard === `${FAILED}\n${seen.fileError}`, "unplayable: Copy puts the message and mpv's reason on the clipboard", clipboard)
      await ctx.press({ role: "button", name: "Close" })
      await ctx.until(async () => (await notices(ctx)).length === 0, "Close to remove the message", 5000)
    },
    async translated() {
      const localeFile = path.join(ctx.dataDir, "playback-failed-de.json")
      writeFileSync(localeFile, JSON.stringify({ _locale: "de", "playback.failed": TRANSLATED.failed, "common.copy": TRANSLATED.copy }))
      await ctx.relaunch({ localeFile })
      await ready()
      const seen = await observe("translated", await playBroken(), { capture: "02-translated" })
      expectOne(seen, "translated", TRANSLATED.failed, seen.fileError)
      check(await ctx.exists({ role: "button", name: TRANSLATED.copy }), "translated: the Copy button is translated too")
      await ctx.relaunch({ localeFile: null })
      await ready()
    },
    async "stop-while-loading"() {
      server.hold(healthy.Id)
      await openMovie(ctx, healthy)
      const marker = ctx.appLog().length
      await startFrom(ctx, ["Play", "From start"])
      await ctx.until(() => proxy.stats.held.some((entry) => entry.path.toLowerCase().includes(`/videos/${healthy.Id.toLowerCase()}/`)), "the stream to be held", 60000)
      await stop(ctx, builtIn)
      await idle(ctx)
      server.release()
      expectNone(await observe("stop-while-loading", marker, { capture: "03-stopped-while-loading" }), "stop while loading")
    },
    async "stop-while-playing"() {
      if (!builtIn) await ctx.relaunch().then(ready)
      await openMovie(ctx, healthy)
      const marker = ctx.appLog().length
      await startFrom(ctx, ["From start", "Play"])
      await playing(ctx, healthy)
      await ctx.revealPlayer()
      await stop(ctx, builtIn)
      await idle(ctx)
      expectNone(await observe("stop-while-playing", marker, { capture: "04-stopped" }), "stop while playing")
    },
    async "end-of-file"() {
      if (!builtIn) await ctx.relaunch().then(ready)
      const marker = await playToEnd()
      const seen = await observe("end-of-file", marker, { capture: "05-end-of-file" })
      check(/end-file reason=eof/.test(logSince(ctx, marker)), "end of file: mpv ended the file with eof")
      expectNone(seen, "end of file")
    },
    async quit() {
      if (builtIn) return
      await ctx.relaunch().then(ready)
      await openMovie(ctx, healthy)
      const marker = ctx.appLog().length
      await startFrom(ctx, ["From start", "Play"])
      await playing(ctx, healthy)
      await ctx.mpvCommand(["quit"]).catch((error) => ctx.step(`mpv closed its IPC on quit: ${error.message}`))
      await idle(ctx)
      expectNone(await observe("quit", marker, { capture: "06-quit" }), "quitting mpv")
    },
    async crash() {
      if (!builtIn || !linux) return
      await openMovie(ctx, healthy)
      const marker = ctx.appLog().length
      await startFrom(ctx, ["From start", "Play"])
      await playing(ctx, healthy)
      const pids = listProcesses().filter((row) => row.cmd.includes("--player-helper") && row.cmd.includes(STAGED)).map((row) => row.pid)
      if (pids.length !== 1) throw new Error(`expected this checkout's one player helper, found ${pids.length}`)
      process.kill(pids[0], "SIGKILL")
      await idle(ctx)
      const seen = await observe("crash", marker, { capture: "07-crashed" })
      check(seen.shown.length === seen.reported && ["[]", notice(CRASHED, null)].includes(JSON.stringify(seen.shown)), "crash: at most one message, and only the crash one", seen)
      if (seen.shown.length) await ctx.press({ role: "button", name: "Close" })
    },
    async "secret-in-detail"() {
      const album = (await ctx.jellyfin(`/Items?userId=${ctx.account.userId}&IncludeItemTypes=MusicAlbum&Recursive=true&SearchTerm=${encodeURIComponent(ALBUM)}`))
        .Items.find((item) => item.Name === ALBUM && item.AlbumArtist === ALBUM_ARTIST)
      if (!album) throw new Error(`the server has no album "${ALBUM}" by ${ALBUM_ARTIST}; add the fixture first`)
      const tracks = (await ctx.jellyfin(`/Items?userId=${ctx.account.userId}&ParentId=${album.Id}&IncludeItemTypes=Audio&Recursive=true`)).Items
      for (const track of tracks) {
        ctx.restoreItemAfterRun(track.Id)
        server.corruptPlaybackInfo.add(track.Id.toLowerCase())
      }
      await ctx.press({ role: "link", name: "Music" })
      await ctx.press({ role: "link", name: `Open details for ${ALBUM}` }, { nth: 0 })
      const marker = ctx.appLog().length
      await ctx.press({ role: "button", name: "Play" })
      await ctx.until(() => logSince(ctx, marker).includes(REPORTED), "the audio queue to fail", 30000)
      const seen = await observe("secret-in-detail", marker, { capture: "08-secret-in-detail" })
      const text = JSON.stringify(seen.shown)
      check(seen.shown.length === 1 && seen.shown[0].title === FAILED && seen.reported === 1, "secret in detail: exactly one message", seen.shown)
      check(text.includes("api_key=REDACTED") && !text.includes(SECRET), "secret in detail: the api_key value is redacted on screen", seen.shown)
      check(!logSince(ctx, marker).includes(SECRET), "secret in detail: app.log does not hold the api_key value")
    },
  }

  async function playToEnd() {
    await ctx.setResumeOnServer(healthy.Id, healthy.RunTimeTicks - TAIL_S * 1e7)
    await openMovie(ctx, healthy)
    await ctx.find({ role: "button", name: "Resume" }, { timeout: 30000 })
    const marker = ctx.appLog().length
    await ctx.press({ role: "button", name: "Resume" })
    await playing(ctx, healthy, (healthy.RunTimeTicks / 1e7 - TAIL_S + 1) * 1000)
    await idle(ctx, (TAIL_S + 60) * 1000)
    return marker
  }

  try {
    if (ONLY === "no-audio-device") {
      report.noAudioDevice = await observe("no-audio-device", await playToEnd(), { capture: "no-audio-device" })
      ctx.step(`without an audio device: ${JSON.stringify(report.noAudioDevice)}`)
    } else {
      if (linux) await ctx.audioSink()
      for (const run of Object.values(cases)) await run()
    }
  } finally {
    server.release()
    ctx.writeEvidence("playback-failed.json", report)
  }
  const failed = report.checks.filter((entry) => !entry.ok)
  if (failed.length) throw new Error(`${failed.length} playback-failed checks failed: ${failed.map((entry) => entry.message).join("; ")}`)
}
