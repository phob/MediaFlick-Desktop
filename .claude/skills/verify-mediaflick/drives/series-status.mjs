const CAPABILITY = "living-series-statuses-v1"
const numeric = (value) => (/^\d+$/.test(value ?? "") ? Number(value) : null)

const badges = (ctx) => ctx.app.evaluate(`Object.fromEntries([...document.querySelectorAll("main article")].map((card) => [
  decodeURIComponent(card.querySelector('a[href*="/item/"]')?.getAttribute("href").split("/item/")[1] ?? ""),
  card.querySelector(".card-series-status")?.innerText.split("\\n")[0].toLowerCase() ?? null,
]))`)
const shortDate = (value) => new Date(value).toLocaleDateString("en", { month: "short", day: "numeric" }).toLowerCase()
const clipped = (ctx) => ctx.app.evaluate(`[...document.querySelectorAll("main article")]
  .filter((card) => card.querySelector(".card-series-status")?.getBoundingClientRect().right > card.getBoundingClientRect().right + 0.5).length`)

export default async function seriesStatus(ctx) {
  if (!ctx.account?.signedOut) throw new Error("series-status signs in through a proxy: use --account SERVER --signed-out")
  const { Items: all } = await ctx.jellyfin(`/Items?userId=${ctx.account.userId}&Recursive=true&IncludeItemTypes=Series&Fields=ProviderIds&SortBy=PremiereDate&SortOrder=Descending`)
  const tracked = all.filter((item) => item.Status && numeric(item.ProviderIds?.Tvdb))
  const living = new Map()
  for (let start = 0; start < tracked.length; start += 6) {
    await Promise.all(tracked.slice(start, start + 6).map(async (item) => {
      living.set(item, await ctx.jellyfin(`/MediaFlick/living/series?tvdbId=${item.ProviderIds.Tvdb}`))
    }))
  }
  const unique = (status) => tracked.filter((item) => item.Status === status && all.filter((other) => other.Name === item.Name).length === 1)
  let target = unique("Ended")[0]
  if (!target) throw new Error("the account needs a series Jellyfin calls Ended")
  for (const item of unique("Ended")) {
    if (living.get(item).seriesStatus !== "continuing") continue
    target = item
    ctx.step(`the server's own Sonarr disagrees with Jellyfin about ${item.Name}`)
    break
  }
  const airings = new Map()
  for (const item of tracked.filter((entry) => entry.Status === "Continuing")) {
    const next = living.get(item).seasons.flatMap((season) => season.episodes)
      .filter((episode) => Date.parse(episode.airDateUtc) > Date.now())
      .sort((a, b) => Date.parse(a.airDateUtc) - Date.parse(b.airDateUtc))[0]
    if (next) airings.set(item, { code: `S${next.seasonNumber}E${next.episodeNumber}`, airDateUtc: next.airDateUtc })
  }
  const expected = (item) => (airings.has(item) ? shortDate(airings.get(item).airDateUtc) : item.Status.toLowerCase())
  const tvdb = numeric(target.ProviderIds.Tvdb)
  ctx.step(`Jellyfin calls ${target.Name} Ended; the proxy's Sonarr calls it continuing`)

  let proxied = 0
  const upstream = (url) => ctx.jellyfin(`${url.pathname}${url.search}`)
  const proxy = await ctx.proxy({
    upstream: ctx.account.server,
    answer: (url, method) => {
      if (method !== "GET") return null
      if (url.pathname === "/MediaFlick/info") {
        return upstream(url).then((info) => ({ status: 200, body: { ...info, capabilities: [...new Set([...info.capabilities, "living-library-v1", CAPABILITY])] } }))
      }
      if (url.pathname === "/MediaFlick/living/series-statuses") {
        proxied += 1
        const items = tracked.map((item) => ({ tvdbId: numeric(item.ProviderIds.Tvdb), tmdbId: null, status: item === target ? "continuing" : item.Status.toLowerCase(), nextAiringUtc: airings.get(item)?.airDateUtc ?? null }))
        return { status: 200, body: { items } }
      }
      if (url.pathname === "/MediaFlick/living/series" && numeric(url.searchParams.get("tvdbId")) === tvdb) {
        return { status: 200, body: { tracked: true, tmdbId: null, tvdbId: tvdb, seriesStatus: "continuing", nextAiringUtc: null, seasons: [], refreshedAt: null } }
      }
      return null
    },
  })

  await ctx.fill({ role: "textbox", name: "Server" }, proxy.url)
  await ctx.quickConnect({ approve: true, timeout: 60000 })
  ctx.revokeAppSessionAfterRun()
  await ctx.until(async () => {
    const status = (await ctx.api("/api/status")).body
    return status?.bootstrap?.state === "ready" && status.syncProgress?.active === false
  }, "the first sync to finish", 300000)

  const views = await ctx.jellyfin(`/UserViews?userId=${ctx.account.userId}`)
  const library = views.Items.find((view) => view.CollectionType === "tvshows")
  await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.press({ role: "link", name: library.Name })
  await ctx.park()
  await ctx.until(async () => Object.values(await badges(ctx)).filter(Boolean).length >= 4, "series cards with a status badge", 30000)
  ctx.check(await clipped(ctx) === 0, "no status badge reaches past its card")
  const grid = await badges(ctx)
  const others = tracked.filter((item) => item !== target && grid[item.Id])
  ctx.check(others.length >= 4 && others.every((item) => grid[item.Id] === expected(item)), `${others.length} other cards show their next air date or status`)
  const requests = proxied
  ctx.check(requests <= 5, `the status list was fetched ${requests} times during the first sync, not once per synced page`)
  await ctx.app.evaluate(`Promise.all([...document.querySelectorAll("main article img")].map((image) => image.decode().catch(() => {})))`)
  await ctx.screenshot("01-library")

  await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.fill({ role: "textbox", name: "Search the library" }, target.Name)
  await ctx.until(async () => (await ctx.pathname()) === `/library?search=${encodeURIComponent(target.Name)}`, "the search route")
  await ctx.until(async () => (await badges(ctx))[target.Id] === "continuing", `${target.Name}'s card to say Continuing`, 30000)
  await ctx.park()
  await ctx.screenshot("02-card")

  await ctx.press({ role: "link", name: `Open details for ${target.Name}` }, { nth: 0 })
  const hero = () => ctx.app.evaluate(`document.querySelector("[data-testid=detail-hero-layout]")?.innerText ?? ""`)
  await ctx.until(async () => (await hero()).includes("Continuing"), `${target.Name}'s page to say Continuing`, 30000)
  ctx.check(!/\bEnded\b/.test(await hero()), `${target.Name}'s page does not say Ended`)
  await ctx.screenshot("03-detail")

  const [airingItem, airing] = [...airings].find(([item]) => unique("Continuing").includes(item)) ?? []
  if (airing) {
    await ctx.hover({ css: '[data-sidebar="sidebar"]' })
    await ctx.fill({ role: "textbox", name: "Search the library" }, airingItem.Name)
    await ctx.until(async () => (await ctx.pathname()) === `/library?search=${encodeURIComponent(airingItem.Name)}`, `the ${airingItem.Name} search route`)
    await ctx.until(async () => (await badges(ctx))[airingItem.Id] === expected(airingItem), `${airingItem.Name}'s card to show ${expected(airingItem)}`, 30000)
    await ctx.park()
    await ctx.screenshot("04-card-next-airing")
    await ctx.press({ role: "link", name: `Open details for ${airingItem.Name}` }, { nth: 0, timeout: 30000 })
    await ctx.until(async () => (await hero()).includes(`Next airing: ${airing.code} · `), `${airingItem.Name}'s page to show ${airing.code} as next airing`, 30000)
    await ctx.park()
    await ctx.screenshot("05-next-airing")
  } else {
    ctx.step("Sonarr knows no upcoming episode of a continuing series, so the next air date is not checked")
  }
  ctx.writeEvidence("series-status.json", { target: { id: target.Id, name: target.Name, jellyfin: target.Status }, grid, requests, airings: Object.fromEntries([...airings].map(([item, next]) => [item.Name, next])) })
}
