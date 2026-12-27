const SIDEBAR = { css: '[data-sidebar="sidebar"]' }
const SETTINGS_NAV = { role: "navigation", name: "Settings navigation" }
const CAPABILITY = "seerr-discovery-v6"
const THEME = { id: 14785, name: "underwater" }
const RAIL = "More like this"
const WRONG_KEY = "sk-ant-mediaflick-verify-not-a-key"

const railTitles = (ctx, name) => ctx.app.evaluate(`(() => {
  const heading = [...document.querySelectorAll("main h2")].find((node) => node.textContent === ${JSON.stringify(name)})
  if (!heading) return null
  return [...heading.closest("section").querySelectorAll("a[href^='/discover/'], a[aria-label^='Open details for ']")]
    .map((link) => link.getAttribute("href"))
    .filter((href, index, all) => href && all.indexOf(href) === index)
})()`)
const scrollTo = (ctx, name) => ctx.app.evaluate(`[...document.querySelectorAll("main h2")].find((node) => node.textContent === ${JSON.stringify(name)})?.scrollIntoView({ block: "center" })`)
const postersLoaded = `[...document.querySelectorAll("main .home-media-rail img")].slice(0, 5).every((image) => image.complete && image.naturalWidth > 0)`
const discoverHref = (title) => `/discover/${title.mediaType}/${title.tmdbId}`

async function openFromSearch(ctx, title) {
  await ctx.hover(SIDEBAR)
  await ctx.fill({ role: "textbox", name: "Search the library" }, title.name)
  await ctx.until(async () => (await ctx.pathname()) === `/library?search=${encodeURIComponent(title.name)}`, `the ${title.name} search`)
  await ctx.press({ role: "link", name: `Open details for ${title.name}` }, { timeout: 30000, nth: 0 })
  await ctx.until(async () => (await ctx.pathname()).startsWith(`/item/${title.id}`), `the ${title.name} page`)
}

