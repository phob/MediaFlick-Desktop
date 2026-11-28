const SIDEBAR = { css: '[data-sidebar="sidebar"]' }
const SETTINGS_NAV = { role: "navigation", name: "Settings navigation" }
const CAPABILITY = "living-library-v1"
const LEAKS = ["Living.Probe.2026.1080p.x264-LEAKGROUP", "LeakTracker", "LeakClient", "/downloads/leak-path", "leak: tracker said unregistered"]
const DAY = 24 * 60 * 60_000

const pageText = (ctx) => ctx.app.evaluate("document.body.innerText")
const numeric = (value) => (value && /^\d+$/.test(value) ? Number(value) : null)
const unplayed = (item) => item.UserData?.Played !== true && !(item.UserData?.PlaybackPositionTicks > 0)

async function pickMovie(ctx) {
  const { Items = [] } = await ctx.jellyfin(`/Items?userId=${ctx.account.userId}&Recursive=true&IncludeItemTypes=Movie&Fields=ProviderIds&SortBy=SortName&SortOrder=Ascending`)
  const counts = new Map()
  for (const item of Items) {
    const tmdb = numeric(item.ProviderIds?.Tmdb)
    if (tmdb) counts.set(tmdb, (counts.get(tmdb) ?? 0) + 1)
  }
  const movie = Items.find((item) => counts.get(numeric(item.ProviderIds?.Tmdb)) === 1)
  return movie ? { id: movie.Id, name: movie.Name, tmdb: numeric(movie.ProviderIds.Tmdb) } : null
}

async function pickSeries(ctx) {
  const userId = ctx.account.userId
  const { Items = [] } = await ctx.jellyfin(`/Items?userId=${userId}&Recursive=true&IncludeItemTypes=Series&Fields=ProviderIds,RecursiveItemCount&SortBy=SortName&SortOrder=Ascending`)
  for (const series of Items) {
    const tvdb = numeric(series.ProviderIds?.Tvdb)
    const tmdb = numeric(series.ProviderIds?.Tmdb)
    if (!tvdb || !tmdb || series.UserData?.UnplayedItemCount !== series.RecursiveItemCount) continue
    const { Items: seasons = [] } = await ctx.jellyfin(`/Shows/${series.Id}/Seasons?userId=${userId}`)
    const first = seasons.find((season) => season.IndexNumber === 1)
    if (!first) continue
    const { Items: episodes = [] } = await ctx.jellyfin(`/Shows/${series.Id}/Episodes?userId=${userId}&seasonId=${first.Id}`)
    const numbers = episodes.map((episode) => episode.IndexNumber)
    if (episodes.length < 3 || episodes.length > 12 || !episodes.every(unplayed) || numbers.some((number, index) => number !== index + 1)) continue
    const owned = seasons.map((season) => season.IndexNumber).filter((number) => Number.isInteger(number) && number > 0)
    return { id: series.Id, name: series.Name, tvdb, tmdb, seasonId: first.Id, episodes: episodes.map((episode) => ({ id: episode.Id, number: episode.IndexNumber, name: episode.Name })), ghostSeason: Math.max(...owned) + 1 }
  }
  return null
}

function arrival(fields) {
  return {
    seriesTitle: null,
    seasonNumber: null,
    episodeNumber: null,
    tmdbId: null,
    tvdbId: null,
    etaSeconds: null,
    statusHint: null,
    posterPath: null,
    libraryItemId: null,
    seriesLibraryItemId: null,
    releaseTitle: LEAKS[0],
    indexer: LEAKS[1],
    downloadClient: LEAKS[2],
    outputPath: LEAKS[3],
    statusMessages: [{ title: LEAKS[0], messages: [LEAKS[4]] }],
    ...fields,
  }
}

function livingEpisode(seasonNumber, episodeNumber, state, extra = {}) {
  return {
    seasonNumber,
    episodeNumber,
    title: extra.title ?? `Living probe ${seasonNumber}x${episodeNumber}`,
    overview: null,
    airDate: extra.airDateUtc ? extra.airDateUtc.slice(0, 10) : null,
    airDateUtc: extra.airDateUtc ?? null,
    monitored: state !== "unmonitored",
    hasFile: state === "available",
    state,
    arrival: extra.arrival ?? null,
  }
}

