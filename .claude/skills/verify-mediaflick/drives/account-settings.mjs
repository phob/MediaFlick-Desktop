const LETTERBOXD_USER = "davidehrlich"

const account = (ctx) => ctx.readConfig("accounts.json")?.accounts?.find((entry) => entry.userId === ctx.account.userId) ?? null
const mtime = (ctx) => ctx.configStat("accounts.json")?.mtimeMs ?? null

async function openShelf(ctx, name) {
  if (!(await ctx.exists({ role: "navigation", name: "Settings navigation" }))) await ctx.press({ role: "link", name: "Settings" })
  const nth = name === "Home" ? 1 : 0
  await ctx.press({ role: "link", name }, { nth })
}

export default async function accountSettings(ctx) {
  await ctx.signIn({})
  const evidence = {}

  await openShelf(ctx, "General")
  await ctx.until(async () => (await ctx.pathname()) === "/settings/general", "/settings/general")
  await ctx.find({ role: "switch", name: "Hide watched by default" }, { timeout: 20000 })
  const before = mtime(ctx)
  await ctx.press({ role: "switch", name: "Hide watched by default" })
  await ctx.press({ role: "button", name: "Discard" })
  ctx.check((await ctx.state({ role: "switch", name: "Hide watched by default" })).checked === false, "Discard puts the switch back")
  ctx.check(mtime(ctx) === before, "Discard writes nothing")
  await ctx.press({ role: "switch", name: "Hide watched by default" })

  await ctx.press({ role: "link", name: "Appearance" })
  await ctx.find({ role: "dialog", name: "Leave without saving?" })
  await ctx.press({ role: "button", name: "Keep editing" })
  ctx.check((await ctx.pathname()) === "/settings/general", "Keep editing stays on General")

  await ctx.press({ role: "button", name: "Save" })
  const savedHide = await ctx.until(() => {
    const saved = account(ctx)?.viewing
    return saved?.hideWatched === true ? saved : null
  }, "accounts.json to record hideWatched from General")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "General save bar settles")

  await openShelf(ctx, "Audio & Subtitles")
  await ctx.until(async () => (await ctx.pathname()) === "/settings/audio-subtitles", "/settings/audio-subtitles")
  await ctx.fill({ role: "textbox", name: "Audio languages" }, "EN, de")
  await ctx.press({ role: "button", name: "Save" })
  const viewing = await ctx.until(() => {
    const saved = account(ctx)?.viewing
    return JSON.stringify(saved?.audioLanguages) === JSON.stringify(["en", "de"]) ? saved : null
  }, "accounts.json to record audioLanguages from Audio & Subtitles")
  evidence.viewing = { hideWatched: savedHide.hideWatched, audioLanguages: viewing.audioLanguages }
  ctx.check(viewing.hideWatched === true, "Audio & Subtitles save preserves General hideWatched")
  ctx.check(JSON.stringify(viewing.audioLanguages) === JSON.stringify(["en", "de"]), `audio languages are saved lower-cased (${JSON.stringify(viewing.audioLanguages)})`)
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Audio & Subtitles save bar settles")
  await ctx.press({ role: "button", name: "Restore defaults" })
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => (account(ctx)?.viewing?.audioLanguages?.length ?? 0) === 0, "Audio languages back to default")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Audio & Subtitles reset settles")

  await openShelf(ctx, "General")
  ctx.check((await ctx.state({ role: "switch", name: "Hide watched by default" })).checked === true, "the saved switch holds on a revisit")
  await ctx.snapshot("01-viewing-saved")
  await ctx.press({ role: "button", name: "Restore defaults" })
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => account(ctx)?.viewing?.hideWatched === false, "General viewing fields back to defaults")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "General reset settles")

  await openShelf(ctx, "Appearance")
  await ctx.choose({ name: "Accent" }, "Cobalt")
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => ctx.app.evaluate(`document.documentElement.dataset.accent === "cobalt"`), "data-accent=cobalt on <html>")
  await ctx.until(() => account(ctx)?.appearance?.accent === "cobalt", "accounts.json to record the accent")
  await ctx.screenshot("02-appearance-cobalt")
  await ctx.press({ role: "button", name: "Restore defaults" })
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => !account(ctx)?.appearance?.accent, "the accent back to its default (key left out)")

  await openShelf(ctx, "Letterboxd")
  await ctx.fill({ role: "textbox", name: "Letterboxd username or profile URL" }, LETTERBOXD_USER)
  await ctx.press({ role: "button", name: "Add profile" })
  await ctx.find({ role: "button", name: `Cancel adding ${LETTERBOXD_USER}` })
  await ctx.press({ role: "button", name: "Save" })
  const letterboxd = await ctx.until(() => account(ctx)?.letterboxd_profiles?.find((profile) => profile.profileKey?.toLowerCase().includes(LETTERBOXD_USER)) ?? null, "accounts.json to hold the Letterboxd profile", 30000)
  evidence.letterboxd = { displayName: letterboxd.displayName, canonicalUrl: letterboxd.canonicalUrl, verificationStatus: letterboxd.verificationStatus }
  ctx.step(`Letterboxd profile ${letterboxd.displayName}: ${letterboxd.verificationStatus}`)
  await ctx.find({ role: "switch", name: `Enable ${letterboxd.displayName}` }, { timeout: 15000 })
  await ctx.snapshot("03-letterboxd-saved")
  await ctx.press({ role: "button", name: "Remove profile" })
  const undo = { role: "button", name: `Undo removal of ${letterboxd.displayName}` }
  await ctx.find(undo)
  ctx.check(await ctx.app.evaluate(`document.body.innerText.includes("Will be removed when you save")`), "the removed row says it goes on Save")
  await ctx.press(undo)
  await ctx.find({ role: "switch", name: `Enable ${letterboxd.displayName}` })
  await ctx.press({ role: "button", name: "Remove profile" })
  await ctx.find(undo)
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => !(account(ctx)?.letterboxd_profiles?.length), "the Letterboxd profile removed from accounts.json")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "the save bar to settle")
  ctx.writeEvidence("account-settings.json", evidence)
}