export default async function recommendations(ctx) {
  if (!ctx.account?.signedOut) throw new Error("recommendations signs in through a loopback Companion proxy: use --account SERVER --signed-out")
  const report = { checks: [], related: [], keywords: [] }
  const expect = (condition, message, observed) => {
    report.checks.push({ ok: Boolean(condition), message, observed })
    ctx.step(`${condition ? "ok" : "FAIL"}: ${message}`)
    if (!condition) throw new Error(`check failed: ${message} (observed ${JSON.stringify(observed)})`)
  }
  const userId = ctx.account.userId
  const pick = async (kind) => {
    const { Items } = await ctx.jellyfin(`/Items?userId=${userId}&Recursive=true&IncludeItemTypes=${kind}&Fields=ProviderIds&SortBy=SortName&Limit=200`)
    const item = Items.find((candidate) => /^\d+$/.test(candidate.ProviderIds?.Tmdb ?? "") && !candidate.UserData?.IsFavorite && !candidate.UserData?.Played
      && /^[A-Za-z ]+$/.test(candidate.Name) && Items.filter((other) => other.Name === candidate.Name).length === 1)
    return { id: item.Id, name: item.Name, tmdbId: Number(item.ProviderIds.Tmdb) }
  }
  const movie = await pick("Movie")
  const series = await pick("Series")
  const catalog = {
    movie: (await ctx.jellyfin("/MediaFlick/seerr/discover/movies?page=2")).results,
    tv: (await ctx.jellyfin("/MediaFlick/seerr/discover/tv?page=2")).results,
  }
  const themed = (await ctx.jellyfin("/MediaFlick/seerr/discover/movies?page=5")).results
  report.picks = { movie, series }

  const upstream = (url) => ctx.jellyfin(`${url.pathname}${url.search}`)
  const answer = (url, method) => {
    if (method !== "GET") return null
    if (url.pathname === "/MediaFlick/info") {
      return upstream(url).then((info) => ({ status: 200, body: { ...info, capabilities: [...new Set([...info.capabilities, CAPABILITY])] } }))
    }
    const related = /^\/MediaFlick\/seerr\/media\/(movie|tv)\/(\d+)\/related$/.exec(url.pathname)
    if (related) {
      report.related.push(url.pathname)
      return { status: 200, body: { results: catalog[related[1]] } }
    }
    if (/^\/MediaFlick\/seerr\/media\/(movie|tv)\/\d+$/.test(url.pathname)) {
      return upstream(url).then((detail) => ({ status: 200, body: { ...detail, keywords: [THEME, { id: 1, name: "ocean" }] } }))
    }
    const keyword = url.searchParams.get("keyword")
    if (url.pathname.startsWith("/MediaFlick/seerr/discover/") && keyword) {
      report.keywords.push(`${url.pathname}?keyword=${keyword}`)
      return { status: 200, body: { page: 1, totalPages: 1, totalResults: themed.length, results: themed } }
    }
    return null
  }
  const proxy = await ctx.proxy({ upstream: ctx.account.server, answer })

  try {
    await ctx.fill({ role: "textbox", name: "Server" }, proxy.url)
    await ctx.quickConnect({ approve: true, timeout: 60000 })
    ctx.revokeAppSessionAfterRun()
    await ctx.until(async () => {
      const status = (await ctx.api("/api/status")).body
      return status?.bootstrap?.state === "ready" && status.syncProgress?.active === false
    }, "the first sync to finish", 240000)

    await openFromSearch(ctx, series)
    const seriesRail = await ctx.until(async () => {
      const shown = await railTitles(ctx, RAIL)
      return shown?.includes(discoverHref(catalog.tv[0])) ? shown : null
    }, "the series rail with titles from Seerr", 30000)
    const seriesOwned = new Set(((await ctx.api(`/api/discovery/related/tv/${series.tmdbId}`)).body?.titles ?? []).filter((title) => title.libraryItemId).map((title) => title.tmdbId))
    expect(catalog.tv.every((title) => seriesOwned.has(title.tmdbId) || seriesRail.includes(discoverHref(title))), `${series.name} suggests every series Seerr recommends`, seriesRail.length)

    await openFromSearch(ctx, movie)
    await ctx.unfavoriteAfterRun(movie.id)
    await ctx.press({ role: "button", name: "Add to favorites" })
    await ctx.until(async () => (await ctx.jellyfin(`/Items/${movie.id}?userId=${userId}`)).UserData.IsFavorite, `${movie.name} to be a favorite`)
    await ctx.until(async () => (await railTitles(ctx, RAIL))?.includes(discoverHref(catalog.movie[0])), "the movie rail with titles from Seerr", 30000)
    await scrollTo(ctx, RAIL)
    await ctx.until(postersLoaded, "the first posters", 30000)
    await ctx.snapshot("01-more-like-this")
    await ctx.screenshot("01-more-like-this")

    await ctx.press({ role: "button", name: THEME.name })
    const themeRail = await ctx.until(async () => {
      const shown = await railTitles(ctx, RAIL)
      return shown?.includes(discoverHref(themed[0])) ? shown : null
    }, "the rail of the chosen theme", 30000)
    expect(!themeRail.includes(discoverHref(catalog.movie[0])), "choosing a theme replaces the rail", themeRail.length)
    await ctx.until(postersLoaded, "the theme's posters", 30000)
    await ctx.screenshot("02-theme")
    await ctx.press({ role: "link", name: "ALL" })
    await ctx.until(async () => (await ctx.pathname()).includes(`keyword=${THEME.id}`), "Discover filtered by the theme")
    await ctx.press({ role: "button", name: `Clear theme filter: ${THEME.name}` })
    await ctx.until(async () => !(await ctx.pathname()).includes("keyword="), "the theme filter to clear")

    await ctx.press({ role: "tab", name: "For you" })
    const liked = await ctx.until(() => ctx.app.evaluate(`[...document.querySelectorAll("main h2")].map((node) => node.textContent).find((name) => name === ${JSON.stringify(`Because you liked ${movie.name}`)} || name === "Picked for you") ?? null`), "a row for the favorite", 60000)
    report.rows = await ctx.app.evaluate(`[...document.querySelectorAll("main h2")].map((node) => node.textContent)`)
    expect(report.related.includes(`/MediaFlick/seerr/media/movie/${movie.tmdbId}/related`), "the favorite asks Seerr for its recommendations", report.rows)
    const [first] = await railTitles(ctx, liked)
    const dismissed = [...catalog.movie, ...catalog.tv].find((title) => discoverHref(title) === first)
    await ctx.until(postersLoaded, "the For you posters", 30000)
    await ctx.snapshot("03-for-you")
    await ctx.screenshot("03-for-you")
    const card = { css: `main a[href="${first}"]` }
    await ctx.hover(card, { nth: 0 })
    await ctx.screenshot("04-card-actions")
    await ctx.press({ role: "button", name: `Not for me: ${dismissed.title}` })
    await ctx.until(async () => !(await railTitles(ctx, liked))?.includes(first), `${dismissed.title} to leave the row`)
    const stored = () => ctx.readConfig("discovery.json")?.accounts?.[0]
    await ctx.until(() => stored()?.dismissed?.some((title) => title.tmdbId === dismissed.tmdbId), "discovery.json to record it")
    await ctx.press({ role: "button", name: "Undo" })
    await ctx.until(async () => (await railTitles(ctx, liked))?.includes(first), `${dismissed.title} to come back`)
    await ctx.until(() => !stored()?.dismissed?.length, "discovery.json to forget it")
    await ctx.press({ role: "tab", name: "Ask" })
    expect(await ctx.exists({ role: "link", name: "Set up AI" }), "Ask tab offers Set up AI without a provider key")

    await ctx.hover(SIDEBAR)
    await ctx.press({ role: "link", name: "Settings" })
    await ctx.press({ role: "link", name: "AI", within: SETTINGS_NAV })
    await ctx.fill({ role: "textbox", name: "API key" }, WRONG_KEY)
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(() => ctx.app.evaluate(`document.querySelector('main [role="alert"]')?.textContent === "The provider did not accept this API key."`), "Anthropic's own refusal of the wrong key", 30000)
    expect(!JSON.stringify(ctx.readConfig("discovery.json") ?? {}).includes(WRONG_KEY), "a refused key is not stored")
    await ctx.screenshot("05-ai-key-refused")
    await ctx.press({ role: "button", name: "Discard" })
    await ctx.until(`!document.querySelector('.settings-save-bar[data-dirty="true"]')`, "the refused key to be discarded")
    await ctx.press({ role: "link", name: "General", within: SETTINGS_NAV })
    await ctx.until(async () => (await ctx.pathname()) === "/settings/general", "Settings to open General without a leave dialog")
  } finally {
    ctx.writeEvidence("recommendations.json", report)
  }
}
