const SIDEBAR = { css: '[data-sidebar="sidebar"]' }
const OWNED = 603
const WANTED = { tmdbId: 604, title: "The Matrix Reloaded", year: 2003 }
const SERIES = 1396
const NOT_IN_THIS_APP = "not in this app"
const LIST = { kind: "tmdbCollection", collectionId: 2344, includeUnreleased: false }

const pageText = (ctx) => ctx.app.evaluate(`document.querySelector("main")?.innerText ?? ""`)

async function shows(ctx, text, where) {
  await ctx.until(async () => (await pageText(ctx)).toLowerCase().includes(text.toLowerCase()), `${JSON.stringify(text)} on ${where}`, 30000)
}

async function dismissNotice(ctx) {
  if (await ctx.app.evaluate(`!!document.querySelector(".update-notice")`)) await ctx.press({ role: "button", name: "Dismiss update notification" })
}

async function open(ctx, name, path) {
  await dismissNotice(ctx)
  await ctx.hover(SIDEBAR)
  await ctx.press({ role: "link", name })
  await ctx.until(async () => (await ctx.pathname()).startsWith(path), path)
}

async function answered(ctx, method, path, body) {
  const reply = await ctx.app.evaluate(`fetch(${JSON.stringify(path)}, ${JSON.stringify({ method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) })})
    .then(async (response) => ({ status: response.status, body: await response.json().catch(() => null) }))`)
  ctx.check(reply.status === 200, `${method} ${path} works (HTTP ${reply.status}${reply.status === 200 ? "" : ` ${JSON.stringify(reply.body)}`})`)
  return reply.body
}

export default async function companionCompatibility(ctx) {
  if (!ctx.account?.signedOut) throw new Error("run it through scripts/e2e/companion-compatibility.py")
  const proxy = await ctx.proxy({ upstream: ctx.account.server })
  await ctx.fill({ role: "textbox", name: "Server" }, proxy.url)
  await ctx.quickConnect({ approve: true, timeout: 60000 })
  const evidence = { used: [] }
  try {
    await ctx.until(async () => {
      const now = (await ctx.api("/api/status")).body
      return now?.bootstrap?.state === "ready" && now.syncProgress?.active === false
    }, "the first sync to finish", 120000)
    const info = await answered(ctx, "GET", "/api/companion/info")
    ctx.check(info.available && info.compatible, `the Companion ${info.info?.pluginVersion} works with this app`)
    evidence.companion = info.info
    const offered = (feature) => info.info.capabilities.includes(feature)
    const use = async (feature, steps) => {
      if (!offered(feature)) return
      ctx.step(`using ${feature}`)
      if ((await steps()) !== NOT_IN_THIS_APP) evidence.used.push(feature)
    }
    await use("seerr", () => discoverAndRequest(ctx))
    await use("calendar", () => releases(ctx))
    await use("ratings-v1", () => ratings(ctx))
    await use("collection-experience-v1", () => collections(ctx))
    await use("living-library-v1", () => living(ctx))
    await use("living-series-statuses-v1", async () => {
      const reply = await ctx.api("/api/living/series-statuses")
      if (reply.status === 404) return NOT_IN_THIS_APP
      ctx.check(reply.body?.items?.length === 1, "the owned series has its Sonarr status")
    })
    ctx.check(evidence.used.includes("seerr") && evidence.used.includes("ratings-v1"), "the pair has features in common")
  } finally {
    const asked = proxy.stats.replies.filter((reply) => reply.path.startsWith("/MediaFlick/"))
    evidence.asked = [...new Set(asked.map((reply) => `${reply.method} ${reply.path} ${reply.status}`))].sort()
    evidence.refused = asked.filter((reply) => reply.status >= 400)
    ctx.writeEvidence("companion-compatibility.json", evidence)
  }
  ctx.check(evidence.refused.length === 0, `the Companion refused nothing the app asked (${JSON.stringify(evidence.refused)})`)
}

