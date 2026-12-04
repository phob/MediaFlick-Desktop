const DEMO = "https://demo.jellyfin.org/stable"
const SERIES = "Pioneer One"

async function openSeriesFromSearch(ctx, title) {
  await ctx.park()
  if ((await ctx.pathname()) !== "/") await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.fill({ role: "textbox", name: "Search the library" }, title)
  await ctx.until(async () => (await ctx.pathname()) === `/library?search=${encodeURIComponent(title)}`, `the ${title} search route`)
  await ctx.press({ role: "link", name: `Open details for ${title}` }, { timeout: 30000 })
  await ctx.until(async () => (await ctx.pathname()).startsWith("/item/"), `the ${title} detail page`)
  await ctx.find({ role: "heading", name: title }, { timeout: 30000 })
}

async function openViewingSettings(ctx) {
  await ctx.park()
  if ((await ctx.pathname()) !== "/") await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.press({ role: "link", name: "Settings" })
  await ctx.press({ role: "link", name: "Viewing", within: { role: "navigation", name: "Settings navigation" } })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/viewing", "Viewing settings route")
  await ctx.find({ role: "combobox", name: "Next episode" }, { timeout: 20000 })
}

async function postNeighbors(ctx, itemId) {
  return ctx.app.evaluate(
    `fetch("/api/play/neighbors", { method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify({ itemId }))} }).then(async (response) => ({ status: response.status, body: await response.json().catch(() => null) }))`,
  )
}

function readAccountViewing(ctx, userId) {
  const accounts = ctx.readConfig("accounts.json")
  const list = Array.isArray(accounts?.accounts) ? accounts.accounts : []
  const entry = list.find((item) => item?.userId === userId) ?? list[0]
  return entry?.viewing ?? null
}

function episodeCode(episode) {
  return `S${episode.ParentIndexNumber}E${episode.IndexNumber}`
}

async function waitForSaveSettled(ctx) {
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Save button to settle disabled", 20000)
}

