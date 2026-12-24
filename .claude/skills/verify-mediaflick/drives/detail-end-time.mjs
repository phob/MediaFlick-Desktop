const DEMO = "https://demo.jellyfin.org/stable"
const SERIES = "Pioneer One"
const TICKS_PER_MS = 10_000
const RESUME_TICKS = 40 * 60_000 * TICKS_PER_MS

function clock(ms) {
  const date = new Date(ms)
  return [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":")
}

const readEndTimes = (ctx) => ctx.app.evaluate(`[...document.querySelectorAll("[data-testid=detail-hero-layout] time")].map((node) => {
  const label = node.querySelector(".sr-only")
  const hiddenLabel = label?.getBoundingClientRect().width <= 1 ? label.textContent : ""
  return {
    text: (node.querySelector("[aria-hidden]:not(svg)") ?? node).textContent.trim(),
    icon: Boolean(node.querySelector("svg")),
    tooltip: (node.querySelector("[title]") ?? node).title,
    row: node.parentElement.closest("p, div").innerText.replace(hiddenLabel, "").replace(/\\s+/g, " ").trim(),
  }
})`)

async function readAloud(ctx) {
  const { root } = await ctx.app.send("DOM.getDocument", { depth: 0 })
  const { nodeId } = await ctx.app.send("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-testid=detail-hero-layout] time" })
  const { nodes } = await ctx.app.send("Accessibility.queryAXTree", { nodeId, role: "StaticText" })
  return nodes.filter((node) => !node.ignored).map((node) => node.name.value)
}

async function open(ctx, title) {
  await ctx.park()
  if ((await ctx.pathname()) !== "/") await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.fill({ role: "textbox", name: "Search the library" }, title)
  await ctx.until(async () => (await ctx.pathname()) === `/library?search=${encodeURIComponent(title)}`, `the ${title} search route`)
  await ctx.press({ role: "link", name: `Open details for ${title}` }, { timeout: 30000 })
  await ctx.until(async () => (await ctx.pathname()).startsWith("/item/"), `the ${title} page`)
  await ctx.find({ role: "heading", name: title }, { timeout: 30000 })
  await ctx.park()
}

