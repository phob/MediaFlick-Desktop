import { readFileSync } from "node:fs"
import http from "node:http"
import path from "node:path"
import { root } from "../scripts/platform.mjs"

const ORIGIN = process.env.MEDIAFLICK_DESKTOP_UPDATE_TEST_ORIGIN
const PUBLISHED = path.join(root, "website/public/companion/manifest.json")
const SETTINGS_NAV = { role: "navigation", name: "Settings navigation" }
const ALL = ["sonarr", "radarr", "seerr", "mdblist", "tmdb"]
const NOT_AVAILABLE = ["Living library", "Series status and next season", "Recommendations and themes", "Future seasons"]
const NEWER_APP = "This Companion has features your app does not know yet. Update MediaFlick to use them."

function manifestServer(state) {
  const { hostname, port } = new URL(ORIGIN)
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, ORIGIN)
    const isManifest = pathname === "/companion/manifest.json"
    if (isManifest) state.manifestRequests.push(request.headers)
    const body = isManifest ? state.manifest : null
    response.writeHead(body ? 200 : 503, { "content-type": "application/json" }).end(body ? JSON.stringify(body) : "{}")
  })
  return new Promise((resolve, reject) => server.once("error", reject).listen(Number(port), hostname, () => resolve(server)))
}

function manifestWith(...versions) {
  const manifest = JSON.parse(readFileSync(PUBLISHED, "utf8"))
  const [newest] = manifest[0].versions
  manifest[0].versions.unshift(...versions.map((version) => ({ ...newest, ...version })))
  return manifest
}

function released(version, services, restricted = false) {
  const { advertised } = JSON.parse(readFileSync(path.join(root, `companion/released/${version}.0.json`), "utf8"))
  const row = advertised.find((entry) => entry.restricted === restricted && entry.services.join() === services.join())
  return {
    pluginVersion: version,
    capabilities: row.capabilities,
    services: Object.fromEntries(ALL.map((service) => [service, services.includes(service)])),
    livingLibraryRestricted: restricted,
  }
}

const readPage = (ctx) => ctx.app.evaluate(`(() => {
  const rows = (card) => Object.fromEntries([...card.querySelectorAll(".settings-row")].map((row) => [
    row.querySelector("h3").textContent,
    { text: row.querySelector("p")?.textContent ?? null, status: row.querySelector(".settings-status")?.textContent ?? null, link: row.querySelector("a")?.textContent ?? null },
  ]))
  const cards = Object.fromEntries([...document.querySelectorAll("main [data-slot=card]")].map((card) => [card.querySelector("[data-slot=card-title]").textContent, rows(card)]))
  const entry = document.querySelector('nav[aria-label="Settings navigation"] a[href$="/settings/integrations/companion"]')
  return { cards, dot: Boolean(entry.querySelector(".settings-nav-dot")), described: entry.getAttribute("aria-description") }
})()`)

async function openPage(ctx) {
  await ctx.press({ role: "link", name: "Settings" })
  await ctx.press({ role: "link", name: "MediaFlick Companion", within: SETTINGS_NAV })
  await ctx.until(async () => (await readPage(ctx)).cards.Plugin, "the Companion page", 30000)
}

export default async function companionPage(ctx) {
  if (!ORIGIN) throw new Error("build and run with MEDIAFLICK_DESKTOP_UPDATE_TEST_ORIGIN=http://127.0.0.1:<free port>")
  if (!ctx.account?.signedOut) throw new Error("companion-page signs in through a proxy: use --account SERVER --signed-out")
  if (process.platform === "linux") await ctx.audioSink()
  const state = { info: released("0.2.3", ALL), administrator: false, manifest: null, manifestRequests: [] }
  const evidence = { pages: {} }
  const answer = (url, method) => {
    if (method !== "GET") return null
    if (url.pathname === "/MediaFlick/info") {
      return ctx.jellyfin("/MediaFlick/info").then((info) => ({ status: 200, body: { ...info, ...state.info } }))
    }
    if (url.pathname === `/Users/${ctx.account.userId}`) {
      return ctx.jellyfin(url.pathname).then((user) => ({ status: 200, body: { ...user, Policy: { ...user.Policy, IsAdministrator: state.administrator } } }))
    }
    return null
  }
  const manifest = await manifestServer(state)
  try {
    const proxy = await ctx.proxy({ upstream: ctx.account.server, answer })
    await ctx.fill({ role: "textbox", name: "Server" }, proxy.url)
    await ctx.quickConnect({ approve: true, timeout: 60000 })
    ctx.revokeAppSessionAfterRun()
    await steps(ctx, state, evidence)
  } finally {
    ctx.writeEvidence("companion-page.json", evidence)
    manifest.closeAllConnections()
    await new Promise((resolve) => manifest.close(resolve))
  }
}