async function discoverAndRequest(ctx) {
  await open(ctx, "Discover", "/discover")
  if (await ctx.exists({ role: "tab", name: "For you" })) await ctx.press({ role: "tab", name: "Trending" })
  await shows(ctx, "Breaking Bad", "Trending")
  await ctx.press({ role: "tab", name: "Popular movies" })
  await shows(ctx, "Action", "the genre strip")
  await ctx.fill({ role: "textbox", name: "Search Seerr" }, "matrix")
  await ctx.find({ role: "heading", name: "Results for “matrix”" }, { timeout: 30000 })
  await shows(ctx, "In your library", "the search results")
  await ctx.screenshot("01-discover")
  const card = { css: `main a[href^="/discover/movie/${WANTED.tmdbId}"]` }
  await ctx.press(card, { nth: 0 })
  await shows(ctx, "Keanu Reeves", `the page of ${WANTED.title}`)
  await ctx.screenshot("02-title")
  await ctx.press({ role: "button", name: "Request options" })
  await ctx.find({ role: "dialog", name: `Request ${WANTED.title} (${WANTED.year})` }, { timeout: 15000 })
  await ctx.screenshot("03-request")
  await ctx.app.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].filter((button) => button.textContent.trim() === "Request").at(-1).click()`)
  await ctx.until(async () => (await ctx.api("/api/seerr/requests?filter=all&take=20")).body?.results?.length === 1, "the request in Seerr", 20000)
  await open(ctx, "Requests", "/requests")
  await shows(ctx, WANTED.title, "Requests")
  await ctx.screenshot("04-requests")
  await ctx.press({ role: "button", name: "Cancel" }, { nth: 0 })
  await ctx.until(async () => (await ctx.api("/api/seerr/requests?filter=all&take=20")).body?.results?.length === 0, "the request cancelled in Seerr", 20000)
  for (const path of [`/api/seerr/media/tv/${SERIES}`, "/api/seerr/person/6384/credits", "/api/seerr/genres/tv", "/api/seerr/networks", "/api/seerr/companies?q=village", "/api/seerr/request-options/movie?is4k=false", "/api/seerr/discover/movies?page=1&sort=rating&decade=1990&minRating=7&genre=28", "/api/seerr/discover/tv?page=1&network=174", "/api/seerr/discover/upcoming-tv?page=1"]) {
    const body = await answered(ctx, "GET", path)
    ctx.check(JSON.stringify(body).length > 20, `${path} has content`)
  }
}

async function releases(ctx) {
  await open(ctx, "Releases", "/calendar")
  await ctx.until(() => ctx.app.evaluate(`document.querySelectorAll("main article").length > 0`), "release entries", 30000)
  await shows(ctx, "Breaking Bad", "Releases")
  await ctx.screenshot("05-releases")
}

async function ratings(ctx) {
  await open(ctx, "Movies", "/")
  await ctx.press({ role: "link", name: "Open details for The Matrix" }, { nth: 0 })
  await ctx.until(async () => (await ctx.pathname()).includes("/item/"), "the page of The Matrix")
  const item = (await ctx.pathname()).split(/[/?]/).at(-1)
  const rated = await answered(ctx, "POST", "/api/ratings/batch", { ids: [item, `tmdb:movie:${OWNED}`] })
  ctx.check(JSON.stringify(rated).includes("8.7"), `the owned film has its IMDb rating (${JSON.stringify(rated).slice(0, 300)})`)
}

async function collections(ctx) {
  const body = { template: { id: "custom" }, title: "The Matrix Collection", source: LIST, mediaType: "movie", limit: { kind: "maximum", count: 50 } }
  const preview = await ctx.app.evaluate(`fetch("/api/collections/preview", { method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(body))} })
    .then(async (response) => ({ status: response.status, body: await response.json().catch(() => null) }))`)
  ctx.check(preview.status === 200 && preview.body.items.length === 2, `a TMDB collection previews (${preview.status} ${JSON.stringify(preview.body).slice(0, 300)})`)
}

async function living(ctx) {
  const reply = await ctx.api("/api/living/arrivals")
  if (reply.status === 404) return NOT_IN_THIS_APP
  ctx.check(reply.body?.items?.length === 3, `the living library lists every download (HTTP ${reply.status}, ${reply.body?.items?.length})`)
  await answered(ctx, "GET", `/api/living/movie?tmdbId=${OWNED}`)
  await answered(ctx, "GET", `/api/living/series?tmdbId=${SERIES}&tvdbId=81189`)
}
