const DEMO = "https://demo.jellyfin.org/stable"
const SETTINGS_HOME = { role: "link", name: "Home" }
const HIDE_WATCHED = ["Hide watched movies", "Hide watched episodes"]

async function openHomeSettings(ctx) {
  await ctx.park()
  await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.press({ role: "link", name: "Settings" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/playback", "Settings")
  await ctx.press(SETTINGS_HOME, { nth: 1 })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/home", "the Home settings shelf")
  await ctx.find({ role: "checkbox", name: "Show billboard" }, { timeout: 30000 })
}

async function save(ctx, description) {
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, description)
}

async function hideWatched(ctx) {
  const checked = []
  for (const name of HIDE_WATCHED) checked.push((await ctx.state({ role: "checkbox", name })).checked === true)
  return { checked, stored: ctx.readConfig("accounts.json").accounts[0].home.hideWatched ?? null }
}

async function saveAndGoHome(ctx) {
  await save(ctx, "Home settings to save")
  await ctx.press(SETTINGS_HOME, { nth: 0 })
  await ctx.until(async () => (await ctx.pathname()) === "/", "Home")
}

export default async function homeSettings(ctx) {
  const results = {}
  await ctx.signIn({ server: DEMO, username: "demo" })

  await openHomeSettings(ctx)
  const shelf = await ctx.snapshot("01-home-settings")
  results.enabledByDefault = [...shelf.matchAll(/checkbox '(Show [^']*)' \[[^\]]*checked/g)].map((m) => m[1])
  ctx.check(results.enabledByDefault.includes("Show Releases"), "Releases is on by default")
  for (const name of results.enabledByDefault.filter((name) => name !== "Show Releases")) await ctx.press({ role: "checkbox", name })
  await saveAndGoHome(ctx)
  await ctx.find({ role: "heading", name: "No titles available" }, { timeout: 15000 })
  await ctx.find({ role: "link", name: "Browse movies" })
  await ctx.find({ role: "link", name: "Browse series" })
  await ctx.screenshot("02-no-titles")

  await openHomeSettings(ctx)
  await ctx.press({ role: "checkbox", name: "Show Releases" })
  await saveAndGoHome(ctx)
  await ctx.find({ role: "heading", name: "No shelves enabled" }, { timeout: 15000 })
  await ctx.screenshot("03-no-shelves")
  await ctx.press({ role: "link", name: "Configure Home" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/home", "Configure Home to open the Home settings")

  await ctx.press({ role: "button", name: "Restore defaults" })
  await save(ctx, "the defaults to save")

  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)
  const off = { checked: [false, false], stored: null }
  results.hideWatched = { initial: await hideWatched(ctx) }
  ctx.check(same(results.hideWatched.initial, off), "both hide watched choices are off by default and not stored")

  for (const name of HIDE_WATCHED) await ctx.press({ role: "checkbox", name })
  await ctx.press({ role: "button", name: "Discard" })
  results.hideWatched.discarded = await hideWatched(ctx)
  ctx.check(same(results.hideWatched.discarded, off), "Discard turns both hide watched choices off again")

  for (const name of HIDE_WATCHED) await ctx.press({ role: "checkbox", name })
  await save(ctx, "the hide watched choices to save")
  results.hideWatched.saved = await hideWatched(ctx)
  ctx.check(same(results.hideWatched.saved, { checked: [true, true], stored: { recentlyAdded: true, recentlyAddedShows: true } }), "Save stores both hide watched choices")
  await ctx.screenshot("04-hide-watched")

  await ctx.press({ role: "button", name: "Restore defaults" })
  await save(ctx, "the defaults to save again")
  results.hideWatched.restored = await hideWatched(ctx)
  ctx.check(same(results.hideWatched.restored, off), "Restore defaults turns both hide watched choices off and removes them from accounts.json")
  results.accounts = ctx.readConfig("accounts.json")
  await ctx.writeEvidence("home-settings.json", results)
}
