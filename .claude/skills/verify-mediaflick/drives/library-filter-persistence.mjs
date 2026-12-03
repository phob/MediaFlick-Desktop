import { writeFileSync } from "node:fs"

const DEMO = "https://demo.jellyfin.org/stable"
const SIBLING_USER_ID = "00000000000000000000000000000002"

function searchOf(pathname) {
  return new URLSearchParams(pathname.split("?")[1] ?? "")
}

async function openSidebarLibrary(ctx, library) {
  await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.press({ role: "link", name: library.name })
  await ctx.until(async () => (await ctx.pathname()).startsWith(`/library/${library.id}`), `${library.name} library route`)
  await ctx.park()
  await ctx.find({ role: "heading", name: library.name })
}

async function pickSubmenuRadio(ctx, menuPrefix, optionName, snapshotName) {
  await ctx.press({ css: 'button[aria-label^="Filters"]' })
  await ctx.find({ role: "menu" })
  const menu = await ctx.snapshot(snapshotName)
  const items = [...menu.matchAll(/menuitem '([^']*)'/g)].map((match) => match[1])
  const trigger = items.find((name) => name.startsWith(menuPrefix))
  if (!trigger) throw new Error(`Filters menu missing ${menuPrefix}: ${items.join(", ")}`)
  await ctx.press({ role: "menuitem", name: trigger })
  const sub = await ctx.snapshot(`${snapshotName}-sub`)
  const chosen = optionName ?? [...sub.matchAll(/menuitemradio '([^']*)'/g)]
    .map((match) => match[1])
    .find((name) => !name.startsWith("Any ") && !name.startsWith("Loading"))
  if (!chosen) throw new Error(`No selectable option under ${menuPrefix}`)
  await ctx.press({ role: "menuitemradio", name: chosen })
  await ctx.until(async () => (await ctx.count({ role: "menu" })) === 0, "the filter menu to close", 3000)
  return { items, chosen }
}

