import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"

const USER_ID = "00000000000000000000000000000001"
const SERVER_ID = "11111111111111111111111111111111"
const DEVICE_ID = "verify-startup-boot-device"
const LIB_MOVIES_ID = "22222222222222222222222222222221"
const LIB_SHOWS_ID = "22222222222222222222222222222222"
const FIRST_MOVIE_ID = "10000000000000000000000000000001"
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
  "base64",
)

function generateSampleMp4(targetPath) {
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f", "lavfi", "-i", "testsrc=duration=6:size=320x180:rate=24",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
      "-c:a", "aac", "-movflags", "+faststart",
      targetPath,
    ],
    { stdio: "pipe" },
  )
  return readFileSync(targetPath)
}

function startMockServer(videoBuf) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1")
    const p = url.pathname

    if (p === "/System/Info/Public") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ ServerName: "LoopbackVerify", Version: "10.11.5", Id: SERVER_ID }))
      return
    }
    if (p === "/Users/Me" || p === `/Users/${USER_ID}`) {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ Id: USER_ID, Name: "VerifyUser", Policy: { IsAdministrator: true, EnableAllFolders: true } }))
      return
    }
    if (p === "/MediaFlick/info") {
      res.writeHead(404, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ error: "not installed" }))
      return
    }
    if (p === `/Users/${USER_ID}/Views` || p === "/UserViews") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({
        Items: [
          { Id: LIB_MOVIES_ID, Name: "Movies", CollectionType: "movies" },
          { Id: LIB_SHOWS_ID, Name: "TV Shows", CollectionType: "tvshows" },
        ],
        TotalRecordCount: 2,
      }))
      return
    }
    if (p.includes("/Images/")) {
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": TINY_PNG.length })
      res.end(TINY_PNG)
      return
    }
    if (/^\/Items\/[0-9a-f]{32}\/PlaybackInfo$/i.test(p)) {
      const id = p.split("/")[2]
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({
        PlaySessionId: "verify-startup-session",
        MediaSources: [{
          Id: id,
          Container: "mp4",
          SupportsDirectPlay: true,
          SupportsDirectStream: true,
          SupportsTranscoding: false,
          RunTimeTicks: 60_000_000,
          MediaStreams: [
            { Type: "Video", Index: 0, Codec: "h264", Width: 320, Height: 180 },
            { Type: "Audio", Index: 1, Codec: "aac", Channels: 2 },
          ],
        }],
      }))
      return
    }
    if (/^\/Videos\/[0-9a-f]{32}\/stream\.mp4$/i.test(p)) {
      const range = req.headers.range
      if (range && range.startsWith("bytes=")) {
        const [startStr, endStr] = range.slice(6).split("-")
        const start = Number(startStr) || 0
        const end = endStr ? Math.min(Number(endStr), videoBuf.length - 1) : videoBuf.length - 1
        const slice = videoBuf.subarray(start, end + 1)
        res.writeHead(206, {
          "Content-Type": "video/mp4",
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes ${start}-${end}/${videoBuf.length}`,
          "Content-Length": slice.length,
        })
        res.end(slice)
      } else {
        res.writeHead(200, {
          "Content-Type": "video/mp4",
          "Accept-Ranges": "bytes",
          "Content-Length": videoBuf.length,
        })
        res.end(videoBuf)
      }
      return
    }
    if (p.startsWith("/Sessions/Playing")) {
      res.writeHead(204)
      res.end()
      return
    }
    if (p.endsWith("/MediaSegments") || p.includes("/MediaSegments/")) {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ Items: [], TotalRecordCount: 0 }))
      return
    }
    if (p === "/Shows/NextUp" || p === "/Shows/Upcoming" || p === "/Items" || p === `/Users/${USER_ID}/Items`) {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ Items: [], TotalRecordCount: 0 }))
      return
    }
    if (p.endsWith("/LocalTrailers")) {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end("[]")
      return
    }
    if (/^\/Items\/[0-9a-f]{32}$/i.test(p) || /^\/Users\/[0-9a-f]{32}\/Items\/[0-9a-f]{32}$/i.test(p)) {
      const id = p.split("/").pop()
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({
        Id: id,
        Name: "Loopback Movie 1",
        Type: "Movie",
        RunTimeTicks: 60_000_000,
        Overview: "Loopback startup verification title.",
        MediaSources: [{
          Id: id,
          Container: "mp4",
          SupportsDirectPlay: true,
          MediaStreams: [
            { Type: "Video", Index: 0, Codec: "h264", Width: 320, Height: 180 },
            { Type: "Audio", Index: 1, Codec: "aac", Channels: 2 },
          ],
        }],
      }))
      return
    }
    res.writeHead(404, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: `unhandled ${p}` }))
  })

  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      })
    })
  })
}

function seedAuthenticatedProfile(dataDir, serverUrl, token) {
  const db = new DatabaseSync(path.join(dataDir, "library.db"))
  const now = Math.floor(Date.now() / 1000)
  const genres = ["Action", "Drama", "Sci-Fi", "Comedy", "Thriller", "Horror"]
  db.exec("BEGIN IMMEDIATE")
  db.prepare(
    `INSERT OR REPLACE INTO credentials (id, server_url, user_id, user_name, server_id, device_id, token, updated_at)
     VALUES (1, ?, ?, 'VerifyUser', ?, ?, ?, ?)`,
  ).run(serverUrl, USER_ID, SERVER_ID, DEVICE_ID, token, now)
  db.prepare(
    `INSERT OR REPLACE INTO libraries (id, name, collection_type, position, primary_image_tag, membership)
     VALUES (?, 'Movies', 'movies', 0, 'libtag1', 'current')`,
  ).run(LIB_MOVIES_ID)
  db.prepare(
    `INSERT OR REPLACE INTO libraries (id, name, collection_type, position, primary_image_tag, membership)
     VALUES (?, 'TV Shows', 'tvshows', 1, 'libtag2', 'current')`,
  ).run(LIB_SHOWS_ID)
  for (const [key, value] of [
    ["sync.bootstrap_done", "1"],
    ["sync.catalog_ready", "1"],
    ["sync.bootstrap_offset", "60"],
    ["sync.bootstrap_total", "60"],
    ["sync.bootstrap_at", String(now)],
    ["sync.completed_at", new Date(now * 1000).toISOString()],
    ["sync.watermark", new Date(now * 1000).toISOString()],
    ["sync.identity_sweep_at", String(now)],
  ]) {
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value)
  }
  const insItem = db.prepare(
    `INSERT INTO items (
      jellyfin_id, kind, name, original_title, sort_name, year, premiere_date,
      runtime_ticks, community_rating, official_rating, parent_id, genres, studios, tags,
      image_tags, primary_image_tag, backdrop_image_tag, search_genres, date_created,
      date_last_saved, is_virtual, synced_at
    ) VALUES (?, 'Movie', ?, ?, ?, ?, '2024-06-15T00:00:00Z', 60000000, 8.2, 'PG-13', ?, ?, '["Studio"]', '[]', '{"Primary":"p1"}', 'p1', 'bd1', ?, ?, ?, 0, ?)`,
  )
  const insItemLib = db.prepare("INSERT OR IGNORE INTO item_libraries (library_id, item_id) VALUES (?, ?)")
  for (let i = 1; i <= 60; i++) {
    const id = ("10" + i.toString(16).padStart(30, "0")).slice(0, 32)
    const g1 = genres[i % genres.length]
    const g2 = genres[(i + 2) % genres.length]
    const created = new Date(Date.now() - i * 3600_000).toISOString()
    insItem.run(id, `Loopback Movie ${i}`, `Loopback Movie ${i}`, `loopback movie ${String(i).padStart(3, "0")}`, 2000 + (i % 25), LIB_MOVIES_ID, JSON.stringify([g1, g2]), `${g1} ${g2}`, created, created, now)
    insItemLib.run(LIB_MOVIES_ID, id)
  }
  db.exec("ANALYZE; COMMIT;")
  db.close()
}

async function probeMediaAndScrollbars(app) {
  return app.evaluate(`(() => {
    const iframe = document.createElement('iframe')
    iframe.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:120px;height:120px;border:0;'
    document.body.appendChild(iframe)
    const doc = iframe.contentDocument
    const nativeProbe = doc.createElement('div')
    nativeProbe.style.cssText = 'width:100px;height:100px;overflow:scroll;'
    const nativeInner = doc.createElement('div')
    nativeInner.style.cssText = 'width:200px;height:200px;'
    nativeProbe.appendChild(nativeInner)
    doc.body.appendChild(nativeProbe)
    const nativeScrollbarWidth = nativeProbe.offsetWidth - nativeProbe.clientWidth
    const nativeScrollbarHeight = nativeProbe.offsetHeight - nativeProbe.clientHeight
    iframe.remove()
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:100px;height:100px;overflow:scroll;'
    const inner = document.createElement('div')
    inner.style.cssText = 'width:200px;height:200px;'
    probe.appendChild(inner)
    document.body.appendChild(probe)
    const scrollbarWidth = probe.offsetWidth - probe.clientWidth
    const scrollbarHeight = probe.offsetHeight - probe.clientHeight
    probe.remove()
    return {
      nativeScrollbarWidth,
      nativeScrollbarHeight,
      scrollbarWidth,
      scrollbarHeight,
      pointerFine: window.matchMedia('(pointer: fine)').matches,
      hoverHover: window.matchMedia('(hover: hover)').matches,
    }
  })()`)
}

async function playAndStop(ctx, label) {
  const result = await ctx.app.evaluate(`(async () => {
    const playResp = await fetch('/api/play', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemId: ${JSON.stringify(FIRST_MOVIE_ID)}, resume: false }),
    })
    if (!playResp.ok) throw new Error('POST /api/play failed: ' + playResp.status)
    let activeSnapshot = null
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      activeSnapshot = await (await fetch('/api/player/state')).json()
      if (activeSnapshot.active && activeSnapshot.positionMs > 500) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await fetch('/api/player/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'stop' }),
    })
    let stoppedState = null
    const stopDeadline = Date.now() + 8000
    while (Date.now() < stopDeadline) {
      stoppedState = await (await fetch('/api/player/state')).json()
      if (!stoppedState.active) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return { activeSnapshot, stoppedState }
  })()`)
  ctx.check(
    Boolean(result.activeSnapshot?.active) && result.activeSnapshot.positionMs > 500,
    `${label} playback advances past 500 ms`,
  )
  ctx.check(result.stoppedState?.active === false, `${label} playback stops cleanly`)
  return {
    positionMs: result.activeSnapshot.positionMs,
    durationMs: result.activeSnapshot.durationMs,
    stopped: !result.stoppedState.active,
  }
}

export default async function startupBoot(ctx) {
  const workDir = mkdtempSync(path.join(os.tmpdir(), "mf-startup-boot-"))
  const mp4Path = path.join(workDir, "sample.mp4")
  const wrapperPath = path.join(workDir, "mpv-wrapper.sh")
  const mockToken = `loopback-${randomBytes(8).toString("hex")}`
  let mock = null

  const privateAccountAccessed = Boolean(ctx.account)
  ctx.check(!privateAccountAccessed, "startup-boot never runs with a private --account session")
  const report = {
    privateAccountAccessed,
    checks: {},
  }

  try {
    const coldPageErrors = []
    ctx.app.on("Runtime.exceptionThrown", (params) => {
      coldPageErrors.push(params?.exceptionDetails?.text ?? "exception")
    })

    await ctx.until("document.title === 'Sign in — MediaFlick'", "cold sign-in screen", 30000)
    await ctx.until(() => ctx.windowShown(), "cold sign-in window shown", 15000)
    ctx.check(ctx.windowShown() === true, "cold sign-in window is shown")
    await ctx.screenshot("01-cold-signin")

    const coldImages = await ctx.app.evaluate(`(() => {
      const imgs = [...document.querySelectorAll('img')]
      const broken = imgs.filter((img) => !img.complete || img.naturalWidth === 0).map((img) => img.src)
      return { total: imgs.length, broken }
    })()`)
    ctx.check(coldImages.broken.length === 0, "cold sign-in has zero broken images")
    ctx.check(coldPageErrors.length === 0, "cold sign-in has zero page errors")
    report.checks.coldSignIn = {
      windowShown: true,
      images: coldImages,
      pageErrors: coldPageErrors,
    }

    const assetCheck = await ctx.app.evaluate(`(async () => {
      const rootResp = await fetch('/')
      const idxResp = await fetch('/index.html')
      const html = await idxResp.text()
      const assetUrls = [...html.matchAll(/(?:src|href)="(\\/assets\\/[^"]+)"/g)].map((m) => m[1])
      const assets = []
      let entryHasBase64Png = false
      for (const u of assetUrls) {
        const r = await fetch(u)
        const text = u.endsWith('.js') ? await r.text() : ''
        if (u.endsWith('.js') && text.includes('data:image/png;base64,')) entryHasBase64Png = true
        assets.push({
          url: u,
          status: r.status,
          cacheControl: r.headers.get('cache-control'),
          contentType: r.headers.get('content-type'),
        })
      }
      const missing = await fetch('/assets/nonexistent-e2e-probe.js')
      return {
        root: { status: rootResp.status, cacheControl: rootResp.headers.get('cache-control') },
        indexHtml: { status: idxResp.status, cacheControl: idxResp.headers.get('cache-control') },
        assets,
        entryHasBase64Png,
        missingStatus: missing.status,
        rawPathTraversalNote:
          'Fetch normalizes /assets/../index.html before the custom scheme handler; raw traversal rejection (404) is covered by Rust unit test shell::cef::api::tests::hashed_ui_assets_are_immutable_while_html_is_no_store_and_missing_assets_404',
      }
    })()`)
    ctx.check(assetCheck.root.cacheControl === "no-store", "/ returns Cache-Control: no-store")
    ctx.check(assetCheck.indexHtml.cacheControl === "no-store", "/index.html returns Cache-Control: no-store")
    ctx.check(assetCheck.assets.length >= 2, "index.html references content-hashed /assets/* entries")
    for (const asset of assetCheck.assets) {
      ctx.check(
        asset.status === 200 && asset.cacheControl === "public, max-age=31536000, immutable",
        `hashed asset ${asset.url} serves 200 with immutable cache header`,
      )
    }
    ctx.check(assetCheck.entryHasBase64Png === false, "entry JS contains zero data:image/png;base64, URIs")
    ctx.check(assetCheck.missingStatus === 404, "missing /assets/* path returns 404")
    report.checks.assetCacheHeaders = assetCheck

    const videoBuf = generateSampleMp4(mp4Path)
    mock = await startMockServer(videoBuf)

    await ctx.relaunch({
      beforeLaunch: () => {
        seedAuthenticatedProfile(ctx.dataDir, mock.url, mockToken)
        writeFileSync(ctx.configFile("settings.json"), JSON.stringify({ whats_new_seen: true }, null, 2))
      },
    })

    const warmPageErrors = []
    const assetResponses = []
    await ctx.app.send("Network.enable")
    ctx.app.on("Runtime.exceptionThrown", (params) => {
      warmPageErrors.push(params?.exceptionDetails?.text ?? "exception")
    })
    ctx.app.on("Network.responseReceived", (params) => {
      const url = params?.response?.url ?? ""
      if (url.includes("/assets/")) {
        assetResponses.push({
          url,
          status: params.response.status,
          cacheControl: params.response.headers?.["Cache-Control"] ?? params.response.headers?.["cache-control"] ?? null,
        })
      }
    })

    await ctx.until("!document.querySelector('.loading-screen') && !!document.querySelector('.home-page')", "warm Home screen", 25000)
    await ctx.until(() => ctx.windowShown(), "warm Home window shown", 15000)
    ctx.check(ctx.windowShown() === true, "warm Home window is shown")
    await ctx.screenshot("02-warm-home")

    const warmImages = await ctx.app.evaluate(`(() => {
      const imgs = [...document.querySelectorAll('img')]
      const checked = imgs.filter((img) => img.complete)
      const broken = checked.filter((img) => img.naturalWidth === 0).map((img) => img.src)
      return { total: imgs.length, checked: checked.length, broken }
    })()`)
    ctx.check(warmImages.broken.length === 0, "warm Home has zero broken loaded images")
    ctx.check(warmPageErrors.length === 0, "warm Home has zero page errors")

    const startupApi = await ctx.api("/api/startup?home=1")
    ctx.check(startupApi.status === 200 && startupApi.body?.status?.authenticated === true, "/api/startup?home=1 returns 200 authenticated")

    const defaultProbe = await probeMediaAndScrollbars(ctx.app)
    ctx.check(
      defaultProbe.nativeScrollbarWidth === 0 && defaultProbe.nativeScrollbarHeight === 0 && defaultProbe.scrollbarWidth === 0 && defaultProbe.scrollbarHeight === 0,
      "renderer inherits --hide-scrollbars when show_scrollbars is false (unstyled iframe nativeScrollbarWidth=0, scrollbarWidth=0)",
    )
    ctx.check(
      defaultProbe.pointerFine === true && defaultProbe.hoverHover === true,
      "OSR renderer inherits --blink-settings pointer:fine and hover:hover media queries",
    )
    report.checks.warmLibmpv = {
      windowShown: true,
      images: warmImages,
      startupApiStatus: startupApi.status,
      rendererSwitchInheritance: {
        ...defaultProbe,
      },
    }

    const scrollResult = await ctx.app.evaluate(`(async () => {
      const vp = document.querySelector('.content-viewport')
      if (!vp) throw new Error('missing .content-viewport')
      const beforeMax = vp.scrollHeight - vp.clientHeight
      const target = Math.min(480, Math.max(120, Math.floor(beforeMax / 2)))
      vp.scrollTop = target
      vp.dispatchEvent(new Event('scroll'))
      await new Promise((resolve) => setTimeout(resolve, 120))
      const savedTop = vp.scrollTop
      const cardLink = document.querySelector('a[href^="/item/"]')
      if (!cardLink) throw new Error('missing /item/ card link on Home')
      cardLink.click()
      for (let i = 0; i < 60; i++) {
        if (location.pathname.startsWith('/item/')) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
      const onDetailTop = vp.scrollTop
      history.back()
      for (let i = 0; i < 80; i++) {
        if (location.pathname === '/' && Math.abs(vp.scrollTop - savedTop) <= 4) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      return { savedTop, onDetailTop, restoredTop: vp.scrollTop, pathAfterBack: location.pathname }
    })()`)
    ctx.check(
      scrollResult.savedTop >= 100 && Math.abs(scrollResult.restoredTop - scrollResult.savedTop) <= 10,
      "Home scroll position restores after navigating to detail and back",
    )
    report.checks.scrollRestoration = scrollResult

    const routeResults = []
    for (const route of ["/settings/player", "/library", "/collections", "/discover", "/calendar"]) {
      const res = await ctx.app.evaluate(`(async () => {
        history.pushState({}, '', ${JSON.stringify(route)})
        window.dispatchEvent(new PopStateEvent('popstate'))
        await new Promise((resolve) => setTimeout(resolve, 450))
        return { path: location.pathname, textLen: document.body.innerText.trim().length }
      })()`)
      routeResults.push({ route, ...res })
      if (route === "/settings/player") {
        const settingsCheck = await ctx.app.evaluate(`(async () => {
          const data = await (await fetch('/api/settings')).json()
          const deadline = Date.now() + 5000
          let versionBadge = null
          while (Date.now() < deadline) {
            const badges = [...document.querySelectorAll('[data-slot="badge"]')]
            versionBadge = badges.find((el) => data.capabilities?.libmpvVersion && el.textContent?.includes(data.capabilities.libmpvVersion))
            if (versionBadge) break
            await new Promise((resolve) => setTimeout(resolve, 100))
          }
          const vp = document.querySelector('.content-viewport')
          if (vp) vp.scrollTop = 0
          if (versionBadge) versionBadge.scrollIntoView({ block: 'center', behavior: 'instant' })
          await new Promise((resolve) => setTimeout(resolve, 150))
          const rect = versionBadge ? versionBadge.getBoundingClientRect().toJSON() : null
          return {
            libmpv: data.capabilities?.libmpv,
            libmpvVersion: data.capabilities?.libmpvVersion,
            libmpvBuildFlagsLen: data.capabilities?.libmpvBuildFlags?.length ?? 0,
            mpvVersion: data.client?.player?.mpvVersion,
            renderedLibmpvVersion: Boolean(versionBadge),
            badgeVisibleInViewport: Boolean(rect && rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight),
          }
        })()`)
        ctx.check(
          Boolean(settingsCheck.libmpvVersion) && Boolean(settingsCheck.mpvVersion) && settingsCheck.renderedLibmpvVersion && settingsCheck.badgeVisibleInViewport,
          "/settings/player visibly renders probed libmpvVersion and returns mpvVersion",
        )
        await ctx.screenshot("03-settings-player-libmpv")
        report.checks.settingsPlayerLibmpv = settingsCheck
      }
    }
    const failedChunks = assetResponses.filter((r) => r.status >= 400 && !r.url.includes("nonexistent-e2e-probe.js"))
    ctx.check(failedChunks.length === 0, "lazy route navigation has zero chunk load errors")
    report.checks.lazyRoutes = { routes: routeResults, assetCount: assetResponses.length, failedChunks }

    report.checks.libmpvPlayback = await playAndStop(ctx, "built-in libmpv")

    writeFileSync(wrapperPath, "#!/bin/sh\nexec /usr/bin/mpv \"$@\"\n")
    chmodSync(wrapperPath, 0o755)

    await ctx.relaunch({
      beforeLaunch: () => {
        writeFileSync(
          ctx.configFile("settings.json"),
          JSON.stringify({ show_scrollbars: true, player_backend: "mpv", mpv_path: "/usr/bin/mpv", whats_new_seen: true }, null, 2),
        )
      },
    })

    await ctx.until("!document.querySelector('.loading-screen') && !!document.querySelector('.home-page')", "relaunch Home screen (show_scrollbars=true, external mpv)", 25000)
    await ctx.until(() => ctx.windowShown(), "relaunch window shown", 15000)

    const shownProbe = await probeMediaAndScrollbars(ctx.app)
    ctx.check(
      shownProbe.nativeScrollbarWidth > 0 && shownProbe.nativeScrollbarHeight > 0 && shownProbe.scrollbarWidth > 0 && shownProbe.scrollbarHeight > 0,
      "renderer omits --hide-scrollbars and shows visible scrollbars when show_scrollbars is true",
    )

    const externalSettingsCheck = await ctx.app.evaluate(`(async () => {
      history.pushState({}, '', '/settings/player')
      window.dispatchEvent(new PopStateEvent('popstate'))
      const data = await (await fetch('/api/settings')).json()
      const deadline = Date.now() + 5000
      let versionBadge = null
      while (Date.now() < deadline) {
        const badges = [...document.querySelectorAll('[data-slot="badge"]')]
        versionBadge = badges.find((el) => data.client?.player?.mpvVersion && el.textContent?.includes(data.client.player.mpvVersion))
        if (versionBadge) break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      if (versionBadge) versionBadge.scrollIntoView({ block: 'center', behavior: 'instant' })
      await new Promise((resolve) => setTimeout(resolve, 150))
      const rect = versionBadge ? versionBadge.getBoundingClientRect().toJSON() : null
      return {
        mpvVersion: data.client?.player?.mpvVersion,
        renderedMpvVersion: Boolean(versionBadge),
        badgeVisibleInViewport: Boolean(rect && rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight),
      }
    })()`)
    ctx.check(
      Boolean(externalSettingsCheck.mpvVersion) && externalSettingsCheck.renderedMpvVersion && externalSettingsCheck.badgeVisibleInViewport,
      "/settings/player visibly renders probed external mpvVersion",
    )
    await ctx.screenshot("04-settings-player-external-mpv")

    const uncachedProbeCheck = await ctx.app.evaluate(`(async () => {
      const patchResp = await fetch('/api/settings/client/player', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mpvPath: ${JSON.stringify(wrapperPath)} }),
      })
      const patched = await patchResp.json()
      const reread = await (await fetch('/api/settings')).json()
      await fetch('/api/settings/client/player', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mpvPath: '/usr/bin/mpv' }),
      })
      return {
        patchStatus: patchResp.status,
        patchedMpvVersion: patched?.client?.player?.mpvVersion ?? null,
        rereadMpvVersion: reread?.client?.player?.mpvVersion ?? null,
      }
    })()`)
    ctx.check(
      uncachedProbeCheck.patchStatus === 200 && Boolean(uncachedProbeCheck.patchedMpvVersion) && Boolean(uncachedProbeCheck.rereadMpvVersion),
      "PATCH /api/settings/client/player + GET /api/settings probe and return mpvVersion for a fresh external mpv path",
    )

    report.checks.relaunchShowScrollbarsExternalMpv = {
      ...shownProbe,
      settings: externalSettingsCheck,
      uncachedProbeCheck,
    }
    report.checks.externalMpvPlayback = await playAndStop(ctx, "external mpv")

    ctx.writeEvidence("startup-boot.json", report)
  } finally {
    if (mock) await mock.close()
    rmSync(workDir, { recursive: true, force: true })
  }
}