async function readSecondaryButtonInspection(ctx, buttonText) {
  return ctx.app.evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === ${JSON.stringify(buttonText)})
    if (!button) return null
    return {
      text: button.textContent?.trim() ?? "",
      title: button.getAttribute("title"),
      ariaLabel: button.getAttribute("aria-label"),
    }
  })()`)
}

function userDataEntry(itemId, { played, playCount, lastPlayedDate }) {
  return {
    ItemId: itemId,
    Played: played,
    PlayCount: playCount,
    PlaybackPositionTicks: 0,
    LastPlayedDate: lastPlayedDate,
    IsFavorite: false,
  }
}

export default async function episodeOrder(ctx) {
  const report = {
    server: DEMO,
    series: SERIES,
    episodes: [],
    checks: [],
    scenarios: {},
  }
  const expect = (condition, message) => {
    report.checks.push({ ok: Boolean(condition), message })
    ctx.step(`${condition ? "ok" : "FAIL"}: ${message}`)
  }

  let nextUpOverride = null
  let seasonChildrenOverride = null
  const proxy = await ctx.proxy({
    upstream: DEMO,
    answer: (url, method) => {
      if (nextUpOverride !== null && method === "GET" && url.pathname.toLowerCase() === "/shows/nextup") {
        return {
          status: 200,
          body: {
            Items: nextUpOverride,
            TotalRecordCount: nextUpOverride.length,
            StartIndex: 0,
          },
        }
      }
      if (
        seasonChildrenOverride !== null &&
        method === "GET" &&
        url.pathname.toLowerCase() === "/items" &&
        (url.searchParams.get("parentId") ?? url.searchParams.get("ParentId"))?.toLowerCase() === seasonChildrenOverride.parentId &&
        Number(url.searchParams.get("StartIndex") ?? "0") === 0
      ) {
        return {
          status: 200,
          body: seasonChildrenOverride.body,
        }
      }
      return null
    },
  })

  try {
    await ctx.signIn({ server: proxy.url, username: "demo" })
    await ctx.until(async () => (await ctx.pathname()) === "/", "Home")
    await ctx.until(async () => {
      const status = (await ctx.api("/api/status")).body
      return status?.bootstrap?.state === "ready" && status?.syncing === false
    }, "initial library sync to finish", 60000)
    await ctx.until(() => proxy.stats.upgrades >= 1, "live WebSocket upgrade", 30000)

    const me = await ctx.jellyfin("/Users/Me")
    const seriesSearch = await ctx.jellyfin(`/Items?userId=${me.Id}&Recursive=true&IncludeItemTypes=Series&SearchTerm=${encodeURIComponent(SERIES)}`)
    const series = seriesSearch.Items.find((item) => item.Name === SERIES)
    if (!series) throw new Error(`could not find ${SERIES} on demo server`)
    const seasonsResponse = await ctx.jellyfin(`/Items?userId=${me.Id}&parentId=${series.Id}&IncludeItemTypes=Season`)
    const seasonOne = seasonsResponse.Items.find((item) => item.IndexNumber === 1) ?? seasonsResponse.Items[0]
    if (!seasonOne) throw new Error(`could not find Season 1 for ${SERIES}`)
    const seasonChildrenRaw = await ctx.jellyfin(
      `/Items?userId=${me.Id}&parentId=${seasonOne.Id}&IncludeItemTypes=Movie,Series,Season,Episode&Fields=ProviderIds,Overview,Genres,DateCreated,OriginalTitle,SortName,PremiereDate,OfficialRating,CommunityRating,ChildCount,ParentId`,
    )
    const episodes = seasonChildrenRaw.Items
      .filter((item) => item.Type === "Episode" && item.ParentIndexNumber >= 1 && item.IndexNumber != null)
      .sort((a, b) => (a.ParentIndexNumber - b.ParentIndexNumber) || (a.IndexNumber - b.IndexNumber))
    if (episodes.length < 5) throw new Error(`expected at least 5 episodes for ${SERIES}, got ${episodes.length}`)
    const [ep1, ep2, ep3, ep4, ep5] = episodes
    const finale = episodes[episodes.length - 1]
    report.episodes = episodes.map((item) => ({ id: item.Id, code: episodeCode(item), name: item.Name }))

    const applyEpisodeStates = (states, nextUpItems) => {
      const byId = new Map(states.map((entry) => [entry.ItemId, entry]))
      seasonChildrenOverride = {
        parentId: seasonOne.Id.toLowerCase(),
        body: {
          ...seasonChildrenRaw,
          Items: seasonChildrenRaw.Items.map((item) => {
            const stamped = byId.get(item.Id)
            return stamped ? { ...item, UserData: stamped } : item
          }),
          TotalRecordCount: seasonChildrenRaw.Items.length,
        },
      }
      nextUpOverride = nextUpItems
      const pushed = proxy.push({ MessageType: "UserDataChanged", Data: { UserId: me.Id, UserDataList: states } })
      ctx.step(`pushed UserDataChanged (${states.length} items) to ${pushed} socket(s)`)
    }

    const baseStates = [
      userDataEntry(ep1.Id, { played: true, playCount: 7, lastPlayedDate: "2026-04-10T12:00:00Z" }),
      userDataEntry(ep2.Id, { played: true, playCount: 1, lastPlayedDate: "2026-02-01T12:00:00Z" }),
      userDataEntry(ep3.Id, { played: false, playCount: 0, lastPlayedDate: null }),
      ...episodes.slice(3).map((item) =>
        userDataEntry(item.Id, { played: true, playCount: 1, lastPlayedDate: "2026-01-01T12:00:00Z" }),
      ),
    ]
    const unwatchedEp3 = { ...ep3, UserData: userDataEntry(ep3.Id, { played: false, playCount: 0, lastPlayedDate: null }) }
    applyEpisodeStates(baseStates, [unwatchedEp3])

    await ctx.until(async () => {
      const first = (await ctx.api(`/api/item/${ep1.Id}`)).body
      const second = (await ctx.api(`/api/item/${ep2.Id}`)).body
      const third = (await ctx.api(`/api/item/${ep3.Id}`)).body
      const fourth = (await ctx.api(`/api/item/${ep4.Id}`)).body
      return first?.playCount === 7 && first?.played === true && second?.played === true && second?.positionTicks === 0 && third?.played === false && fourth?.played === true
    }, "stamped UserData to land in library.db", 20000)

    const initialNextUp = (await ctx.api(`/api/item/${series.Id}/nextup`)).body
    report.scenarios.initialNextUp = {
      itemId: initialNextUp?.item?.id ?? null,
      sequentialNextId: initialNextUp?.sequentialNext?.id ?? null,
    }
    expect(initialNextUp?.item?.id === ep3.Id, `/api/item/:id/nextup primary item is ${episodeCode(ep3)} (${ep3.Id})`)
    expect(initialNextUp?.sequentialNext?.id === ep2.Id, `/api/item/:id/nextup sequentialNext is ${episodeCode(ep2)} (${ep2.Id})`)

    const seqNeighbors = (await postNeighbors(ctx, ep1.Id)).body
    report.scenarios.defaultSequentialNeighbors = seqNeighbors?.next?.id ?? null
    expect(seqNeighbors?.next?.id === ep2.Id, `default Sequential /api/play/neighbors from ${episodeCode(ep1)} returns ${episodeCode(ep2)}`)

    await openSeriesFromSearch(ctx, SERIES)
    const primaryLabel = `Play ${episodeCode(ep3)}`
    const secondaryLabel = `Next in order: ${episodeCode(ep2)}`
    await ctx.find({ role: "button", name: primaryLabel }, { timeout: 20000 })
    const hasDualSecondary = await ctx.until(async () => ctx.exists({ role: "button", name: secondaryLabel }), `secondary button ${secondaryLabel}`, 10000).catch(() => false)
    expect(hasDualSecondary, `series detail shows dual buttons (${primaryLabel} + ${secondaryLabel})`)
    await ctx.park()
    await ctx.screenshot("01-series-detail-dual-buttons")

    await openViewingSettings(ctx)
    const playbackState = await ctx.state({ role: "combobox", name: "Playback episode order" }).catch(() => null)
    const nextUpState = await ctx.state({ role: "combobox", name: "Series Next Up order" }).catch(() => null)
    const viewingControls = await ctx.app.evaluate(`(() => {
      const playback = document.getElementById("settings-playback-episode-order")?.textContent?.trim() ?? null
      const seriesNextUp = document.getElementById("settings-series-next-up-order")?.textContent?.trim() ?? null
      return { playback, seriesNextUp }
    })()`)
    report.scenarios.viewingDefaults = viewingControls
    expect(Boolean(playbackState) && viewingControls.playback === "Next in order", "Viewing settings defaults Playback episode order to Next in order")
    expect(Boolean(nextUpState) && viewingControls.seriesNextUp === "Next unwatched (Jellyfin default)", "Viewing settings defaults Series Next Up order to Next unwatched (Jellyfin default)")
    await ctx.park()
    await ctx.screenshot("02-viewing-settings-default")

    const beforeDiscardMtime = ctx.configStat("accounts.json")?.mtimeMs ?? null
    await ctx.choose({ name: "Playback episode order" }, "Next unwatched")
    await ctx.press({ role: "button", name: "Discard" })
    await waitForSaveSettled(ctx)
    const afterDiscardMtime = ctx.configStat("accounts.json")?.mtimeMs ?? null
    const afterDiscardText = await ctx.app.evaluate(`document.getElementById("settings-playback-episode-order")?.textContent?.trim() ?? null`)
    expect(afterDiscardText === "Next in order" && afterDiscardMtime === beforeDiscardMtime, "Discard restores Playback episode order without touching accounts.json")

    await ctx.choose({ name: "Playback episode order" }, "Next unwatched")
    await ctx.choose({ name: "Series Next Up order" }, "Next in order")
    await ctx.press({ role: "button", name: "Save" })
    await waitForSaveSettled(ctx)
    const savedViewing = readAccountViewing(ctx, me.Id)
    report.scenarios.savedViewing = {
      playbackEpisodeOrder: savedViewing?.playbackEpisodeOrder ?? null,
      seriesNextUpOrder: savedViewing?.seriesNextUpOrder ?? null,
    }
    expect(savedViewing?.playbackEpisodeOrder === "unwatched", "accounts.json persists playbackEpisodeOrder: unwatched")
    expect(savedViewing?.seriesNextUpOrder === "sequential", "accounts.json persists seriesNextUpOrder: sequential")
    await ctx.park()
    await ctx.screenshot("03-viewing-settings-saved")

    await openSeriesFromSearch(ctx, SERIES)
    const seqPrimaryLabel = `Play ${episodeCode(ep2)}`
    const switchedPrimary = await ctx.until(async () => ctx.exists({ role: "button", name: seqPrimaryLabel }), `primary button ${seqPrimaryLabel} after cache invalidation`, 15000).catch(() => false)
    expect(switchedPrimary, `revisiting series detail invalidates cache and switches primary button to ${seqPrimaryLabel}`)
    const duplicateInSeq = await ctx.app.evaluate(`[...document.querySelectorAll("button")].some((node) => /Next in order/.test(node.textContent ?? ""))`)
    expect(!duplicateInSeq, "no duplicate secondary button is rendered in sequential mode")
    const seqModeNextUp = (await ctx.api(`/api/item/${series.Id}/nextup`)).body
    expect(seqModeNextUp?.item?.id === ep2.Id && seqModeNextUp?.sequentialNext === null, "sequential mode /api/item/:id/nextup returns item S1E2 with sequentialNext null")
    await ctx.park()
    await ctx.screenshot("04-series-detail-sequential-mode")

    const unwatchedSkip = (await postNeighbors(ctx, ep1.Id)).body
    const unwatchedFallback = (await postNeighbors(ctx, ep4.Id)).body
    const unwatchedFinale = (await postNeighbors(ctx, finale.Id)).body
    report.scenarios.unwatchedNeighbors = {
      fromE1: unwatchedSkip?.next?.id ?? null,
      fromE4: unwatchedFallback?.next?.id ?? null,
      fromFinale: unwatchedFinale?.next?.id ?? null,
    }
    expect(unwatchedSkip?.next?.id === ep3.Id, `Unwatched mode skips watched ${episodeCode(ep2)} from ${episodeCode(ep1)} to ${episodeCode(ep3)}`)
    expect(unwatchedFallback?.next?.id === ep5.Id, `Unwatched mode falls back from ${episodeCode(ep4)} to ${episodeCode(ep5)} when all ahead are watched`)
    expect(unwatchedFinale?.next === null, `Unwatched mode returns null at series finale ${episodeCode(finale)}`)

    await openViewingSettings(ctx)
    await ctx.press({ role: "button", name: "Restore defaults" })
    await ctx.press({ role: "button", name: "Save" })
    await waitForSaveSettled(ctx)
    const resetViewing = readAccountViewing(ctx, me.Id)
    const omittedDefaults = resetViewing !== null
      && !Object.hasOwn(resetViewing, "playbackEpisodeOrder")
      && !Object.hasOwn(resetViewing, "seriesNextUpOrder")
    report.scenarios.resetViewingKeys = resetViewing ? Object.keys(resetViewing).sort() : []
    expect(omittedDefaults, "Restore defaults + Save omits playbackEpisodeOrder and seriesNextUpOrder from accounts.json")

    const fullyWatchedStates = [
      userDataEntry(ep1.Id, { played: true, playCount: 7, lastPlayedDate: "2026-04-10T12:00:00Z" }),
      userDataEntry(ep2.Id, { played: true, playCount: 1, lastPlayedDate: "2026-02-01T12:00:00Z" }),
      userDataEntry(ep3.Id, { played: true, playCount: 1, lastPlayedDate: "2026-01-01T12:00:00Z" }),
      ...episodes.slice(3).map((item) =>
        userDataEntry(item.Id, { played: true, playCount: 1, lastPlayedDate: "2026-01-01T12:00:00Z" }),
      ),
    ]
    applyEpisodeStates(fullyWatchedStates, [])
    await ctx.until(async () => (await ctx.api(`/api/item/${ep3.Id}`)).body?.played === true, "ep3 marked played for fully-watched fallback", 20000)

    await openSeriesFromSearch(ctx, SERIES)
    const fallbackPrimary = await ctx.until(async () => ctx.exists({ role: "button", name: seqPrimaryLabel }), `fully-watched fallback primary ${seqPrimaryLabel}`, 15000).catch(() => false)
    const duplicateInFallback = await ctx.app.evaluate(`[...document.querySelectorAll("button")].some((node) => /Next in order/.test(node.textContent ?? ""))`)
    expect(fallbackPrimary && !duplicateInFallback, `fully-watched show with empty /Shows/NextUp resolves ${seqPrimaryLabel} without a duplicate button`)
    await ctx.park()
    await ctx.screenshot("05-series-detail-fully-watched-fallback")

    const spoilerStates = [
      userDataEntry(ep1.Id, { played: true, playCount: 8, lastPlayedDate: "2026-04-10T12:00:00Z" }),
      userDataEntry(ep2.Id, { played: false, playCount: 0, lastPlayedDate: null }),
      userDataEntry(ep3.Id, { played: false, playCount: 0, lastPlayedDate: null }),
      ...episodes.slice(3).map((item) =>
        userDataEntry(item.Id, { played: true, playCount: 1, lastPlayedDate: "2026-01-01T12:00:00Z" }),
      ),
    ]
    applyEpisodeStates(spoilerStates, [unwatchedEp3])
    await ctx.until(async () => {
      const first = (await ctx.api(`/api/item/${ep1.Id}`)).body
      const second = (await ctx.api(`/api/item/${ep2.Id}`)).body
      return first?.playCount === 8 && second?.played === false
    }, "unwatched ep2 UserData for spoiler protection check", 20000)

    await openViewingSettings(ctx)
    await ctx.press({ role: "switch", name: "Spoiler protection" })
    await ctx.press({ role: "button", name: "Save" })
    await waitForSaveSettled(ctx)

    await openSeriesFromSearch(ctx, SERIES)
    await ctx.find({ role: "button", name: primaryLabel }, { timeout: 20000 })
    await ctx.find({ role: "button", name: secondaryLabel }, { timeout: 20000 })
    const spoilerInspection = await readSecondaryButtonInspection(ctx, secondaryLabel)
    report.scenarios.spoilerProtectedSecondary = {
      ...spoilerInspection,
      hiddenEpisodeName: ep2.Name,
    }
    const leaked = Boolean(
      spoilerInspection &&
      (spoilerInspection.text.includes(ep2.Name)
        || (spoilerInspection.title ?? "").includes(ep2.Name)
        || (spoilerInspection.ariaLabel ?? "").includes(ep2.Name)),
    )
    expect(Boolean(spoilerInspection) && !leaked, `spoiler protection hides unwatched sequential episode title (${ep2.Name}) from button text, aria-label, and tooltip`)
    await ctx.park()
    await ctx.screenshot("06-series-detail-spoiler-protected")
  } finally {
    ctx.writeEvidence("episode-order.json", report)
  }

  const failed = report.checks.filter((check) => !check.ok)
  if (failed.length) {
    throw new Error(`${failed.length} check(s) failed: ${failed.map((check) => check.message).join("; ")}`)
  }
}