export default async function libraryFilterPersistence(ctx) {
  const report = { checks: [] }
  const expect = (condition, message, detail) => {
    report.checks.push({ ok: Boolean(condition), message, ...(detail === undefined ? {} : { detail }) })
    ctx.step(`${condition ? "ok" : "FAIL"}: ${message}`)
  }

  await ctx.signIn({ server: DEMO, username: "demo" })
  const listed = await ctx.until(async () => {
    const status = (await ctx.api("/api/status")).body
    if (status?.bootstrap?.state !== "ready" || status.syncProgress?.active) return null
    const body = (await ctx.api("/api/libraries")).body
    return body?.known && !body.libraries.some((library) => library.membershipPending) ? body : null
  }, "the first sync to finish with every library known", 300000)

  const movies = listed.libraries.find((library) => library.kind === "movies")
  const shows = listed.libraries.find((library) => library.kind === "shows")
  if (!movies || !shows) throw new Error("demo account requires movies and shows libraries")
  report.libraries = { movies: { id: movies.id, name: movies.name }, shows: { id: shows.id, name: shows.name } }

  const initialViewing = (await ctx.api("/api/settings/viewing")).body
  report.initialViewing = { rememberFilters: initialViewing?.rememberFilters }
  expect(initialViewing?.rememberFilters === true, "fresh profile defaults rememberFilters to true without visiting Settings", initialViewing?.rememberFilters)

  await openSidebarLibrary(ctx, movies)
  const freshPath = await ctx.pathname()
  expect(freshPath === `/library/${movies.id}`, "fresh Movies library opens at a bare route before any filter is saved", freshPath)
  const firstPick = await pickSubmenuRadio(ctx, "Genre", null, "00-movies-first-filter-menu")
  await ctx.until(async () => searchOf(await ctx.pathname()).get("genre") === firstPick.chosen, `first filter genre=${firstPick.chosen} on fresh Movies`)
  await ctx.until(() => ctx.readConfig("accounts.json")?.accounts?.[0]?.browsing?.[`library:${movies.id}`]?.includes("genre="), "first filter saved to accounts.json", 10000)
  await ctx.key("ArrowLeft", { code: "ArrowLeft", keyCode: 37, modifiers: 1 })
  await ctx.until(async () => (await ctx.pathname()) === `/library/${movies.id}`, "browser Back to undo the first filter on a fresh bare library", 10000)
  const afterFirstBack = await ctx.pathname()
  report.firstFilterBack = { added: firstPick.chosen, path: afterFirstBack }
  expect(
    afterFirstBack === `/library/${movies.id}` && !(await ctx.exists({ role: "group", name: "Active filters" })),
    "browser Back cleanly undoes the first filter on a fresh bare library without re-applying it",
    afterFirstBack,
  )

  await ctx.choose({ name: "Sort by" }, "Sort: Release date")
  await ctx.until(async () => searchOf(await ctx.pathname()).get("sort") === "year", "sort=year on Movies")
  const moviesMenu = await pickSubmenuRadio(ctx, "Watch status", "Unwatched", "01-movies-filters-menu")
  await ctx.until(async () => searchOf(await ctx.pathname()).get("watched") === "unwatched", "watched=unwatched on Movies")
  await ctx.find({ role: "button", name: "Remove Unwatched filter" })
  const footerItem = moviesMenu.items.find((name) => name === "Filters remembered — Settings")
  report.menuFooter = footerItem ?? null
  expect(Boolean(footerItem), "desktop Filters menu shows the spaced remembered-filters status footer", moviesMenu.items)
  await ctx.park()
  await ctx.screenshot("01-movies-filtered")

  await openSidebarLibrary(ctx, shows)
  const emptyCandidate = (await ctx.api(`/api/libraries/${shows.id}/items?seriesStatus=Continuing&limit=1`)).body?.total === 0
    ? { menu: "Series status", option: "Continuing", param: "seriesStatus", value: "Continuing" }
    : { menu: "Release decade", option: "1900s", param: "decade", value: "1900" }
  const emptyApiTotal = (await ctx.api(`/api/libraries/${shows.id}/items?${emptyCandidate.param}=${encodeURIComponent(emptyCandidate.value)}&limit=1`)).body?.total
  report.emptyFilter = { ...emptyCandidate, apiTotal: emptyApiTotal }
  expect(emptyApiTotal === 0, `empty-state check selected a zero-result filter (${emptyCandidate.param}=${emptyCandidate.value}) on Shows`, emptyApiTotal)
  await pickSubmenuRadio(ctx, emptyCandidate.menu, emptyCandidate.option, "02-shows-empty-menu")
  await ctx.until(async () => searchOf(await ctx.pathname()).get(emptyCandidate.param) === emptyCandidate.value, `${emptyCandidate.param}=${emptyCandidate.value} on Shows`)
  await ctx.find({ role: "button", name: "Clear filters" }, { timeout: 15000 })
  await ctx.park()
  await ctx.screenshot("02-empty-clear-filters")
  await ctx.press({ role: "button", name: "Clear filters" })
  await ctx.until(async () => !searchOf(await ctx.pathname()).has(emptyCandidate.param), `Clear filters to clear ${emptyCandidate.param}`)
  expect(!(await ctx.exists({ role: "button", name: "Clear filters" })), "inline Clear filters button clears active filters and disappears")

  await ctx.choose({ name: "Sort by" }, "Sort: Rating")
  await ctx.until(async () => searchOf(await ctx.pathname()).get("sort") === "rating", "sort=rating on Shows")
  await pickSubmenuRadio(ctx, "Series status", "Ended", "03-shows-filters-menu")
  await ctx.until(async () => searchOf(await ctx.pathname()).get("seriesStatus") === "Ended", "seriesStatus=Ended on Shows")
  await ctx.find({ role: "button", name: "Remove Ended filter" })
  await ctx.park()
  await ctx.screenshot("03-shows-filtered")

  await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.press({ role: "link", name: "Home" })
  await ctx.until(async () => (await ctx.pathname()) === "/", "Home")

  await openSidebarLibrary(ctx, movies)
  const moviesAfterTab = await ctx.pathname()
  const moviesAfterParams = searchOf(moviesAfterTab)
  report.afterTabSwitch = { movies: moviesAfterTab }
  expect(
    moviesAfterParams.get("sort") === "year" && moviesAfterParams.get("watched") === "unwatched",
    "switching back to Movies via sidebar immediately retains sort=year and watched=unwatched in the URL",
    moviesAfterTab,
  )
  await ctx.find({ role: "button", name: "Remove Unwatched filter" })
  const moviesSortText = await ctx.app.evaluate(`document.querySelector('[aria-label="Sort by"]')?.innerText ?? ""`)
  expect(moviesSortText.includes("Release date"), "Movies Sort by still displays Release date", moviesSortText)
  await ctx.screenshot("04-movies-remembered")

  await openSidebarLibrary(ctx, shows)
  const showsAfterTab = await ctx.pathname()
  const showsAfterParams = searchOf(showsAfterTab)
  report.afterTabSwitch.shows = showsAfterTab
  expect(
    showsAfterParams.get("sort") === "rating" && showsAfterParams.get("seriesStatus") === "Ended",
    "switching back to Shows via sidebar independently retains sort=rating and seriesStatus=Ended",
    showsAfterTab,
  )
  await ctx.find({ role: "button", name: "Remove Ended filter" })

  const storedBeforeBack = await ctx.until(() => {
    const doc = ctx.readConfig("accounts.json")
    const entry = doc?.accounts?.[0]
    const m = entry?.browsing?.[`library:${movies.id}`]
    const s = entry?.browsing?.[`library:${shows.id}`]
    return m?.includes("watched=unwatched") && m?.includes("sort=year") && s?.includes("seriesStatus=Ended") && s?.includes("sort=rating")
      ? entry
      : null
  }, "accounts.json to persist independent Movies and Shows filters", 10000)
  report.persistedBrowsing = storedBeforeBack.browsing
  expect(Boolean(storedBeforeBack), "accounts.json persists independent browsing routes for Movies and Shows")

  await openSidebarLibrary(ctx, movies)
  await ctx.until(async () => searchOf(await ctx.pathname()).get("watched") === "unwatched", "remembered watched=unwatched on reopened Movies")
  const genrePick = await pickSubmenuRadio(ctx, "Genre", null, "05-movies-second-filter")
  await ctx.until(async () => searchOf(await ctx.pathname()).get("genre") === genrePick.chosen, `genre=${genrePick.chosen} added on Movies`)
  await ctx.find({ role: "button", name: `Remove Genre: ${genrePick.chosen} filter` })
  await ctx.find({ role: "button", name: "Remove Unwatched filter" })

  await ctx.key("ArrowLeft", { code: "ArrowLeft", keyCode: 37, modifiers: 1 })
  await ctx.until(async () => !searchOf(await ctx.pathname()).has("genre"), "browser Back to undo the added Genre filter", 10000)
  const afterBackPath = await ctx.pathname()
  report.afterBack = { genreAdded: genrePick.chosen, path: afterBackPath }
  expect(
    !searchOf(afterBackPath).has("genre")
      && searchOf(afterBackPath).get("watched") === "unwatched"
      && searchOf(afterBackPath).get("sort") === "year",
    "browser Back undoes the added Genre filter while keeping remembered Unwatched and Release date",
    afterBackPath,
  )
  await ctx.find({ role: "button", name: "Remove Unwatched filter" })
  await ctx.park()
  await ctx.screenshot("05-after-back-undo")

  await ctx.until(() => {
    const route = ctx.readConfig("accounts.json")?.accounts?.[0]?.browsing?.[`library:${movies.id}`] ?? ""
    return !route.includes("genre=") && route.includes("watched=unwatched") && route.includes("sort=year")
  }, "accounts.json to reflect the Back-undone Movies route", 10000)

  const moviesItems = (await ctx.api(`/api/libraries/${movies.id}/items?limit=20`)).body?.items ?? []
  const withGenre = await (async () => {
    for (const candidate of moviesItems) {
      const detail = (await ctx.api(`/api/item/${candidate.id}`)).body
      if (detail?.genres?.length) return { id: candidate.id, name: candidate.name, genre: detail.genres[0] }
    }
    return null
  })()
  if (!withGenre) throw new Error("no movie with a genre found for facet deep link test")

  await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.fill({ role: "textbox", name: "Search the library" }, withGenre.name)
  await ctx.until(async () => (await ctx.pathname()) === `/library?search=${encodeURIComponent(withGenre.name)}`, "movie search route")
  await ctx.press({ role: "link", name: `Open details for ${withGenre.name}` })
  await ctx.until(async () => (await ctx.pathname()).startsWith(`/item/${withGenre.id}`), `${withGenre.name} detail page`)
  await ctx.park()
  await ctx.press({ role: "link", name: withGenre.genre })
  await ctx.until(async () => searchOf(await ctx.pathname()).get("genre") === withGenre.genre, `facet deep link genre=${withGenre.genre}`)
  await ctx.find({ role: "button", name: `Remove Genre: ${withGenre.genre} filter` })

  await ctx.press({ css: 'button[aria-label^="Filters"]' })
  await ctx.find({ role: "menu" })
  const ephemeralMenu = await ctx.snapshot("06a-ephemeral-filters-menu")
  const ephemeralItems = [...ephemeralMenu.matchAll(/menuitem '([^']*)'/g)].map((match) => match[1])
  expect(
    ephemeralItems.includes("Temporary view — Settings"),
    "ephemeral facet deep link shows Temporary view status in the Filters menu",
    ephemeralItems,
  )
  await ctx.key("Escape")
  await ctx.until(async () => (await ctx.count({ role: "menu" })) === 0, "ephemeral menu to close", 3000)

  await ctx.press({ role: "button", name: `Remove Genre: ${withGenre.genre} filter` })
  await ctx.until(async () => !searchOf(await ctx.pathname()).has("genre"), "ephemeral facet chip cleared")
  await pickSubmenuRadio(ctx, "Watch status", "Watched", "06b-ephemeral-second-edit")
  await ctx.until(async () => searchOf(await ctx.pathname()).get("watched") === "watched", "second edit during ephemeral visit")

  await openSidebarLibrary(ctx, movies)
  const afterFacetPath = await ctx.pathname()
  report.afterFacetLink = { movie: withGenre.name, genre: withGenre.genre, moviesPath: afterFacetPath }
  expect(
    searchOf(afterFacetPath).get("watched") === "unwatched" && searchOf(afterFacetPath).get("sort") === "year",
    "viewing, clearing, and editing on a detail Genre facet link never clobbers remembered Movies filters",
    afterFacetPath,
  )
  await ctx.screenshot("06-after-facet-link")

  await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.press({ role: "link", name: "Home" })
  await ctx.until(async () => (await ctx.pathname()) === "/", "Home before relaunch")
  await ctx.until(() => ctx.readConfig("accounts.json")?.accounts?.[0]?.browsing?.last === "/", "last route saved as / before relaunch", 10000)

  const siblingRoute = `/library/${movies.id}?genre=Horror&filters=true`
  let primaryUserId = null
  await ctx.relaunch({
    beforeLaunch: () => {
      const beforeRelaunchDoc = ctx.readConfig("accounts.json")
      const primaryAccount = beforeRelaunchDoc.accounts[0]
      primaryUserId = primaryAccount.userId
      beforeRelaunchDoc.accounts.push({
        serverId: primaryAccount.serverId,
        userId: SIBLING_USER_ID,
        viewing: { ...primaryAccount.viewing },
        browsing: { [`library:${movies.id}`]: siblingRoute },
      })
      writeFileSync(ctx.configFile("accounts.json"), `${JSON.stringify(beforeRelaunchDoc, null, 2)}\n`)
    },
  })
  await ctx.find({ role: "link", name: movies.name }, { timeout: 30000 })

  const afterRelaunchAccounts = ctx.readConfig("accounts.json")?.accounts ?? []
  expect(
    afterRelaunchAccounts.some((entry) => entry.userId === SIBLING_USER_ID && entry.browsing?.[`library:${movies.id}`] === siblingRoute),
    "sibling account on the same server sharing library IDs loaded cleanly across relaunch",
  )

  await openSidebarLibrary(ctx, movies)
  const moviesAfterRelaunch = await ctx.pathname()
  await ctx.find({ role: "button", name: "Remove Unwatched filter" })
  await openSidebarLibrary(ctx, shows)
  const showsAfterRelaunch = await ctx.pathname()
  await ctx.find({ role: "button", name: "Remove Ended filter" })
  report.afterRelaunch = { movies: moviesAfterRelaunch, shows: showsAfterRelaunch }
  expect(
    searchOf(moviesAfterRelaunch).get("watched") === "unwatched"
      && searchOf(moviesAfterRelaunch).get("sort") === "year"
      && !searchOf(moviesAfterRelaunch).has("genre"),
    "relaunch restores exact Movies filters with zero leakage from sibling account sharing the same library ID",
    moviesAfterRelaunch,
  )
  expect(
    searchOf(showsAfterRelaunch).get("seriesStatus") === "Ended"
      && searchOf(showsAfterRelaunch).get("sort") === "rating",
    "relaunch restores exact Shows filters and sort",
    showsAfterRelaunch,
  )
  await ctx.screenshot("07-after-relaunch")

  await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.press({ role: "link", name: "Settings" })
  await ctx.press({ role: "link", name: "Application", within: { role: "navigation", name: "Settings navigation" } })
  await ctx.fill({ role: "textbox", name: "Type DELETE to confirm local account deletion" }, "DELETE")
  await ctx.press({ role: "button", name: "Delete local account data" })
  await ctx.find({ role: "alertdialog", name: "Delete local account data?" })
  await ctx.press({ role: "button", name: "Delete local account data", within: { role: "alertdialog", name: "Delete local account data?" } })
  await ctx.press({ role: "link", name: "Back to sign in", within: { role: "navigation", name: "Settings navigation" } })
  await ctx.until(async () => Boolean((await ctx.find({ role: "textbox", name: "Server" })).properties.value), "sign-in screen after local account deletion", 20000)

  const afterDeleteAccounts = ctx.readConfig("accounts.json")?.accounts ?? []
  report.afterDeleteAccounts = afterDeleteAccounts.map((entry) => ({ userId: entry.userId, browsing: entry.browsing }))
  expect(
    !afterDeleteAccounts.some((entry) => entry.userId === primaryUserId)
      && afterDeleteAccounts.some((entry) => entry.userId === SIBLING_USER_ID && entry.browsing?.[`library:${movies.id}`] === siblingRoute),
    "Delete local account data removes only the active account and preserves sibling account filters",
  )

  await ctx.signIn({ username: "demo" })
  await ctx.until(async () => (await ctx.api("/api/libraries")).body?.known === true, "libraries ready after re-login", 60000)
  await openSidebarLibrary(ctx, movies)
  const afterReloginPath = await ctx.pathname()
  report.afterRelogin = { movies: afterReloginPath }
  expect(
    afterReloginPath === `/library/${movies.id}` && !(await ctx.exists({ role: "group", name: "Active filters" })),
    "signing back in after Delete local account data opens Movies clean with no stale in-memory filters",
    afterReloginPath,
  )
  await ctx.screenshot("08-after-delete-relogin")

  await ctx.writeEvidence("library-filter-persistence.json", report)
  const failed = report.checks.filter((check) => !check.ok)
  if (failed.length) {
    throw new Error(`${failed.length} check(s) failed: ${failed.map((check) => check.message).join("; ")}`)
  }
}
