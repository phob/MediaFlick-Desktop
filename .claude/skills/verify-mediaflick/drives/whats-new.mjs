import { readFileSync } from "node:fs"

const DEMO = "https://demo.jellyfin.org/stable"
const SIDEBAR = { role: "link", name: "Settings" }
const GOT_IT = { role: "button", name: "Got it" }

export default async function whatsNew(ctx) {
  const { version } = (await ctx.api("/api/settings/whats-new")).body
  const upgraded = ctx.configStat("settings.json") !== null
  const before = upgraded ? ctx.readConfig("settings.json").whats_new_version : undefined
  if (before === version) throw new Error(`seed a settings.json that an older release than ${version} left`)
  const changelog = readFileSync(new URL("../../../../CHANGELOG.md", import.meta.url), "utf8").replaceAll("\r\n", "\n")
  const section = changelog.split("\n## [").find((part) => part.startsWith(`${version}]`)) ?? ""
  const highlights = (section.split("\n### Highlights\n")[1] ?? "").split("\n### ")[0].split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2).replaceAll("**", ""))
  if (!highlights.length) throw new Error(`CHANGELOG.md has no highlights for ${version}: prepare the release first (docs/releasing.md)`)
  const dialog = { role: "dialog", name: `What's new in MediaFlick ${version}` }
  const seen = () => ctx.readConfig("settings.json")?.whats_new_version

  if (upgraded && (await ctx.api("/api/status")).body.authenticated) await ctx.find(dialog, { timeout: 60000 })
  else {
    await ctx.until("document.title === 'Sign in — MediaFlick'", "the sign-in screen", 30000)
    ctx.check((await ctx.count({ role: "dialog" })) === 0, "no What's new on the sign-in screen")
    await ctx.signIn({ server: DEMO, username: "demo", signedIn: upgraded ? dialog : SIDEBAR })
  }

  if (upgraded) {
    await ctx.snapshot("01-whats-new")
    await ctx.screenshot("01-whats-new")
    const shown = await ctx.app.evaluate(`[...document.querySelectorAll("[role=dialog] section")].map((section) => [...section.querySelectorAll("li")].map((line) => line.textContent))`)
    ctx.check(JSON.stringify(shown[0]) === JSON.stringify(highlights), `the dialog lists the ${highlights.length} highlights of ${version} from its changelog section`)
    ctx.check(seen() === before, "nothing is recorded while the dialog is open")
    await ctx.press(GOT_IT)
    await ctx.until(async () => (await ctx.count(dialog)) === 0, "the dialog to close")
  }
  await ctx.until(() => seen() === version, `settings.json to record ${version} as seen`)
  ctx.check((await ctx.api("/api/settings/whats-new")).body.releases.length === 0, "nothing is left to show")
  ctx.check((await ctx.count({ role: "dialog" })) === 0, upgraded ? "the dialog is closed" : "a fresh install shows no What's new")
  await ctx.screenshot("02-home")

  await ctx.relaunch()
  await ctx.find(SIDEBAR, { timeout: 60000 })
  ctx.check((await ctx.count({ role: "dialog" })) === 0, "the next start shows no What's new")
  await ctx.screenshot("03-next-start")
}
