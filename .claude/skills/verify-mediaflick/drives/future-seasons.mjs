const SIDEBAR = { css: '[data-sidebar="sidebar"]' }
const QUERY = "mediaflick future seasons probe"
const TITLE = "Future seasons probe"
const TMDB = 990000001
const CAPABILITY = "seerr-future-seasons-v1"
const FUTURE = { role: "checkbox", name: "Future seasons" }
const NEWEST = { css: '[role="dialog"] .overflow-y-auto > label:nth-child(3) button[role="checkbox"]' }

const season = (seasonNumber) => ({ seasonNumber, name: `Season ${seasonNumber}`, episodeCount: 8, airDate: null, status: "unknown", status4k: "unknown", activity: null, activity4k: null })

const result = { mediaType: "tv", tmdbId: TMDB, title: TITLE, year: 2024, overview: null, posterPath: null, backdropPath: null, voteAverage: null, status: "unknown", status4k: "unknown", libraryItemId: null, activity: null, activity4k: null }

const detail = {
  ...result,
  originalTitle: null, tagline: null, voteCount: null, runtimeMinutes: null, genres: [], seasons: [1, 2, 3].map(season),
  releaseDate: null, firstAirDate: "2024-01-01", lastAirDate: null, productionStatus: "Returning Series", inProduction: true, seriesType: null,
  numberOfSeasons: 3, numberOfEpisodes: 24, originalLanguage: null, homepage: null, externalIds: { imdb: null, tvdb: null }, budget: null, revenue: null,
  studios: [], networks: [], studioRefs: [], networkRefs: [], productionCountries: [], spokenLanguages: [], cast: [], crew: [], trailer: null,
  releaseDates: [], contentRatings: [], nextEpisode: null, keywords: [],
}

const created = { id: 990001, status: "approved", mediaType: "tv", tmdbId: TMDB, is4k: false, createdAt: "2026-12-01T12:00:00.000Z", updatedAt: "2026-12-01T12:00:00.000Z", mediaStatus: "processing", seasons: [1], libraryItemId: null, mediaActivity: null }

export default async function futureSeasons(ctx) {
  if (!ctx.account?.signedOut) throw new Error("future-seasons needs --account SERVER --signed-out: the app signs in to the proxy with its own token")
  const upstream = (url) => ctx.jellyfin(`${url.pathname}${url.search}`)
  const answer = (url, method) => {
    if (url.pathname === "/MediaFlick/seerr/request") return { status: 200, body: created }
    if (method !== "GET") return null
    if (url.pathname === "/MediaFlick/info") {
      return upstream(url).then((info) => ({ status: 200, body: { ...info, capabilities: [...new Set([...info.capabilities, CAPABILITY])] } }))
    }
    if (url.pathname === "/MediaFlick/seerr/status") {
      return upstream(url).then((status) => ({
        status: 200,
        body: { ...status, quota: null, instance: { ...status.instance, partialRequestsEnabled: true }, capabilities: { ...status.capabilities, tv: { request: true, autoApprove: true } } },
      }))
    }
    if (url.pathname === "/MediaFlick/seerr/search" && url.searchParams.get("query") === QUERY) {
      return { status: 200, body: { page: 1, totalPages: 1, totalResults: 1, results: [result] } }
    }
    if (url.pathname === `/MediaFlick/seerr/media/tv/${TMDB}`) return { status: 200, body: detail }
    return null
  }
  const proxy = await ctx.proxy({ upstream: ctx.account.server, answer })
  const sent = () => proxy.stats.answered.filter((entry) => entry.path === "/MediaFlick/seerr/request" && entry.requestBody).map((entry) => entry.requestBody)
  const isChecked = async (target) => (await ctx.state(target)).checked === true
  const openDialog = async () => {
    await ctx.press({ role: "button", name: "Request options" })
    await ctx.find({ role: "dialog", name: `Request ${TITLE} (2024)` }, { timeout: 15000 })
    await ctx.find(FUTURE)
  }
  const submit = async (count) => {
    await ctx.press({ role: "button", name: "Request" })
    return ctx.until(() => sent()[count - 1] ?? null, `request ${count} to reach the Companion`, 15000)
  }

  await ctx.fill({ role: "textbox", name: "Server" }, proxy.url)
  await ctx.quickConnect({ approve: true, timeout: 60000 })
  ctx.revokeAppSessionAfterRun()
  await ctx.until(async () => (await ctx.api("/api/status")).body?.bootstrap?.state === "ready", "the app to be ready", 300000)
  await ctx.until(async () => (await ctx.api("/api/companion/info")).body?.info?.capabilities?.includes(CAPABILITY), `the Companion to advertise ${CAPABILITY}`, 30000)

  await ctx.hover(SIDEBAR)
  await ctx.press({ role: "link", name: "Discover" })
  await ctx.fill({ role: "textbox", name: "Search Seerr" }, QUERY)
  const card = { css: `main a[href^="/discover/tv/${TMDB}"]` }
  await ctx.find(card, { timeout: 30000, nth: 0 })
  await ctx.press(card, { nth: 0 })

  await openDialog()
  ctx.check(await isChecked(FUTURE), "Future seasons is on when the dialog opens")
  await ctx.snapshot("01-future-seasons-on")
  await ctx.screenshot("01-future-seasons-on")
  const everything = await submit(1)
  ctx.check(everything.futureSeasons === true && everything.seasons.join() === "1,2,3", `the default request asks for every season and the future ones: ${JSON.stringify(everything)}`)
  await ctx.until(async () => !(await ctx.exists({ role: "dialog" })), "the dialog to close")

  await openDialog()
  await ctx.press(NEWEST)
  ctx.check(!(await isChecked(FUTURE)), "leaving out the newest season turns Future seasons off")
  await ctx.snapshot("02-older-seasons-only")
  await ctx.screenshot("02-older-seasons-only")
  const older = await submit(2)
  ctx.check(older.futureSeasons === false && older.seasons.join() === "1,2", `a request for older seasons leaves the future ones out: ${JSON.stringify(older)}`)
  ctx.writeEvidence("future-seasons.json", { everything, older })
}
