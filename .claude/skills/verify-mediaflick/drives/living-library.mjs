const SIDEBAR = { css: '[data-sidebar="sidebar"]' }
const SETTINGS_NAV = { role: "navigation", name: "Settings navigation" }
const CAPABILITY = "living-library-v1"
const SERIES_STATUSES = "living-series-statuses-v1"
const LEAKS = ["Living.Probe.2026.1080p.x264-LEAKGROUP", "LeakTracker", "LeakClient", "/downloads/leak-path", "leak: tracker said unregistered"]
const DAY = 24 * 60 * 60_000

const pageText = (ctx) => ctx.app.evaluate("document.body.innerText")
const numeric = (value) => (value && /^\d+$/.test(value) ? Number(value) : null)
const unplayed = (item) => item.UserData?.Played !== true && !(item.UserData?.PlaybackPositionTicks > 0)

async function pickMovies(ctx) {
  const { Items = [] } = await ctx.jellyfin(`/Items?userId=${ctx.account.userId}&Recursive=true&IncludeItemTypes=Movie&Fields=ProviderIds&SortBy=SortName&SortOrder=Ascending`)
  const counts = new Map()
  for (const item of Items) {
    const tmdb = numeric(item.ProviderIds?.Tmdb)
    if (tmdb) counts.set(tmdb, (counts.get(tmdb) ?? 0) + 1)
  }
  return Items
    .filter((item) => counts.get(numeric(item.ProviderIds?.Tmdb)) === 1)
    .slice(0, 2)
    .map((item) => ({ id: item.Id, name: item.Name, tmdb: numeric(item.ProviderIds.Tmdb) }))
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
    if (episodes.length < 4 || episodes.length > 12 || !episodes.every(unplayed) || numbers.some((number, index) => number !== index + 1)) continue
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

const ghostCards = (cards) => cards.map((card) => card.ghost ?? "owned")
const toasts = (ctx) => ctx.app.evaluate(`[...document.querySelectorAll("[data-sonner-toast]")].map((toast) => toast.innerText.replace(/\\s+/g, " ").trim())`)
const attributeStartsWith = (ctx, selector, attribute, prefix) => ctx.app.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.getAttribute(${JSON.stringify(attribute)}) ?? "").filter((value) => value.startsWith(${JSON.stringify(prefix)}))`)
const popoverText = (ctx) => ctx.app.evaluate(`document.querySelector('[data-slot="popover-content"]')?.innerText ?? ""`)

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

  const [movie, owned] = await pickMovies(ctx)
  const series = await pickSeries(ctx)
  if (!movie || !owned || !series) throw new Error(`the account needs two movies with unique TMDB ids and an unwatched series with 4 to 12 season 1 episodes (movies ${movie?.name}, ${owned?.name}, series ${series?.name})`)
  const last = series.episodes.length
  const middle = series.episodes[Math.ceil(last / 2) - 1]
  report.picks = { movie, owned, series, middle }
  ctx.step(`movie ${movie.name} (TMDB ${movie.tmdb}) and episode S1E${middle.number} stay out of the catalog until the stub imports them; ${owned.name} gets an upgrade; series ${series.name} (TVDB ${series.tvdb}, ${last} episodes in season 1, ghost season ${series.ghostSeason})`)

  for (const episode of series.episodes.slice(0, last - 2)) {
    ctx.restoreItemAfterRun(episode.id)
    await ctx.setPlayedOnServer(episode.id, true)
  }

  const state = { advertise: false, movieImported: false, episodeImported: false, livingRequests: [] }
  const hidden = () => new Set([...(state.movieImported ? [] : [movie.id]), ...(state.episodeImported ? [] : [middle.id])])
  const episodeArrival = (number, fields) => arrival({ id: `sonarr:ep:${series.tvdb}:s1:e${number}`, kind: "episode", title: `Living probe 1x${number}`, seriesTitle: series.name, seasonNumber: 1, episodeNumber: number, tmdbId: series.tmdb, tvdbId: series.tvdb, ...fields })
  const movieArrival = arrival({ id: `radarr:movie:${movie.tmdb}`, kind: "movie", title: movie.name, tmdbId: movie.tmdb, status: "downloading", progress: 0.74, etaSeconds: 185, quality: "Bluray-1080p" })
  const ownedUpgrade = arrival({ id: `radarr:movie:${owned.tmdb}`, kind: "movie", title: owned.name, tmdbId: owned.tmdb, status: "downloading", progress: 0.5, etaSeconds: 600, quality: "Remux-2160p" })
  const warningMovie = arrival({ id: "radarr:movie:999999901", kind: "movie", title: "Warning probe movie", tmdbId: 999999901, status: "warning", progress: 1, statusHint: "Import needs review", quality: "WEBDL-720p" })
  const middleArrival = episodeArrival(middle.number, { status: "downloading", progress: 0.6, etaSeconds: 120, quality: "WEBDL-1080p" })
  const nextArrival = episodeArrival(last + 1, { status: "downloading", progress: 0.4, etaSeconds: 300, quality: "WEBDL-1080p" })
  const stalledArrival = episodeArrival(last + 2, { status: "stalled", progress: 0.1, statusHint: "Download stalled", quality: "WEBDL-1080p" })
  const upgradeArrival = episodeArrival(1, { title: series.episodes[0].name, status: "downloading", progress: 0.2, etaSeconds: 900, quality: "Bluray-2160p" })
  const upcomingAt = new Date(Date.now() + 10 * DAY).toISOString()
  const seriesBody = () => ({
    tracked: true,
    tmdbId: series.tmdb,
    tvdbId: series.tvdb,
    seriesStatus: "continuing",
    nextAiringUtc: upcomingAt,
    refreshedAt: new Date().toISOString(),
    seasons: [
      livingSeason(1, [
        ...series.episodes.map((episode) => episode.id === middle.id && !state.episodeImported
          ? livingEpisode(1, episode.number, "downloading", { arrival: middleArrival, airDateUtc: new Date(Date.now() - 400 * DAY).toISOString() })
          : livingEpisode(1, episode.number, "available", { title: episode.name, airDateUtc: new Date(Date.now() - 400 * DAY).toISOString(), arrival: episode.number === 1 && !state.episodeImported ? upgradeArrival : null })),
        livingEpisode(1, last + 1, "downloading", { arrival: nextArrival, airDateUtc: new Date(Date.now() - 2 * DAY).toISOString() }),
        livingEpisode(1, last + 2, "stalled", { arrival: stalledArrival, airDateUtc: new Date(Date.now() - 2 * DAY).toISOString() }),
        livingEpisode(1, last + 3, "missing", { airDateUtc: new Date(Date.now() - DAY).toISOString() }),
        livingEpisode(1, last + 4, "upcoming", { airDateUtc: upcomingAt }),
      ]),
      livingSeason(series.ghostSeason, [
        livingEpisode(series.ghostSeason, 1, "upcoming", { airDateUtc: new Date(Date.now() + 40 * DAY).toISOString() }),
        livingEpisode(series.ghostSeason, 2, "upcoming"),
      ]),
    ],
  })
  const arrivalsBody = () => ({
    items: [
      ...(state.movieImported ? [] : [movieArrival]),
      ownedUpgrade,
      warningMovie,
      ...(state.episodeImported ? [] : [middleArrival]),
      nextArrival,
      stalledArrival,
      ...(state.episodeImported ? [] : [upgradeArrival]),
    ],
    refreshedAt: new Date().toISOString(),
    sources: {
      radarr: { enabled: true, available: true, stale: false, refreshedAt: new Date().toISOString(), error: null, truncated: false },
      sonarr: { enabled: true, available: true, stale: false, refreshedAt: new Date().toISOString(), error: null, truncated: false },
    },
  })
  const movieBody = () => ({
    tracked: true,
    tmdbId: movie.tmdb,
    monitored: true,
    hasFile: state.movieImported,
    releaseStatus: "released",
    inCinemas: "2026-03-01",
    digitalRelease: "2026-06-01",
    physicalRelease: null,
    arrival: state.movieImported ? null : movieArrival,
    refreshedAt: new Date().toISOString(),
  })
  const hide = (body) => {
    const ids = hidden()
    if (Array.isArray(body)) return body.filter((item) => !ids.has(item.Id))
    if (!Array.isArray(body?.Items) || !body.Items.some((item) => ids.has(item.Id))) return body
    const kept = body.Items.filter((item) => !ids.has(item.Id))
    return { ...body, Items: kept, TotalRecordCount: Math.max(0, (body.TotalRecordCount ?? body.Items.length) - (body.Items.length - kept.length)) }
  }
  const upstream = (url) => ctx.jellyfin(`${url.pathname}${url.search}`)
  const answer = (url, method) => {
    if (method !== "GET") return null
    const path = url.pathname
    if (path === "/MediaFlick/info") {
      return upstream(url).then((info) => ({
        status: 200,
        body: { ...info, capabilities: [...info.capabilities.filter((capability) => ![CAPABILITY, SERIES_STATUSES].includes(capability)), ...(state.advertise ? [CAPABILITY] : [])] },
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
        return { status: 200, body: matches ? seriesBody() : { tracked: false, tmdbId: null, tvdbId: null, seriesStatus: null, nextAiringUtc: null, seasons: [], refreshedAt: null } }
      }
      return { status: 404, body: { error: "unknown living route" } }
    }
    if (path === `/MediaFlick/seerr/media/movie/${movie.tmdb}` && !state.movieImported) {
      return upstream(url).then((detail) => ({ status: 200, body: { ...detail, status: "processing", activity: "downloading" } }))
    }
    if (path === `/MediaFlick/seerr/media/tv/${series.tmdb}`) {
      return upstream(url).then((detail) => {
        const ghosts = [series.ghostSeason, series.ghostSeason + 1]
        const seasons = (detail.seasons ?? []).filter((season) => !ghosts.includes(season.seasonNumber))
        const unrequested = ghosts.map((seasonNumber) => ({ seasonNumber, name: `Season ${seasonNumber}`, episodeCount: 2, airDate: null, status: "unknown", status4k: "unknown", activity: null, activity4k: null }))
        return { status: 200, body: { ...detail, seasons: [...seasons, ...unrequested] } }
      })
    }
    if (hidden().size && (path === "/Items" || path === "/Items/Latest")) {
      return upstream(url).then((body) => ({ status: 200, body: hide(body) }))
    }
    return null
  }
  const pill = { role: "button", name: "Downloading · 7, 2 need attention" }
  const openPopover = async () => {
    await ctx.hover(SIDEBAR)
    await ctx.press(pill)
    await ctx.find({ role: "list", name: "Live arrivals" })
  }
  const pushAdded = (id) => proxy.push({ MessageType: "LibraryChanged", MessageId: `${Date.now().toString(16)}0f5c1d7e9c8b4a2f8e6d5c4b`.slice(0, 32), Data: { ItemsAdded: [id], ItemsUpdated: [], ItemsRemoved: [], FoldersAddedTo: [], FoldersRemovedFrom: [], CollectionFolders: [] } })
  const proxy = await ctx.proxy({ upstream: ctx.account.server, answer })
  try {
    await ctx.fill({ role: "textbox", name: "Server" }, proxy.url)
    await ctx.quickConnect({ approve: true, timeout: 60000 })
    ctx.revokeAppSessionAfterRun()
    await ctx.until(async () => {
      const status = (await ctx.api("/api/status")).body
      return status?.bootstrap?.state === "ready" && status.syncProgress?.active === false
    }, "the first sync through the proxy to finish", 300000)
    const notYet = (await ctx.api(`/api/living/landed?ids=${encodeURIComponent(`${movieArrival.id},${middleArrival.id}`)}`)).body
    expect(notYet?.items?.length === 0, `${movie.name} and S1E${middle.number} are not in library.db before the stub imports them`, notYet)

    ctx.step("phase 1: the Companion does not advertise living-library-v1")
    const absent = (await ctx.api("/api/living/arrivals")).body
    expect(absent?.available === false && absent.items.length === 0, "/api/living/arrivals answers available: false without the capability", absent)
    await openFromSearch(ctx, series.name)
    await ctx.find({ role: "list", name: "Seasons" }, { timeout: 30000 })
    await ctx.until(async () => (await episodeCards(ctx)).length >= last - 1, "the owned episode cards")
    const plainCards = await episodeCards(ctx)
    expect(plainCards.every((card) => card.ghost === null) && plainCards.length === last - 1, `the series page shows only the ${last - 1} owned episodes the catalog holds`, ghostCards(plainCards))
    await ctx.hover(SIDEBAR)
    const pills = await attributeStartsWith(ctx, "button", "aria-label", "Downloading ·")
    const binge = await attributeStartsWith(ctx, '[role="group"]', "aria-label", "Binge guard")
    expect(pills.length === 0 && binge.length === 0 && !(await ctx.exists({ role: "button", name: `Season ${series.ghostSeason} (not in your library)` })), "with the sidebar open: no arrivals pill, no binge guard group and no ghost season without the capability", { pills, binge })
    expect(!(await ctx.exists({ role: "heading", name: "Unexpected Application Error!" })), "no application error without the capability")
    await ctx.park()
    await ctx.screenshot("00-series-without-living")
    await openSettingsPage(ctx, "MediaFlick Companion")
    await ctx.until(async () => /Living library\s+needs Companion/i.test(await pageText(ctx)), "Companion settings to say what the Living library needs", 30000)
    await ctx.screenshot("01-companion-living-missing")
    expect(state.livingRequests.length === 0, "Desktop sent no living-library request to the Companion without the capability", [...state.livingRequests])

    await ctx.app.evaluate(`(() => {
      window.__livingToasts = []
      new MutationObserver(() => {
        for (const toast of document.querySelectorAll("[data-sonner-toast]")) {
          const text = toast.innerText.replace(/\\s+/g, " ").trim()
          if (text && !window.__livingToasts.includes(text)) window.__livingToasts.push(text)
        }
      }).observe(document.body, { childList: true, subtree: true, characterData: true })
    })()`)
    ctx.step("phase 2: the Companion advertises living-library-v1")
    state.advertise = true
    await ctx.press({ role: "link", name: "Collections", within: SETTINGS_NAV })
    await ctx.until(async () => (await ctx.api("/api/companion/info")).body?.info?.capabilities?.includes(CAPABILITY), "the re-probe to see living-library-v1", 30000)
    await ctx.hover(SIDEBAR)
    await ctx.find(pill, { timeout: 60000 })
    const attention = await ctx.app.evaluate(`document.querySelector('button[aria-label^="Downloading ·"]')?.hasAttribute("data-attention") ?? false`)
    expect(attention, "the pill names the stalled and warning arrivals and carries data-attention", attention)
    const living = (await ctx.api("/api/living/arrivals")).body
    report.arrivals = living
    const byId = Object.fromEntries((living?.items ?? []).map((item) => [item.id, item]))
    expect(living?.available === true && living.items.length === 7, "/api/living/arrivals carries the seven arrivals", living?.items?.length)
    expect(byId[nextArrival.id]?.seriesLibraryItemId === series.id && byId[nextArrival.id]?.libraryItemId === null, "the next episode's arrival joins its series from library.db", byId[nextArrival.id])
    expect(byId[upgradeArrival.id]?.libraryItemId === series.episodes[0].id, "the upgrade arrival joins the owned episode from library.db", byId[upgradeArrival.id]?.libraryItemId)
    expect(byId[ownedUpgrade.id]?.libraryItemId === owned.id, `the upgrade of ${owned.name} joins the owned movie`, byId[ownedUpgrade.id]?.libraryItemId)
    expect(byId[movieArrival.id]?.libraryItemId === null && byId[middleArrival.id]?.libraryItemId === null, "the hidden movie and episode have no library item before they land")
    const wire = JSON.stringify(living)
    expect(LEAKS.every((leak) => !wire.includes(leak)), "Desktop's answer drops the release, indexer, download client, path and status text the stub added")

    await openPopover()
    const popover = await popoverText(ctx)
    report.popover = popover
    expect(popover.includes(movie.name) && popover.includes("Downloading 74% · 3m left") && popover.toLowerCase().includes("bluray-1080p"), "the popover lists the movie with its percentage, ETA and quality", popover)
    expect(popover.includes(`${series.name} S1E${last + 1}`) && popover.includes("Downloading 40% · 5m left") && popover.includes(`Living probe 1x${last + 1}`), "the popover lists the downloading episode with its title while spoiler protection is off", popover)
    expect(popover.includes("Import needs review") && popover.includes("Download stalled"), "the popover shows the warning and stalled hints", popover)
    expect(LEAKS.every((leak) => !popover.includes(leak)), "no release, tracker, client, path or status text reaches the popover")
    await ctx.screenshot("02-arrivals-popover")

    await ctx.press({ role: "link", name: `${series.name} S1E${last + 1}: Downloading 40% · 5m left` })
    await ctx.until(async () => (await ctx.pathname()).startsWith(`/item/${encodeURIComponent(series.id)}`), "the series page from the popover")
    await ctx.park()
    await ctx.until(async () => (await episodeCards(ctx)).length === last + 4, "the owned and ghost episodes of season 1", 30000)
    const cards = await episodeCards(ctx)
    report.seasonOne = cards
    const expected = [...series.episodes.map((episode) => (episode.id === middle.id ? "downloading" : "owned")), "downloading", "stalled", "missing", "upcoming"]
    expect(JSON.stringify(ghostCards(cards)) === JSON.stringify(expected), `season 1 puts the missing S1E${middle.number} between its neighbours and the downloading, stalled, missing and upcoming ghosts after the owned episodes`, ghostCards(cards))
    expect(cards[middle.number - 1].label === `Episode ${middle.number}, Downloading 60% · 2m left`, "the middle ghost episode shows its live progress", cards[middle.number - 1].label)
    expect(cards[last].label === `Episode ${last + 1}, Downloading 40% · 5m left`, "the downloading ghost episode shows its live progress", cards[last].label)
    expect(cards[last + 3].label?.startsWith(`Episode ${last + 4}, Airs `), "the upcoming ghost episode shows its air date", cards[last + 3].label)
    expect(cards[last + 2].text.includes(`Living probe 1x${last + 3}`), "a ghost card shows its title while spoiler protection is off", cards[last + 2].text)
    expect(cards[0].upgrade === "Upgrade: Downloading 20% · 15m left", "the owned first episode carries the active upgrade badge", cards[0].upgrade)
    const bingeText = await pageText(ctx)
    expect(bingeText.includes(`2 episodes left. S1E${last + 1} is downloading (40%, 5m left).`), "the binge guard warns that two episodes remain before the downloading one", bingeText.match(/[^\n]*episodes? left[^\n]*/)?.[0])
    const activity = await attributeStartsWith(ctx, '[role="group"]', "aria-label", "")
    expect(activity.some((label) => label.startsWith("Arriving: 3 episodes · ")) && activity.includes("Upgrade: Downloading 20% · 15m left"), "the series hero splits arriving episodes from the active upgrade", activity)
    await ctx.app.evaluate(`[...document.querySelectorAll("main section h2")].find((heading) => heading.textContent === "Episodes")?.scrollIntoView({ block: "start" })`)
    await ctx.screenshot("03-series-ghost-episodes")

    const ghostTab = { role: "button", name: `Season ${series.ghostSeason} (not in your library)` }
    await ctx.press(ghostTab)
    await ctx.until(async () => (await ctx.state(ghostTab)).pressed === true, "the ghost season to be selected")
    await ctx.until(async () => (await episodeCards(ctx)).filter((card) => card.ghost === "upcoming").length === 2, "the ghost season's upcoming episodes")
    await ctx.screenshot("04-ghost-season")
    await ctx.press({ role: "button", name: `Request season ${series.ghostSeason}` })
    await ctx.find({ role: "dialog" })
    const dialogRows = await ctx.app.evaluate(`[...document.querySelectorAll('[role="dialog"] label')].filter((row) => row.querySelector('[role="checkbox"]')).map((row) => ({ text: row.innerText.replace(/\\s+/g, " ").trim(), checked: row.querySelector('[role="checkbox"]').getAttribute("data-state") === "checked" }))`)
    report.requestDialog = dialogRows
    const ghostRow = dialogRows.find((row) => row.text.startsWith(`Season ${series.ghostSeason}`))
    expect(ghostRow?.checked === true && dialogRows.filter((row) => row.checked).length === 1 && dialogRows.some((row) => row.text.startsWith(`Season ${series.ghostSeason + 1}`) && !row.checked), `the request dialog preselects only Season ${series.ghostSeason}, not the other unrequested season`, dialogRows)
    await ctx.screenshot("05-request-season-dialog")
    await ctx.press({ role: "button", name: "Cancel" })
    await ctx.until(async () => !(await ctx.exists({ role: "dialog" })), "the request dialog to close")

    await openPopover()
    await ctx.press({ role: "link", name: `${owned.name}: Downloading 50% · 10m left` })
    await ctx.until(async () => (await ctx.pathname()).startsWith(`/item/${encodeURIComponent(owned.id)}`), `the ${owned.name} page from the popover`)
    await ctx.park()
    await ctx.find({ role: "group", name: "Upgrade: Downloading 50% · 10m left" }, { timeout: 30000 })
    expect(true, `${owned.name}'s page shows its active upgrade`)
    await ctx.screenshot("06-owned-movie-upgrade")

    await ctx.until(async () => (await ctx.api("/api/living/arrivals")).body?.items?.length === 7, "the arrivals to be polled again")
    await ctx.app.evaluate("new Promise((resolve) => setTimeout(resolve, 13000))")
    const earlyToasts = await ctx.app.evaluate("window.__livingToasts")
    expect(!earlyToasts.some((text) => text.includes(" is ready to play")), "no arrival that was already in the library raised a ready-to-play toast after two polls", earlyToasts)
    ctx.step("spoiler protection on")
    await openSettingsPage(ctx, "Playback")
    await ctx.press({ role: "switch", name: "Spoiler protection" })
    if (await ctx.exists({ role: "button", name: "Dismiss update notification" })) await ctx.press({ role: "button", name: "Dismiss update notification" })
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(async () => (await ctx.api("/api/settings/viewing")).body?.spoilerProtection === true, "spoiler protection to be saved", 30000)
    await openPopover()
    const guarded = await popoverText(ctx)
    expect(!guarded.includes("Living probe") && guarded.includes(`${series.name} S1E${last + 1}`), "with spoiler protection the popover names episodes only by code", guarded)
    await ctx.press({ role: "link", name: `${series.name} S1E${last + 1}: Downloading 40% · 5m left` })
    await ctx.until(async () => (await ctx.pathname()).startsWith(`/item/${encodeURIComponent(series.id)}`), "the series page again")
    await ctx.park()
    await ctx.until(async () => (await episodeCards(ctx)).length === last + 4, "the season 1 cards again", 30000)
    const guardedCards = await episodeCards(ctx)
    expect(guardedCards.filter((card) => card.ghost).every((card) => !card.text.includes("Living probe")), "with spoiler protection no ghost card shows an episode title", guardedCards.filter((card) => card.ghost).map((card) => card.text))
    await ctx.screenshot("07-spoiler-protected")

    await openPopover()
    await ctx.press({ role: "link", name: `${movie.name}: Downloading 74% · 3m left` })
    await ctx.until(async () => (await ctx.pathname()) === `/discover/movie/${movie.tmdb}`, "the movie's Discover page from the popover")
    await ctx.park()
    const cta = { role: "group", name: "Downloading 74% · 3m left" }
    await ctx.find(cta, { timeout: 30000 })
    expect(!(await detailPlay(ctx)), "the Discover page shows the download, not Play, before the movie lands")
    await ctx.screenshot("08-discover-downloading")

    ctx.step("the stub imports the movie: Radarr's queue drops it and Jellyfin announces it")
    state.movieImported = true
    expect(pushAdded(movie.id) > 0, "the proxy pushed LibraryChanged for the movie on the app's open WebSocket")
    await ctx.until(() => detailPlay(ctx), "the Discover page to flip to Play", 60000)
    expect(!(await ctx.exists(cta)), "the download pill is gone once the movie landed")
    await ctx.until(async () => (await toasts(ctx)).some((text) => text.includes(`${movie.name} is ready to play`)), "the movie's ready-to-play toast", 30000)
    expect(await ctx.exists({ role: "link", name: "Open in library" }), "Open in library sits beside Play")
    const landed = await ctx.api(`/api/living/movie?tmdbId=${movie.tmdb}`)
    expect(landed.body?.libraryItemId === movie.id, "/api/living/movie resolves the landed movie from library.db", landed.body?.libraryItemId)
    await ctx.screenshot("09-discover-ready-to-play")
    await ctx.press({ css: "[data-sonner-toast] [data-cancel]" })
    await ctx.until(async () => (await ctx.pathname()).startsWith(`/item/${encodeURIComponent(movie.id)}`), "the toast's Open to reach the movie's library page")
    expect(true, "the movie toast's Open action opens the landed movie")

    ctx.step("the stub imports the middle episode and finishes the upgrade")
    await openFromSearch(ctx, series.name)
    await ctx.until(async () => (await episodeCards(ctx)).length === last + 4, "the season 1 cards before the episode lands", 30000)
    await ctx.until(async () => (await toasts(ctx)).length === 0, "earlier toasts to close", 30000)
    state.episodeImported = true
    ctx.restoreItemAfterRun(middle.id)
    expect(pushAdded(middle.id) > 0, `the proxy pushed LibraryChanged for S1E${middle.number}`)
    await ctx.until(async () => (await toasts(ctx)).some((text) => text.includes(`${series.name} S1E${middle.number} is ready to play`)), "the episode's ready-to-play toast", 60000)
    const landedToasts = await ctx.app.evaluate("window.__livingToasts")
    report.toasts = landedToasts
    expect(!landedToasts.some((text) => text.includes(`${series.name} S1E1 is ready`) || text.includes(`${owned.name} is ready`)), "no upgrade (S1E1 or the owned movie) raised a toast during the whole run", landedToasts)
    await ctx.screenshot("10-episode-landed")
    await ctx.press({ css: "[data-sonner-toast] [data-button]:not([data-cancel])" })
    await ctx.until(async () => (await ctx.player())?.active === true, "the toast's Play to start the episode", 60000)
    const playing = await ctx.player()
    report.played = playing?.itemId
    expect(playing?.itemId === middle.id, `the toast's Play plays S1E${middle.number}`, playing?.itemId)
    await ctx.key("q")
    await ctx.until(async () => !(await ctx.player())?.active, "playback to stop", 30000)
    await ctx.until(async () => ghostCards(await episodeCards(ctx))[middle.number - 1] === "owned", `S1E${middle.number} to turn into an owned card`, 60000)
    expect(true, `S1E${middle.number}'s ghost card turned into the owned episode`)

    report.livingRequests = state.livingRequests
    report.pushed = proxy.stats.pushed
  } finally {
    ctx.writeEvidence("living-library.json", JSON.stringify(report, null, 2))
  }
}