function livingSeason(seasonNumber, episodes) {
  const count = (states) => episodes.filter((episode) => states.includes(episode.state)).length
  return {
    seasonNumber,
    monitored: true,
    episodeCount: episodes.length,
    availableCount: count(["available"]),
    downloadingCount: count(["downloading", "importing", "stalled", "queued"]),
    missingCount: count(["missing"]),
    upcomingCount: count(["upcoming"]),
    nextAirDateUtc: episodes.map((episode) => episode.airDateUtc).filter((date) => date && Date.parse(date) > Date.now()).sort()[0] ?? null,
    episodes,
  }
}

const episodeCards = (ctx) => ctx.app.evaluate(`(() => {
  const section = [...document.querySelectorAll("main section")].find((candidate) => candidate.querySelector("h2")?.textContent === "Episodes")
  if (!section) return []
  return [...section.querySelectorAll("ul:not([aria-label='Seasons']) > li")].map((li) => ({ ghost: li.dataset.ghostEpisode ?? null, label: li.getAttribute("aria-label"), text: li.innerText.replace(/\\s+/g, " ").trim(), upgrade: li.querySelector('[aria-label^="Upgrade:"]')?.getAttribute("aria-label") ?? null }))
})()`)
const detailPlay = (ctx) => ctx.app.evaluate(`[...document.querySelectorAll(".detail-page button")].some((button) => button.innerText.trim() === "Play")`)

async function openFromSearch(ctx, name) {
  await ctx.park()
  if ((await ctx.pathname()) !== "/") await ctx.hover(SIDEBAR)
  await ctx.fill({ role: "textbox", name: "Search the library" }, name)
  await ctx.until(async () => (await ctx.pathname()) === `/library?search=${encodeURIComponent(name)}`, "the search route")
  await ctx.press({ role: "link", name: `Open details for ${name}` }, { nth: 0, timeout: 30000 })
  await ctx.until(async () => (await ctx.pathname()).startsWith("/item/"), `the ${name} page`)
}

async function openSettingsPage(ctx, name) {
  await ctx.hover(SIDEBAR)
  await ctx.press({ role: "link", name: "Settings" })
  await ctx.press({ role: "link", name, within: SETTINGS_NAV })
}

