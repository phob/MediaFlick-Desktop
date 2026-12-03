import { readFileSync } from "node:fs"
import { inflateSync } from "node:zlib"

const DEMO = "https://demo.jellyfin.org/stable"
const MOVIE = "Night of the Living Dead"
const SERIES = "Pioneer One"
const MIN_CONTRAST = 4.5
const WHITE_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC", "base64")

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function decodePng(filePath) {
  const buffer = readFileSync(filePath)
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const chunks = []
  let offset = 8
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString("ascii", offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === "IHDR") {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
    } else if (type === "IDAT") {
      chunks.push(data)
    } else if (type === "IEND") {
      break
    }
    offset += 12 + length
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType}`)
  }
  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const raw = inflateSync(Buffer.concat(chunks))
  const pixels = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const srcRow = y * (stride + 1) + 1
    const dstRow = y * stride
    for (let x = 0; x < stride; x++) {
      const value = raw[srcRow + x]
      const a = x >= bpp ? pixels[dstRow + x - bpp] : 0
      const b = y > 0 ? pixels[dstRow - stride + x] : 0
      const c = x >= bpp && y > 0 ? pixels[dstRow - stride + x - bpp] : 0
      let decoded = value
      if (filter === 1) decoded = (value + a) & 255
      else if (filter === 2) decoded = (value + b) & 255
      else if (filter === 3) decoded = (value + ((a + b) >> 1)) & 255
      else if (filter === 4) decoded = (value + paeth(a, b, c)) & 255
      pixels[dstRow + x] = decoded
    }
  }
  return {
    width,
    height,
    rgbAt(x, y) {
      const cx = Math.max(0, Math.min(width - 1, Math.round(x)))
      const cy = Math.max(0, Math.min(height - 1, Math.round(y)))
      const index = cy * stride + cx * bpp
      return { r: pixels[index], g: pixels[index + 1], b: pixels[index + 2] }
    },
  }
}

function channelLuminance(channel) {
  const s = channel / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function relativeLuminance({ r, g, b }) {
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b)
}

function contrastRatio(first, second) {
  const l1 = relativeLuminance(first)
  const l2 = relativeLuminance(second)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function compositeOver(fg, bg) {
  const alpha = fg.a
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  }
}

async function openFromSearch(ctx, term, title) {
  await ctx.park()
  if ((await ctx.pathname()) !== "/") await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.fill({ role: "textbox", name: "Search the library" }, term)
  await ctx.until(async () => (await ctx.pathname()) === `/library?search=${encodeURIComponent(term)}`, `the ${title} search route`)
  await ctx.press({ role: "link", name: `Open details for ${title}` }, { timeout: 30000 })
  await ctx.until(async () => (await ctx.pathname()).startsWith("/item/"), `the ${title} page`)
  await ctx.find({ role: "heading", name: title }, { timeout: 30000 })
}

async function waitForDetailReady(ctx) {
  await ctx.until(`!document.querySelector('[data-slot="skeleton"]')`, "detail skeletons to clear", 30000)
  await ctx.until(
    `(() => { const img = document.querySelector(".media-backdrop-image"); return Boolean(img && img.complete && img.naturalWidth > 0) })()`,
    "the detail backdrop image to load",
    30000,
  )
}

function measureTargetsInPage(ctx, script) {
  return ctx.app.evaluate(`(() => {
    const parseColor = (cssColor, opacity) => {
      const canvas = document.createElement("canvas")
      canvas.width = 1
      canvas.height = 1
      const context = canvas.getContext("2d")
      context.fillStyle = cssColor
      context.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
      return { r, g, b, a: (a / 255) * opacity }
    }
    const effectiveOpacity = (element) => {
      let current = element
      let opacity = 1
      while (current && current.nodeType === 1) {
        opacity *= parseFloat(getComputedStyle(current).opacity || "1")
        current = current.parentElement
      }
      return opacity
    }
    const requireTarget = (label, element) => {
      if (!element) throw new Error("missing target: " + label)
      return element
    }
    const readText = (label, element, sampleX, sampleY) => {
      const target = requireTarget(label, element)
      const rect = target.getBoundingClientRect()
      const style = getComputedStyle(target)
      const opacity = effectiveOpacity(target)
      return {
        label,
        text: target.textContent.trim().slice(0, 80),
        cssColor: style.color,
        opacity,
        fg: parseColor(style.color, opacity),
        sampleX,
        sampleY,
        dpr: window.devicePixelRatio || 1,
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      }
    }
    const sectionByHeading = (heading) =>
      [...document.querySelectorAll("section")].find((section) => section.querySelector("h2")?.textContent === heading) ?? null
    ${script}
  })()`)
}

function evaluateSamples(pngPath, targets, expect, reportSamples) {
  const png = decodePng(pngPath)
  for (const target of targets) {
    const bg = png.rgbAt(target.sampleX * target.dpr, target.sampleY * target.dpr)
    const fg = compositeOver(target.fg, bg)
    const ratio = Number(contrastRatio(fg, bg).toFixed(2))
    const entry = {
      label: target.label,
      text: target.text,
      cssColor: target.cssColor,
      opacity: target.opacity,
      sample: { x: Math.round(target.sampleX), y: Math.round(target.sampleY) },
      bg,
      fg: { r: Math.round(fg.r), g: Math.round(fg.g), b: Math.round(fg.b) },
      contrast: ratio,
    }
    reportSamples.push(entry)
    expect(bg.r >= 20 && bg.g >= 20 && bg.b >= 20, `${target.label} renders over the white backdrop (bg rgb(${bg.r},${bg.g},${bg.b}))`)
    expect(ratio >= MIN_CONTRAST, `${target.label} contrast ${ratio}:1 >= ${MIN_CONTRAST}:1 (fg rgb(${entry.fg.r},${entry.fg.g},${entry.fg.b}) on bg rgb(${bg.r},${bg.g},${bg.b}))`)
  }
}

export default async function detailBackdropContrast(ctx) {
  const report = { server: DEMO, minContrast: MIN_CONTRAST, samples: [], checks: [], backdropRequests: 0 }
  const expect = (condition, message) => {
    report.checks.push({ ok: Boolean(condition), message })
    ctx.step(`${condition ? "ok" : "FAIL"}: ${message}`)
  }
  let seriesChildrenOverride = null
  const proxy = await ctx.proxy({
    upstream: DEMO,
    answer: (url, method) => {
      if (method === "GET" && /^\/Items\/[^/]+\/Images\/Backdrop/i.test(url.pathname)) {
        return { status: 200, contentType: "image/png", body: WHITE_PNG }
      }
      if (method === "GET" && /^\/Items\/00000000000000000000000000000002\/Images\//i.test(url.pathname)) {
        return { status: 200, contentType: "image/png", body: WHITE_PNG }
      }
      if (
        seriesChildrenOverride &&
        method === "GET" &&
        url.pathname.toLowerCase() === "/items" &&
        (url.searchParams.get("parentId") ?? url.searchParams.get("ParentId"))?.toLowerCase() === seriesChildrenOverride.parentId &&
        Number(url.searchParams.get("StartIndex") ?? "0") === 0
      ) {
        return new Promise((resolve) => setTimeout(() => resolve({ status: 200, body: seriesChildrenOverride.body }), 300))
      }
      return null
    },
  })

  try {
    await ctx.signIn({ server: proxy.url, username: "demo" })
    await ctx.until(async () => (await ctx.pathname()) === "/", "Home")

    const me = await ctx.jellyfin("/Users/Me")
    const seriesMatch = await ctx.jellyfin(`/Items?userId=${me.Id}&Recursive=true&IncludeItemTypes=Series&SearchTerm=${encodeURIComponent(SERIES)}`)
    const seriesItem = seriesMatch.Items.find((item) => item.Name === SERIES)
    if (!seriesItem) throw new Error(`could not find ${SERIES} on demo server`)
    const realChildren = await ctx.jellyfin(`/Items?userId=${me.Id}&parentId=${seriesItem.Id}&IncludeItemTypes=Movie,Series,Season,Episode&Fields=ProviderIds,Overview,Genres,DateCreated,OriginalTitle,SortName,PremiereDate,OfficialRating,CommunityRating,ChildCount,ParentId`)
    const seasonOne = realChildren.Items.find((item) => item.Type === "Season")
    if (!seasonOne) throw new Error(`could not find Season 1 for ${SERIES}`)
    const hasSecondSeason = realChildren.Items.filter((item) => item.Type === "Season").length >= 2
    if (!hasSecondSeason) {
      const syntheticSeason = {
        ...seasonOne,
        Id: "00000000000000000000000000000002",
        Name: "Season 2",
        SortName: "0002",
        IndexNumber: 2,
        ChildCount: 0,
        ParentId: seriesItem.Id,
        SeriesId: seriesItem.Id,
        ImageTags: {},
        SeriesPrimaryImageTag: null,
      }
      seriesChildrenOverride = {
        parentId: seriesItem.Id.toLowerCase(),
        body: {
          ...realChildren,
          Items: [...realChildren.Items, syntheticSeason],
          TotalRecordCount: realChildren.Items.length + 1,
        },
      }
    }

    await openFromSearch(ctx, "night of the living", MOVIE)
    await ctx.find({ role: "heading", name: "Cast" }, { timeout: 30000 })
    await ctx.find({ role: "heading", name: "Crew" }, { timeout: 30000 })
    await waitForDetailReady(ctx)
    await ctx.park()

    const movieHeroPng = await ctx.screenshot("01-movie-hero", { settle: 400 })
    const movieHeroTargets = await measureTargetsInPage(ctx, `
      const factsRow = requireTarget("movie-hero-facts-row", document.querySelector(".detail-page header .data-value"))
      const factSpan = requireTarget("movie-hero-facts", factsRow.querySelector("span"))
      const factLast = requireTarget("movie-hero-facts-end", factsRow.lastElementChild)
      const factLastRect = factLast.getBoundingClientRect()
      const overview = requireTarget("movie-hero-overview", [...document.querySelectorAll(".detail-page header p")].find((node) => node.textContent.trim().length > 40))
      const overviewRect = overview.getBoundingClientRect()
      return [
        readText("movie-hero-facts", factSpan, Math.min(factLastRect.right + 20, innerWidth - 40), (factLastRect.top + factLastRect.bottom) / 2),
        readText("movie-hero-overview", overview, Math.min(overviewRect.right + 24, innerWidth - 40), overviewRect.top + 12),
      ]
    `)
    evaluateSamples(movieHeroPng, movieHeroTargets, expect, report.samples)

    await ctx.app.evaluate(`[...document.querySelectorAll("h2")].find((node) => node.textContent === "Cast")?.scrollIntoView({ block: "start" })`)
    await ctx.park()
    const movieCastPng = await ctx.screenshot("02-movie-cast", { settle: 400 })
    const movieCastTargets = await measureTargetsInPage(ctx, `
      const castSection = requireTarget("movie-cast-section", sectionByHeading("Cast"))
      const castLink = requireTarget("movie-cast-link", castSection.querySelector('a[aria-label^="Find titles with "]'))
      const castRole = requireTarget("movie-cast-role", castLink.querySelector(".text-muted-foreground"))
      const castName = requireTarget("movie-cast-name", castRole.previousElementSibling)
      const castLinkRect = castLink.getBoundingClientRect()
      const castRoleRect = castRole.getBoundingClientRect()
      const castNameRect = castName.getBoundingClientRect()
      const crewSection = requireTarget("movie-crew-section", sectionByHeading("Crew"))
      const crewLink = requireTarget("movie-crew-link", crewSection.querySelector('a[aria-label^="Find titles with "]'))
      const crewRole = requireTarget("movie-crew-role", crewLink.querySelector(".text-muted-foreground"))
      const crewLinkRect = crewLink.getBoundingClientRect()
      const crewRoleRect = crewRole.getBoundingClientRect()
      return [
        readText("movie-cast-name", castName, castLinkRect.right + 12, (castNameRect.top + castNameRect.bottom) / 2),
        readText("movie-cast-role", castRole, castLinkRect.right + 12, (castRoleRect.top + castRoleRect.bottom) / 2),
        readText("movie-crew-role", crewRole, crewLinkRect.right + 12, (crewRoleRect.top + crewRoleRect.bottom) / 2),
      ]
    `)
    evaluateSamples(movieCastPng, movieCastTargets, expect, report.samples)

    await openFromSearch(ctx, SERIES, SERIES)
    await ctx.find({ role: "list", name: "Seasons" }, { timeout: 30000 })
    await ctx.find({ role: "heading", name: "Episodes" }, { timeout: 30000 })
    await ctx.find({ css: 'a[href^="/item/"]:has(> span.tabular-nums)' }, { nth: 0, timeout: 30000 })
    await ctx.until(`Boolean(document.querySelector('ul[aria-label="Seasons"] button[aria-pressed="false"]'))`, "an unselected season button", 30000)
    await waitForDetailReady(ctx)
    await ctx.park()

    const seriesHeroPng = await ctx.screenshot("03-series-hero", { settle: 400 })
    const seriesHeroTargets = await measureTargetsInPage(ctx, `
      const factsRow = requireTarget("series-hero-facts-row", document.querySelector(".detail-page header .data-value"))
      const factSpan = requireTarget("series-hero-facts", factsRow.querySelector("span"))
      const factLast = requireTarget("series-hero-facts-end", factsRow.lastElementChild)
      const factLastRect = factLast.getBoundingClientRect()
      const overview = requireTarget("series-hero-overview", [...document.querySelectorAll(".detail-page header p")].find((node) => node.textContent.trim().length > 40))
      const overviewRect = overview.getBoundingClientRect()
      return [
        readText("series-hero-facts", factSpan, Math.min(factLastRect.right + 20, innerWidth - 40), (factLastRect.top + factLastRect.bottom) / 2),
        readText("series-hero-overview", overview, Math.min(overviewRect.right + 24, innerWidth - 40), overviewRect.top + 12),
      ]
    `)
    evaluateSamples(seriesHeroPng, seriesHeroTargets, expect, report.samples)

    await ctx.app.evaluate(`[...document.querySelectorAll("h2")].find((node) => node.textContent === "Episodes")?.scrollIntoView({ block: "start" })`)
    await ctx.park()
    const seriesEpisodesPng = await ctx.screenshot("04-series-episodes", { settle: 400 })
    const seriesEpisodesTargets = await measureTargetsInPage(ctx, `
      const selectedSeasonButton = requireTarget("series-season-selected", document.querySelector('ul[aria-label="Seasons"] button[aria-pressed="true"]'))
      const selectedSeasonLabel = requireTarget("series-season-selected-label", selectedSeasonButton.querySelector(".data-value"))
      const unselectedSeasonButton = requireTarget("series-season-unselected", document.querySelector('ul[aria-label="Seasons"] button[aria-pressed="false"]'))
      const unselectedSeasonLabel = requireTarget("series-season-unselected-label", unselectedSeasonButton.querySelector(".data-value"))
      const unselectedSeasonButtonRect = unselectedSeasonButton.getBoundingClientRect()
      const selectedSeasonLabelRect = selectedSeasonLabel.getBoundingClientRect()
      const unselectedSeasonLabelRect = unselectedSeasonLabel.getBoundingClientRect()
      const episodeTitle = requireTarget("series-episode-title", document.querySelector('a[href^="/item/"]:has(> span.tabular-nums)'))
      const episodeItem = requireTarget("series-episode-item", episodeTitle.closest("li"))
      const episodeMeta = requireTarget("series-episode-meta-row", episodeItem.querySelector(".data-value"))
      const episodeRuntime = requireTarget("series-episode-meta", episodeMeta.lastElementChild)
      const episodeItemRect = episodeItem.getBoundingClientRect()
      const episodeTitleRect = episodeTitle.getBoundingClientRect()
      const episodeRuntimeRect = episodeRuntime.getBoundingClientRect()
      const seasonSampleX = Math.min(unselectedSeasonButtonRect.right + 20, innerWidth - 40)
      return [
        readText("series-season-selected-label", selectedSeasonLabel, seasonSampleX, (selectedSeasonLabelRect.top + selectedSeasonLabelRect.bottom) / 2),
        readText("series-season-unselected-label", unselectedSeasonLabel, seasonSampleX, (unselectedSeasonLabelRect.top + unselectedSeasonLabelRect.bottom) / 2),
        readText("series-episode-title", episodeTitle, episodeItemRect.right + 9, (episodeTitleRect.top + episodeTitleRect.bottom) / 2),
        readText("series-episode-meta", episodeRuntime, episodeRuntimeRect.right + 24, (episodeRuntimeRect.top + episodeRuntimeRect.bottom) / 2),
      ]
    `)
    evaluateSamples(seriesEpisodesPng, seriesEpisodesTargets, expect, report.samples)

    report.backdropRequests = proxy.stats.answered.filter((entry) => /\/Images\/Backdrop/i.test(entry.path)).length
    expect(report.backdropRequests >= 2, `proxy served ${report.backdropRequests} white backdrop images`)
  } finally {
    ctx.writeEvidence("detail-backdrop-contrast.json", report)
  }

  const failed = report.checks.filter((check) => !check.ok)
  if (failed.length) {
    throw new Error(`${failed.length} check(s) failed: ${failed.map((check) => check.message).join("; ")}`)
  }
}
