import { readFileSync } from "node:fs"

const GUIDE = "https://flick.media/companion/"
const GUIDE_LINK = { role: "link", name: "Companion install guide" }
const COMPANION_NAV = { role: "link", name: "MediaFlick Companion", within: { role: "navigation", name: "Settings navigation" } }
const COMPANION_MINIMUM = [12, 0, 0]
const TOO_OLD_LINE = "MediaFlick Companion needs Jellyfin 12.0.0 or newer."
const ADMIN_LINE = "The guide shows how to add it to Jellyfin."
const MEMBER_LINE = "Your administrator can add it with this guide."

const text = (ctx, selector) => ctx.app.evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? null`)
const atLeast = (version, minimum) => {
  const parts = version.split(".").map(Number)
  for (let index = 0; index < minimum.length; index++) if ((parts[index] ?? 0) !== minimum[index]) return (parts[index] ?? 0) > minimum[index]
  return true
}
const guideHref = (ctx, selector) => ctx.app.evaluate(`[...document.querySelectorAll(${JSON.stringify(`${selector} a`)})].find((a) => a.textContent.trim() === "Companion install guide")?.getAttribute("href") ?? null`)

export default async function companionInstall(ctx) {
  const report = { checks: [] }
  const record = (ok, message, detail) => {
    report.checks.push({ ok: Boolean(ok), message, ...(detail === undefined ? {} : { detail }) })
    ctx.step(`${ok ? "ok" : "FAILED"}: ${message}${detail === undefined ? "" : ` (${JSON.stringify(detail)})`}`)
  }
  try {
    await steps(ctx, report, record)
  } finally {
    await ctx.writeEvidence("companion-install.json", JSON.stringify(report, null, 2))
  }
  const failed = report.checks.filter((check) => !check.ok).map((check) => check.message)
  if (failed.length) throw new Error(`${failed.length} check(s) failed: ${failed.join("; ")}`)
}

async function steps(ctx, report, record) {
  const server = process.env.MEDIAFLICK_VERIFY_COMPANION_SERVER || "https://demo.jellyfin.org/stable"
  const username = process.env.MEDIAFLICK_VERIFY_COMPANION_USER || "demo"
  const password = process.env.MEDIAFLICK_VERIFY_COMPANION_PASSWORD || ""
  const upgraded = ctx.configStat("config.json") !== null
  const legacy = upgraded ? readFileSync(ctx.configFile("config.json")) : null
  report.profile = upgraded ? "0.1.6 config.json" : "fresh"
  ctx.step(`profile: ${report.profile}`)

  await ctx.until("document.title === 'Sign in — MediaFlick'", "the sign-in screen", 30000)
  await ctx.signIn(ctx.account?.signedOut ? {} : { server, username, password })
  if (ctx.account?.signedOut) ctx.revokeAppSessionAfterRun()

  const me = await ctx.jellyfin("/Users/Me")
  const administrator = me.Policy?.IsAdministrator === true
  const companionInstalled = await ctx.jellyfin("/MediaFlick/info").then(() => true, (error) => {
    if (error.status === 404) return false
    throw error
  })
  const system = await ctx.jellyfin("/System/Info/Public")
  const companionSupported = atLeast(system.Version, COMPANION_MINIMUM)
  report.server = { url: ctx.account?.server ?? server, version: system.Version, user: me.Name, administrator, companionInstalled, companionSupported }
  ctx.step(`server ${system.Version}: ${me.Name} is ${administrator ? "an administrator" : "not an administrator"}; Companion ${companionInstalled ? "installed" : companionSupported ? "missing" : "not supported"}`)
  const status = (await ctx.api("/api/status")).body
  record(status.administrator === administrator, "the app's status reports the account's administrator flag as Jellyfin does", status.administrator)

  const page = { administrator, companionInstalled, companionSupported }
  await companionSettings(ctx, report, record, { ...page, name: "01-companion-settings" })
  record((await ctx.count({ role: "dialog" })) === 0, "no dialog opens after sign-in")
  if (!upgraded) return

  await ctx.relaunch()
  await ctx.find({ role: "link", name: "Settings" }, { timeout: 60000 })
  record((await ctx.api("/api/status")).body.authenticated === true, "the relaunched app starts signed in")
  await companionSettings(ctx, report, record, { ...page, name: "02-after-relaunch" })
  record((await ctx.count({ role: "dialog" })) === 0, "no dialog opens on the second start")
  record(Buffer.compare(readFileSync(ctx.configFile("config.json")), legacy) === 0, "0.1.6's config.json is left byte for byte")
}

async function companionSettings(ctx, report, record, { administrator, companionInstalled, companionSupported, name }) {
  const missing = !companionInstalled && companionSupported
  if ((await ctx.pathname()) !== "/settings/integrations/companion") {
    await ctx.press({ role: "link", name: "Settings" })
    await ctx.press(COMPANION_NAV)
  }
  await ctx.find({ role: "heading", name: "Connection" }, { timeout: 30000 })
  if (!companionSupported) {
    const said = await ctx.until(async () => (await text(ctx, ".settings-page"))?.includes(TOO_OLD_LINE), "the Companion page naming Jellyfin 12.0.0", 30000).then(() => true, () => false)
    record(said, "Companion settings say the Companion needs Jellyfin 12.0.0")
  }
  if (missing) await ctx.find(GUIDE_LINK, { timeout: 30000 })
  if (missing) {
    const line = administrator ? ADMIN_LINE : MEMBER_LINE
    const shown = await ctx.until(async () => (await text(ctx, ".settings-page"))?.includes(line), `the Companion page's ${administrator ? "administrator" : "non-administrator"} wording`, 20000).then(() => true, () => false)
    record(shown, administrator ? "Companion settings tell an administrator what the guide covers" : "Companion settings point a non-administrator to their administrator")
  }
  await ctx.screenshot(name)
  const href = await guideHref(ctx, ".settings-page")
  report[name] = { guideHref: href, text: await text(ctx, ".settings-page") }
  record(href === (missing ? GUIDE : null), missing ? "Companion settings link the install guide while the Companion is missing" : companionInstalled ? "Companion settings show no install guide with the Companion installed" : "Companion settings show no install guide on a server older than Jellyfin 12.0.0", href)
}