export default async function livingLibrary(ctx) {
  if (!ctx.account?.signedOut) throw new Error("living-library needs --account SERVER --signed-out: the app signs in through the loopback Companion proxy")
  const report = { checks: [] }
  const expect = (condition, message, observed) => {
    report.checks.push({ ok: Boolean(condition), message, observed })
    ctx.step(`${condition ? "ok" : "FAIL"}: ${message}${observed === undefined ? "" : ` (observed ${JSON.stringify(observed)})`}`)
    if (!condition) throw new Error(`check failed: ${message}`)
  }

  const movie = await pickMovie(ctx)
  const series = await pickSeries(ctx)
  if (!movie || !series) throw new Error(`the account needs a movie with a unique TMDB id and an unwatched series with 3 to 12 season 1 episodes (movie ${movie?.name}, series ${series?.name})`)
  report.picks = { movie, series }
  ctx.step(`movie ${movie.name} (TMDB ${movie.tmdb}) stays out of the catalog until the stub imports it; series ${series.name} (TVDB ${series.tvdb}, ${series.episodes.length} episodes in season 1, ghost season ${series.ghostSeason})`)

  const last = series.episodes.length
  for (const episode of series.episodes.slice(0, last - 2)) {
    ctx.restoreItemAfterRun(episode.id)
    await ctx.setPlayedOnServer(episode.id, true)
  }

  const state = { advertise: false, imported: false, livingRequests: [] }
  const movieArrival = arrival({ id: `radarr:movie:${movie.tmdb}`, kind: "movie", title: movie.name, tmdbId: movie.tmdb, status: "downloading", progress: 0.74, etaSeconds: 185, quality: "Bluray-1080p" })
  const nextArrival = arrival({ id: `sonarr:ep:${series.tvdb}:s1:e${last + 1}`, kind: "episode", title: "Living probe next", seriesTitle: series.name, seasonNumber: 1, episodeNumber: last + 1, tmdbId: series.tmdb, tvdbId: series.tvdb, status: "downloading", progress: 0.4, etaSeconds: 300, quality: "WEBDL-1080p" })
  const upgradeArrival = arrival({ id: `sonarr:ep:${series.tvdb}:s1:e1`, kind: "episode", title: series.episodes[0].name, seriesTitle: series.name, seasonNumber: 1, episodeNumber: 1, tmdbId: series.tmdb, tvdbId: series.tvdb, status: "downloading", progress: 0.2, etaSeconds: 900, quality: "Bluray-2160p" })
  const upcomingAt = new Date(Date.now() + 10 * DAY).toISOString()
  const seriesBody = {
    tracked: true,
    tmdbId: series.tmdb,
    tvdbId: series.tvdb,
    seriesStatus: "continuing",
    nextAiringUtc: upcomingAt,
    refreshedAt: new Date().toISOString(),
    seasons: [
      livingSeason(1, [
        ...series.episodes.map((episode) => livingEpisode(1, episode.number, "available", { title: episode.name, airDateUtc: new Date(Date.now() - 400 * DAY).toISOString(), arrival: episode.number === 1 ? upgradeArrival : null })),
        livingEpisode(1, last + 1, "downloading", { arrival: nextArrival, airDateUtc: new Date(Date.now() - 2 * DAY).toISOString() }),
        livingEpisode(1, last + 2, "missing", { airDateUtc: new Date(Date.now() - DAY).toISOString() }),
        livingEpisode(1, last + 3, "upcoming", { airDateUtc: upcomingAt }),
      ]),
      livingSeason(series.ghostSeason, [
        livingEpisode(series.ghostSeason, 1, "upcoming", { airDateUtc: new Date(Date.now() + 40 * DAY).toISOString() }),
        livingEpisode(series.ghostSeason, 2, "upcoming"),
      ]),
    ],
  }
  const arrivalsBody = () => ({
    items: state.imported ? [nextArrival, upgradeArrival] : [movieArrival, nextArrival, upgradeArrival],
    refreshedAt: new Date().toISOString(),
    sources: {
      radarr: { enabled: true, available: true, stale: false, refreshedAt: new Date().toISOString(), error: null },
      sonarr: { enabled: true, available: true, stale: false, refreshedAt: new Date().toISOString(), error: null },
    },
  })
  const movieBody = () => ({
    tracked: true,
    tmdbId: movie.tmdb,
    monitored: true,
    hasFile: state.imported,
    releaseStatus: "released",
    inCinemas: "2026-03-01",
    digitalRelease: "2026-06-01",
    physicalRelease: null,
    arrival: state.imported ? null : movieArrival,
    refreshedAt: new Date().toISOString(),
  })
  const hideMovie = (body) => {
    if (Array.isArray(body)) return body.filter((item) => item.Id !== movie.id)
    if (!Array.isArray(body?.Items) || !body.Items.some((item) => item.Id === movie.id)) return body
    return { ...body, Items: body.Items.filter((item) => item.Id !== movie.id), TotalRecordCount: Math.max(0, (body.TotalRecordCount ?? body.Items.length) - 1) }
  }
  const upstream = (url) => ctx.jellyfin(`${url.pathname}${url.search}`)
  const answer = (url, method) => {
    if (method !== "GET") return null
    const path = url.pathname
    if (path === "/MediaFlick/info") {
      return upstream(url).then((info) => ({
        status: 200,
        body: { ...info, capabilities: [...info.capabilities.filter((capability) => capability !== CAPABILITY), ...(state.advertise ? [CAPABILITY] : [])] },
      }))
    }
    if (path.startsWith("/MediaFlick/living/")) {
      state.livingRequests.push({ at: new Date().toISOString(), path, search: url.search, advertised: state.advertise })
      if (path === "/MediaFlick/living/arrivals") return { status: 200, body: arrivalsBody() }
      if (path === "/MediaFlick/living/movie") {
        return numeric(url.searchParams.get("tmdbId")) === movie.tmdb
          ? { status: 200, body: movieBody() }
          : { status: 200, body: { tracked: false, tmdbId: numeric(url.searchParams.get("tmdbId")), monitored: false, hasFile: false, releaseStatus: null, inCinemas: null, digitalRelease: null, physicalRelease: null, arrival: null, refreshedAt: null } }
      }
      if (path === "/MediaFlick/living/series") {
        const matches = numeric(url.searchParams.get("tvdbId")) === series.tvdb || numeric(url.searchParams.get("tmdbId")) === series.tmdb
        return { status: 200, body: matches ? seriesBody : { tracked: false, tmdbId: null, tvdbId: null, seriesStatus: null, nextAiringUtc: null, seasons: [], refreshedAt: null } }
      }
      return { status: 404, body: { error: "unknown living route" } }
    }
    if (path === `/MediaFlick/seerr/media/movie/${movie.tmdb}` && !state.imported) {
      return upstream(url).then((detail) => ({ status: 200, body: { ...detail, status: "processing", activity: "downloading" } }))
    }
    if (path === `/MediaFlick/seerr/media/tv/${series.tmdb}`) {
      return upstream(url).then((detail) => {
        const seasons = (detail.seasons ?? []).filter((season) => season.seasonNumber !== series.ghostSeason)
        const ghost = { seasonNumber: series.ghostSeason, name: `Season ${series.ghostSeason}`, episodeCount: 2, airDate: null, status: "unknown", status4k: "unknown", activity: null, activity4k: null }
        return { status: 200, body: { ...detail, seasons: [...seasons, ghost] } }
      })
    }
    if (!state.imported && (path === "/Items" || path === "/Items/Latest")) {
      return upstream(url).then((body) => ({ status: 200, body: hideMovie(body) }))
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
    }, "the first sync through the proxy to finish", 300000)
    const hidden = (await ctx.api(`/api/living/landed?ids=${encodeURIComponent(movieArrival.id)}`)).body
    expect(hidden?.items?.length === 0, `${movie.name} is not in library.db before the stub imports it`, hidden)

    ctx.step("phase 1: the Companion does not advertise living-library-v1")
    const absent = (await ctx.api("/api/living/arrivals")).body
    expect(absent?.available === false && absent.items.length === 0, "/api/living/arrivals answers available: false without the capability", absent)
    await openFromSearch(ctx, series.name)
    await ctx.find({ role: "list", name: "Seasons" }, { timeout: 30000 })
    await ctx.until(async () => (await episodeCards(ctx)).length >= last, "the owned episode cards")
    const plainCards = await episodeCards(ctx)
    const plainText = await pageText(ctx)
    expect(plainCards.every((card) => card.ghost === null) && plainCards.length === last, `the series page shows only the ${last} owned episodes`, plainCards.map((card) => card.ghost ?? "owned"))
    expect(!/Binge guard|Downloading ·|not in your library/.test(plainText) && !(await ctx.exists({ role: "button", name: `Season ${series.ghostSeason} (not in your library)` })), "no ghost season, ghost episode, binge guard or arrivals pill without the capability")
    expect(!(await ctx.exists({ role: "heading", name: "Unexpected Application Error!" })), "no application error without the capability")
    await ctx.park()
    await ctx.screenshot("00-series-without-living")
    await openSettingsPage(ctx, "MediaFlick Companion")
    await ctx.until(async () => (await pageText(ctx)).includes("Living library"), "Companion settings to name the missing Living library feature", 30000)
    await ctx.screenshot("01-companion-living-missing")
    expect(state.livingRequests.length === 0, "Desktop sent no living-library request to the Companion without the capability", state.livingRequests)

    ctx.step("phase 2: the Companion advertises living-library-v1")
    state.advertise = true
    await ctx.press({ role: "link", name: "Collections", within: SETTINGS_NAV })
    await ctx.until(async () => (await ctx.api("/api/companion/info")).body?.info?.capabilities?.includes(CAPABILITY), "the re-probe to see living-library-v1", 30000)
    const pill = { role: "button", name: "Downloading · 3" }
    await ctx.hover(SIDEBAR)
    await ctx.find(pill, { timeout: 60000 })
    const living = (await ctx.api("/api/living/arrivals")).body
    report.arrivals = living
    const byId = Object.fromEntries((living?.items ?? []).map((item) => [item.id, item]))
    expect(living?.available === true && living.items.length === 3, "/api/living/arrivals carries the three arrivals", living?.items?.length)
    expect(byId[nextArrival.id]?.seriesLibraryItemId === series.id && byId[nextArrival.id]?.libraryItemId === null, "the next episode's arrival joins its series from library.db", byId[nextArrival.id])
    expect(byId[upgradeArrival.id]?.libraryItemId === series.episodes[0].id, "the upgrade arrival joins the owned episode from library.db", byId[upgradeArrival.id]?.libraryItemId)
    expect(byId[movieArrival.id]?.libraryItemId === null, "the movie arrival has no library item before it lands", byId[movieArrival.id]?.libraryItemId)
    const wire = JSON.stringify(living)
    expect(LEAKS.every((leak) => !wire.includes(leak)), "Desktop's answer drops the release, indexer, download client, path and status text the stub added")

    await ctx.press(pill)
    await ctx.find({ role: "list", name: "Live arrivals" })
    const popover = await ctx.app.evaluate(`document.querySelector('[data-slot="popover-content"]')?.innerText ?? ""`)
    report.popover = popover
    expect(popover.includes(movie.name) && popover.includes("Downloading 74% · 3m left") && popover.toLowerCase().includes("bluray-1080p"), "the popover lists the movie with its percentage, ETA and quality", popover)
    expect(popover.includes(`${series.name} S1E${last + 1}`) && popover.includes("Downloading 40% · 5m left") && popover.toLowerCase().includes("webdl-1080p"), "the popover lists the downloading episode", popover)
    expect(LEAKS.every((leak) => !popover.includes(leak)), "no release, tracker, client, path or status text reaches the popover")
    await ctx.screenshot("02-arrivals-popover")

    await ctx.press({ role: "link", name: `${series.name} S1E${last + 1}, Downloading 40% · 5m left` })
    await ctx.until(async () => (await ctx.pathname()).startsWith(`/item/${encodeURIComponent(series.id)}`), "the series page from the popover")
    await ctx.park()
    await ctx.until(async () => (await episodeCards(ctx)).length === last + 3, "the owned and ghost episodes of season 1", 30000)
    const cards = await episodeCards(ctx)
    report.seasonOne = cards
    expect(JSON.stringify(cards.map((card) => card.ghost ?? "owned")) === JSON.stringify([...series.episodes.map(() => "owned"), "downloading", "missing", "upcoming"]), "season 1 interleaves owned, downloading, missing and upcoming episodes in episode order", cards.map((card) => card.ghost ?? "owned"))
    expect(cards[last].label === `Episode ${last + 1}, Downloading 40% · 5m left`, "the downloading ghost episode shows its live progress", cards[last].label)
    expect(cards[last + 2].label?.startsWith(`Episode ${last + 3}, Airs `), "the upcoming ghost episode shows its air date", cards[last + 2].label)
    expect(cards[0].upgrade === "Upgrade: Downloading 20% · 15m left", "the owned first episode carries the active upgrade badge", cards[0].upgrade)
    const bingeText = (await pageText(ctx))
    expect(bingeText.includes(`2 episodes left. S1E${last + 1} is downloading (40%, 5m left).`), "the binge guard warns that two episodes remain before the downloading one", bingeText.match(/[^\n]*episodes? left[^\n]*/)?.[0])
    await ctx.app.evaluate(`[...document.querySelectorAll("main section h2")].find((heading) => heading.textContent === "Episodes")?.scrollIntoView({ block: "start" })`)
    await ctx.screenshot("03-series-ghost-episodes")

    const ghostTab = { role: "button", name: `Season ${series.ghostSeason} (not in your library)` }
    await ctx.press(ghostTab)
    await ctx.until(async () => (await ctx.state(ghostTab)).pressed === true, "the ghost season to be selected")
    await ctx.until(async () => (await episodeCards(ctx)).filter((card) => card.ghost === "upcoming").length === 2, "the ghost season's upcoming episodes")
    await ctx.screenshot("04-ghost-season")
    await ctx.press({ role: "button", name: `Request Season ${series.ghostSeason}` })
    await ctx.find({ role: "dialog" })
    const ghostCheckbox = await ctx.app.evaluate(`(() => {
      const rows = [...document.querySelectorAll('[role="dialog"] label')].filter((row) => row.querySelector('[role="checkbox"]'))
      return rows.map((row) => ({ text: row.innerText.replace(/\\s+/g, " ").trim(), checked: row.querySelector('[role="checkbox"]')?.getAttribute("data-state") === "checked" }))
    })()`)
    report.requestDialog = ghostCheckbox
    const ghostRow = ghostCheckbox.find((row) => row.text.startsWith(`Season ${series.ghostSeason}`))
    expect(ghostRow?.checked === true && ghostCheckbox.filter((row) => row.checked).length === 1, `the request dialog preselects only Season ${series.ghostSeason}`, ghostCheckbox)
    await ctx.screenshot("05-request-season-dialog")
    await ctx.press({ role: "button", name: "Cancel" })
    await ctx.until(async () => !(await ctx.exists({ role: "dialog" })), "the request dialog to close")

    await ctx.hover(SIDEBAR)
    await ctx.press(pill)
    await ctx.press({ role: "link", name: `${movie.name}, Downloading 74% · 3m left` })
    await ctx.until(async () => (await ctx.pathname()) === `/discover/movie/${movie.tmdb}`, "the movie's Discover page from the popover")
    await ctx.park()
    const cta = { role: "status", name: "Downloading 74% · 3m left" }
    await ctx.find(cta, { timeout: 30000 })
    expect(!(await detailPlay(ctx)), "the Discover page shows the download, not Play, before the movie lands")
    await ctx.screenshot("06-discover-downloading")

    ctx.step("the stub imports the movie: Radarr's queue drops it and Jellyfin announces it")
    state.imported = true
    const pushedTo = proxy.push({ MessageType: "LibraryChanged", MessageId: "0f5c1d7e9c8b4a2f8e6d5c4b3a291807", Data: { ItemsAdded: [movie.id], ItemsUpdated: [], ItemsRemoved: [], FoldersAddedTo: [], FoldersRemovedFrom: [], CollectionFolders: [] } })
    expect(pushedTo > 0, "the proxy pushed LibraryChanged on the app's open WebSocket", pushedTo)
    await ctx.until(() => detailPlay(ctx), "the Discover page to flip to Play", 60000)
    expect(!(await ctx.exists(cta)), "the download pill is gone once the movie landed")
    await ctx.until(async () => (await pageText(ctx)).includes(`${movie.name} is ready to play`), "the ready-to-play toast", 30000)
    expect(await ctx.exists({ role: "link", name: "Open in library" }), "Open in library sits beside Play")
    const landed = await ctx.api(`/api/living/movie?tmdbId=${movie.tmdb}`)
    expect(landed.body?.libraryItemId === movie.id, "/api/living/movie resolves the landed movie from library.db", landed.body?.libraryItemId)
    await ctx.screenshot("07-discover-ready-to-play")

    report.livingRequests = state.livingRequests
    report.pushed = proxy.stats.pushed
  } finally {
    ctx.writeEvidence("living-library.json", JSON.stringify(report, null, 2))
  }
}
