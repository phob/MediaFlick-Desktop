import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

const STUBS = path.resolve(import.meta.dirname, "../stubs")
const SERVERS = path.resolve(import.meta.dirname, "../../../../build/e2e/jellyfin-version-servers/servers.json")
const SERIES_LINK = "https://www.youtube.com/watch?v=icLQqVDk86Y"
const RESUME_TICKS = 20 * 1e7
const BUTTON = { role: "button", name: "Watch trailer" }

const watched = ({ Played, PlayCount, PlaybackPositionTicks }) => JSON.stringify({ Played, PlayCount, PlaybackPositionTicks })
const openedLinks = (ctx) => ctx.appLog().split("\n")
  .filter((line) => line.includes("opening link in default browser"))
  .map((line) => /https:\/\/[^\s"\\\u001b]+/.exec(line)?.[0])

async function jellyfin(server) {
  const client = 'MediaBrowser Client="MediaFlick E2E", Device="e2e", DeviceId="mediaflick-detail-trailer", Version="1.0.0"'
  const call = async (method, route, token, body) => {
    const reply = await fetch(`${server.url}${route}`, {
      method,
      headers: { Authorization: token ? `${client}, Token="${token}"` : client, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    })
    if (!reply.ok) throw new Error(`${method} ${route}: HTTP ${reply.status}`)
    const text = await reply.text()
    return text ? JSON.parse(text) : null
  }
  const { AccessToken, User } = await call("POST", "/Users/AuthenticateByName", null, { Username: server.username, Pw: server.password })
  return { userId: User.Id, get: (route) => call("GET", route, AccessToken), post: (route, body) => call("POST", route, AccessToken, body) }
}

async function open(ctx, title) {
  await ctx.park()
  if ((await ctx.pathname()) !== "/") await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.fill({ role: "textbox", name: "Search the library" }, title)
  await ctx.until(async () => (await ctx.pathname()) === `/library?search=${encodeURIComponent(title)}`, `the ${title} search`)
  await ctx.press({ role: "link", name: `Open details for ${title}` }, { timeout: 30000 })
  await ctx.until(async () => (await ctx.pathname()).startsWith("/item/"), `the ${title} page`)
  await ctx.find({ role: "heading", name: title }, { timeout: 30000 })
  await ctx.park()
  await ctx.find(BUTTON, { timeout: 5000 })
}

export default async function detailTrailer(ctx) {
  if (process.platform !== "linux") throw new Error("detail-trailer needs the xdg-open stub: Linux only")
  if (path.dirname(execFileSync("which", ["xdg-open"], { encoding: "utf8" }).trim()) !== STUBS) throw new Error(`put ${STUBS} first on PATH, so no link reaches a real browser`)
  if (!existsSync(SERVERS)) throw new Error(`${SERVERS} is missing; start scripts/jellyfin-version-servers.py 12.2 first`)
  const server = JSON.parse(readFileSync(SERVERS, "utf8")).at(-1)
  const admin = await jellyfin(server)
  const only = async (type) => (await admin.get(`/Items?userId=${admin.userId}&Recursive=true&IncludeItemTypes=${type}`)).Items[0]
  const movie = await only("Movie")
  const series = await only("Series")
  const [file] = await admin.get(`/Items/${movie.Id}/LocalTrailers?userId=${admin.userId}`)
  const userData = async (id) => (await admin.get(`/Items/${id}?userId=${admin.userId}`)).UserData
  await admin.post(`/UserItems/${movie.Id}/UserData?userId=${admin.userId}`, { PlaybackPositionTicks: RESUME_TICKS, Played: false })
  const before = watched(await userData(movie.Id))
  ctx.check(before.includes(`"PlaybackPositionTicks":${RESUME_TICKS}`), `Jellyfin holds a resume point on ${movie.Name}: ${before}`)

  const lookups = []
  let mode = "server"
  const isFileLookup = (url) => /\/LocalTrailers$/i.test(url.pathname)
  const isLinkLookup = (url) => url.pathname === "/Items" && url.searchParams.get("Fields") === "RemoteTrailers"
  const isLookup = (url) => isFileLookup(url) || isLinkLookup(url)
  const proxy = await ctx.proxy({
    upstream: server.url,
    fail: (url) => {
      if (isLookup(url)) lookups.push(`${url.pathname}${url.search}`)
      return mode === "broken" && isLookup(url)
    },
    answer: (url) => {
      if (mode === "no file" && isFileLookup(url)) return { status: 200, body: [] }
      if (mode === "server" && isLinkLookup(url) && url.searchParams.get("ids") === series.Id) {
        return { status: 200, body: { Items: [{ Id: series.Id, RemoteTrailers: [{ Url: SERIES_LINK }] }], TotalRecordCount: 1, StartIndex: 0 } }
      }
      return null
    },
  })
  await ctx.signIn({ server: proxy.url, username: server.username, password: server.password })
  await ctx.until(async () => {
    const status = (await ctx.api("/api/status")).body
    return status?.bootstrap?.state === "ready" && status?.syncing === false
  }, "the library sync to finish", 60000)

  const report = { server: server.version, movie: movie.Id, trailerFile: file.Id, links: {} }
  const search = ({ Name, ProductionYear }) => `https://www.youtube.com/results?search_query=${encodeURIComponent([Name, ProductionYear, "trailer"].filter(Boolean).join(" ")).replace(/[()]/g, (mark) => `%${mark.charCodeAt(0).toString(16)}`)}`
  const pressForLink = async (title, expected) => {
    const count = openedLinks(ctx).length
    await ctx.press(BUTTON)
    const url = await ctx.until(() => openedLinks(ctx)[count], `a link from the ${title} page to open in the browser`, 30000)
    report.links[`${title}, ${mode}`] = url
    ctx.check(url === expected, `${title} (${mode}) opens ${expected} (got ${url})`)
    ctx.check(!(await ctx.player()).active, "nothing plays in the app")
  }

  await open(ctx, movie.Name)
  const onMoviePage = lookups.filter((path) => path.toLowerCase().includes(movie.Id.toLowerCase())).length
  ctx.check(onMoviePage === 0, "the movie page shows the button without looking a trailer up")
  await ctx.screenshot("01-movie")
  await ctx.press(BUTTON)
  await ctx.until(async () => {
    const player = await ctx.player()
    return player.active && player.itemId === file.Id && player.positionMs > 2000
  }, "the server's trailer file to play in the app", 30000)
  ctx.displayCapture("02-trailer-playing")
  await ctx.until(async () => !(await ctx.player()).active, "the trailer to end", 30000)
  await ctx.until(() => ctx.playstates().sent.some((report) => report.endpoint.endsWith("Stopped") && report.itemId === file.Id), "the trailer's Stopped report", 15000)
  await ctx.sleep(3000)
  ctx.check(!(await ctx.player()).active, "nothing plays after the trailer")
  const reported = [...new Set(ctx.playstates().queued.map((report) => report.itemId))]
  report.reported = reported
  ctx.check(reported.length === 1 && reported[0] === file.Id, `only the trailer itself is reported to Jellyfin (${reported})`)
  const after = watched(await userData(movie.Id))
  report.movieUserData = { before, after }
  ctx.check(after === before, `Jellyfin's watched state of ${movie.Name} is unchanged: ${after}`)
  ctx.check((await ctx.api(`/api/item/${movie.Id}`)).body.positionTicks === RESUME_TICKS, "the app keeps the movie's resume point")
  const resume = await admin.get(`/UserItems/Resume?userId=${admin.userId}`)
  ctx.check(!resume.Items.some((item) => item.Id === file.Id), "the trailer is not in Jellyfin's Continue Watching")
  await ctx.find({ role: "button", name: "Resume" })
  ctx.check(openedLinks(ctx).length === 0, "a server file opens no browser")

  mode = "no file"
  await pressForLink(movie.Name, search(movie))

  mode = "server"
  await open(ctx, series.Name)
  await ctx.screenshot("03-series")
  await pressForLink(series.Name, SERIES_LINK)

  mode = "broken"
  await pressForLink(series.Name, search(series))

  ctx.writeEvidence("detail-trailer.json", report)
}