async function steps(ctx, state, evidence) {
  const visit = async (name, change, settled) => {
    Object.assign(state, change)
    if (Object.keys(evidence.pages).length) {
      await ctx.relaunch()
      await ctx.signedInHome()
    }
    const asked = state.manifestRequests.length
    await openPage(ctx)
    await ctx.until(() => state.manifestRequests.length > asked, "the app to read the Companion manifest", 30000)
    const page = await ctx.until(async () => {
      const now = await readPage(ctx)
      return settled(now) ? now : null
    }, name, 15000)
    evidence.pages[name] = page
    await ctx.park()
    await ctx.screenshot(`${String(Object.keys(evidence.pages).length).padStart(2, "0")}-${name}`)
    return page
  }
  const quiet = (page) => !page.dot && page.described === null && page.cards.Plugin["Version 0.2.3"]?.text === null
  const announced = (page, text) => page.dot && page.described === text && page.cards.Plugin["Version 0.2.3"]?.text === text
  const unavailable = (page) => Object.entries(page.cards.Features).filter(([, row]) => row.status !== "available").map(([title, row]) => `${title}: ${row.status}`)

  let page = await visit("no-answer", {}, (now) => now.cards.Features)
  await new Promise((resolve) => setTimeout(resolve, 1500))
  page = await readPage(ctx)
  ctx.check(quiet(page) && page.cards.Plugin["Version 0.2.3"].status === null, "without the manifest the page claims neither an update nor that the Companion is up to date")
  ctx.check(!JSON.stringify(state.manifestRequests).includes(ctx.account.userName) && state.manifestRequests.every((headers) => !headers.authorization && !headers["x-emby-token"]), "the manifest request names no account and carries no token")

  page = await visit("up-to-date", { manifest: manifestWith() }, (now) => now.cards.Plugin["Version 0.2.3"]?.status)
  ctx.check(quiet(page) && page.cards.Plugin["Version 0.2.3"].status === "up to date", "the newest published Companion is up to date")
  ctx.check(Object.keys(page.cards.Features).length === 14, "every feature has a row")
  ctx.check(unavailable(page).join("; ") === [NOT_AVAILABLE[1], NOT_AVAILABLE[2], NOT_AVAILABLE[3]].map((title) => `${title}: needs Companion 0.3.0`).join("; "), "exactly the features 0.2.3 lacks name the Companion they need")

  const update = manifestWith({ version: "9.0.0.0", targetAbi: "99.0.0.0" }, { version: "0.3.0.0" })
  const member = "Version 0.3.0 is available. Ask your administrator to update it."
  page = await visit("update-member", { manifest: update }, (now) => now.dot)
  ctx.check(announced(page, member) && page.cards.Plugin["Version 0.2.3"].link === null, "someone who cannot update sees the newest version this server can install, the dot, and no guide")
  await ctx.press({ role: "link", name: "AI", within: SETTINGS_NAV })
  await ctx.until(async () => (await ctx.app.evaluate(`document.querySelector("main").innerText`)).includes("Needs MediaFlick Companion 0.3.0 or newer. This server has 0.2.3."), "AI settings to name the Companion they need")
  await ctx.park()
  await ctx.screenshot("ai-settings")

  page = await visit("update-administrator", { administrator: true }, (now) => now.dot)
  ctx.check(announced(page, "Version 0.3.0 is available. Update it in Jellyfin's dashboard.") && page.cards.Plugin["Version 0.2.3"].link === "Companion install guide", "an administrator sees the update, the dot and the guide")

  page = await visit("limited-account", { administrator: false, manifest: manifestWith(), info: released("0.2.3", ALL, true) }, (now) => now.cards.Features)
  ctx.check(unavailable(page).slice(0, 2).join("; ") === ["Release calendar", "Living library"].map((title) => `${title}: not available for your account`).join("; "), "a limited account reads why the release calendar and the living library are off")

  page = await visit("only-seerr", { info: released("0.2.3", ["seerr"]) }, (now) => now.cards.Features)
  ctx.check(["Release calendar: needs Sonarr or Radarr", "Ratings: needs MDBList", "Collections from TMDB and MDBList: needs MDBList or TMDB"].every((row) => unavailable(page).includes(row)), `features name the service they need (${unavailable(page).join("; ")})`)

  const newer = released("0.2.3", ALL)
  page = await visit("newer-than-app", { info: { ...newer, pluginVersion: "9.0.0", capabilities: [...newer.capabilities, "calendar-v99"] } }, (now) => now.cards.Features)
  ctx.check(page.cards.Plugin["Version 9.0.0"].text === NEWER_APP && page.cards.Features["Release calendar"].status === "available", "a Companion with unknown features keeps the known ones and asks for a newer MediaFlick")

  page = await visit("too-old", { info: released("0.2.2", ALL) }, (now) => now.dot)
  ctx.check(page.cards.Plugin["Version 0.2.2"].text === "Too old for this app. Ask your administrator to update it.", "a Companion below the minimum asks for the update")
  ctx.check(Object.keys(page.cards).join() === "Plugin", "and shows neither features nor services")
  ctx.check((await ctx.api("/api/seerr/status")).status >= 400, "its features are off")
  await playsWithoutCompanion(ctx)
}

async function playsWithoutCompanion(ctx) {
  const { Items } = await ctx.jellyfin(`/Items?userId=${ctx.account.userId}&recursive=true&includeItemTypes=Movie&isPlayed=false&fields=MediaStreams&limit=100&sortBy=SortName`)
  const movie = Items.find((item) => !item.UserData?.PlaybackPositionTicks && item.RunTimeTicks > 10 * 60 * 1e7 && Items.filter((other) => other.Name === item.Name).length === 1
    && item.MediaStreams?.some((stream) => stream.Type === "Video" && stream.Codec === "h264" && stream.Height <= 1080))
  if (!movie) throw new Error("the account needs an unplayed H.264 movie")
  ctx.restoreItemAfterRun(movie.Id)
  await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.fill({ role: "textbox", name: "Search the library" }, movie.Name)
  await ctx.press({ role: "link", name: `Open details for ${movie.Name}` }, { nth: 0 })
  await ctx.press({ role: "button", name: "Play" })
  await ctx.until(async () => {
    const player = await ctx.player()
    return player?.active && player.itemId === movie.Id && player.positionMs > 1500
  }, "the library and playback to work with the old Companion", 90000)
  await ctx.key("q", { code: "KeyQ", keyCode: 81 })
  await ctx.until(async () => !(await ctx.player())?.active, "playback to stop", 30000)
}