export default async function detailEndTime(ctx) {
  const report = []
  let nextUp = null
  const positions = new Map()
  const pinned = (item) => positions.has(item?.Id) ? { ...item, UserData: positions.get(item.Id) } : item
  const proxy = await ctx.proxy({
    upstream: DEMO,
    answer: (url, method) => {
      const path = url.pathname.toLowerCase()
      if (method !== "GET" || !positions.size || url.searchParams.has("verifyRaw")) return null
      if (nextUp && path === "/shows/nextup") return { status: 200, body: { Items: [nextUp], TotalRecordCount: 1, StartIndex: 0 } }
      if (path !== "/items" && !/^\/items\/[0-9a-f-]{32,36}$/.test(path) && !/^\/shows\/[^/]+\/episodes$/.test(path)) return null
      const raw = new URLSearchParams(url.searchParams)
      raw.set("verifyRaw", "1")
      return ctx.jellyfin(`${url.pathname}?${raw}`).then((body) => ({
        status: 200,
        body: Array.isArray(body.Items) ? { ...body, Items: body.Items.map(pinned) } : pinned(body),
      }))
    },
  })

  await ctx.signIn({ server: proxy.url, username: "demo" })
  await ctx.until(async () => {
    const status = (await ctx.api("/api/status")).body
    return status?.bootstrap?.state === "ready" && status?.syncing === false
  }, "the library sync to finish", 60000)
  await ctx.until(() => proxy.stats.upgrades >= 1, "the live WebSocket", 30000)

  const me = await ctx.jellyfin("/Users/Me")
  const search = async (type, name) => {
    const found = await ctx.jellyfin(`/Items?userId=${me.Id}&Recursive=true&IncludeItemTypes=${type}&SearchTerm=${encodeURIComponent(name)}`)
    return found.Items.find((item) => item.Name === name)
  }
  const userData = (item, positionTicks) => ({
    ItemId: item.Id, Played: false, PlayCount: 0, PlaybackPositionTicks: positionTicks, LastPlayedDate: null, IsFavorite: false,
  })
  const setPosition = async (item, positionTicks) => {
    const data = userData(item, positionTicks)
    positions.set(item.Id, data)
    if (item.Type === "Episode") nextUp = { ...item, UserData: data }
    proxy.push({ MessageType: "UserDataChanged", Data: { UserId: me.Id, UserDataList: [data] } })
    await ctx.until(async () => (await ctx.api(`/api/item/${item.Id}`)).body?.positionTicks === positionTicks, `${item.Name} at ${positionTicks} ticks`, 20000)
  }
  const expectEndTime = async (name, remainingTicks, besideText) => {
    const shown = await ctx.until(async () => {
      const times = await readEndTimes(ctx)
      const expected = clock(Date.now() + remainingTicks / TICKS_PER_MS)
      return times.length === 1 && times[0].text === expected && times[0].row.includes(besideText) ? { ...times[0], expected } : null
    }, `${name}: one end time beside "${besideText}"`, 15000)
    const label = `Ends at ${shown.text}`
    const spoken = await readAloud(ctx)
    report.push({ name, ...shown, spoken })
    ctx.check(shown.icon && !/ends at/i.test(shown.row), `${name}: a clock icon and ${shown.text}, without "Ends at"`)
    ctx.check(shown.tooltip === label, `${name}: the tooltip reads "${label}" (got ${JSON.stringify(shown.tooltip)})`)
    ctx.check(spoken.length === 1 && spoken[0] === label, `${name}: a screen reader gets only "${label}" (got ${JSON.stringify(spoken)})`)
    await ctx.screenshot(name)
    return shown.text
  }

  const movies = await ctx.jellyfin(`/Items?userId=${me.Id}&Recursive=true&IncludeItemTypes=Movie&SortBy=SortName`)
  const movie = movies.Items
    .filter((item) => /^[A-Za-z0-9 ]+$/.test(item.Name) && item.RunTimeTicks > 60 * 60_000 * TICKS_PER_MS && !item.UserData.PlaybackPositionTicks)
    .sort((a, b) => a.UserData.PlayCount - b.UserData.PlayCount)[0]
  ctx.step(`movie nobody is watching: ${movie.Name} (${movie.UserData.PlayCount} plays)`)
  const minutes = Math.round(movie.RunTimeTicks / TICKS_PER_MS / 60_000)
  const runtime = `${Math.floor(minutes / 60)}h ${minutes % 60}m`
  await setPosition(movie, 0)
  await open(ctx, movie.Name)
  const first = await expectEndTime("01-movie-play", movie.RunTimeTicks, runtime)

  const page = await ctx.pathname()
  await ctx.until(async () => (await readEndTimes(ctx))[0]?.text !== first, "the end time to move on by itself on the open page", 65000)
  ctx.check((await ctx.pathname()) === page, "the page was not left")
  await expectEndTime("02-movie-play-refreshed", movie.RunTimeTicks, runtime)

  await setPosition(movie, RESUME_TICKS)
  await expectEndTime("03-movie-resume", movie.RunTimeTicks - RESUME_TICKS, "left")

  const series = await search("Series", SERIES)
  const episodes = await ctx.jellyfin(`/Shows/${series.Id}/Episodes?userId=${me.Id}`)
  const episode = episodes.Items.find((item) => item.ParentIndexNumber === 1 && item.IndexNumber === 2)
  await setPosition(episode, 0)
  await open(ctx, SERIES)
  await expectEndTime("04-series-play", episode.RunTimeTicks, "Next up: S1E2")

  const episodeResume = 10 * 60_000 * TICKS_PER_MS
  await setPosition(episode, episodeResume)
  await expectEndTime("05-series-resume", episode.RunTimeTicks - episodeResume, "left")

  ctx.writeEvidence("detail-end-time.json", report)
}
