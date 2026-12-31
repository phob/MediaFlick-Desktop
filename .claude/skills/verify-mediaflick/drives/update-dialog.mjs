import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { exe, isWindows } from "../scripts/platform.mjs"
import { startReleaseFeed } from "../scripts/release-feed.mjs"

const ORIGIN = process.env.MEDIAFLICK_DESKTOP_UPDATE_TEST_ORIGIN
const DEMO = "https://demo.jellyfin.org/stable"
const RELEASES_PAGE = "https://github.com/phob/mediaflick-desktop/releases"
const SIDEBAR = { role: "link", name: "Settings" }
const INSTALL = { role: "button", name: "Install" }
const UPDATE = { role: "button", name: "Update" }
const TRY_AGAIN = { role: "button", name: "Try again" }
const DISMISS = { role: "button", name: "Dismiss update notification" }
const NOTICE = ".update-notice"
const SLOW_MS = 36000
const UNINSTALLER = path.join(path.dirname(exe), "unins000.exe")
const INSTALLER_ARGS = ["/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CLOSEAPPLICATIONS", "/RESTARTAPPLICATIONS", "/MEDIAFLICKAUTOSTART=1"]
const HIGHLIGHTS = [
  "- **AI Discovery.** Describe what you feel like watching and get matching movies and series, using your own AI key.",
  "- **For you.** Discover opens with rows picked from what you watch and like.",
  "- **Series status.** See whether a series continues or has ended, and when its next episode airs.",
  "- **Future seasons.** Request a running series, and seasons that come later are picked up too.",
  "- **Episode order.** Choose whether playback continues with the next episode or the next unwatched one.",
  "- **End time.** See when a movie or episode would end before you press Play.",
]
const SHOWN = HIGHLIGHTS.map((line) => line.replaceAll("**", "").slice(2))
const notes = (...lines) => `An introduction.\n\n### Highlights\n\n${lines.join("\n")}\n\n### Added\n\n- **Not a highlight.** Only in the full notes.\n`

export default async function updateDialog(ctx) {
  if (!ORIGIN) throw new Error("build and run with MEDIAFLICK_DESKTOP_UPDATE_TEST_ORIGIN=http://127.0.0.1:<free port>")
  if (isWindows && existsSync(UNINSTALLER)) throw new Error(`${UNINSTALLER} exists: this drive never runs against an installed copy`)
  const work = mkdtempSync(path.join(os.tmpdir(), "update-installer-"))
  const marker = path.join(work, "ran.txt")
  const installer = Buffer.concat([recordingInstaller(work, marker), Buffer.alloc(3 * 1024 * 1024, "#")])
  let feed = null
  try {
    setInstalled(true)
    await steps(ctx, { marker, installer, start: async () => (feed = await startReleaseFeed(ORIGIN)) })
  } finally {
    await feed?.close()
    setInstalled(false)
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
}

function setInstalled(installed) {
  if (!isWindows) return
  if (installed) writeFileSync(UNINSTALLER, "")
  else rmSync(UNINSTALLER, { force: true })
}

function recordingInstaller(work, marker) {
  if (!isWindows) return Buffer.from(`printf '%s\\n' "$@" > '${marker}'\nexit 0\n`)
  const source = path.join(work, "installer.cs")
  const program = path.join(work, "installer.exe")
  writeFileSync(source, `using System.IO;
static class Installer {
  static void Main(string[] args) {
    File.WriteAllLines(@"${marker}.part", args);
    File.Move(@"${marker}.part", @"${marker}");
  }
}
`)
  execFileSync(path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), ["/nologo", "/target:winexe", `/out:${program}`, source])
  return readFileSync(program)
}

async function saveSettingsBesideTheNotice(ctx) {
  const spoilerProtection = { role: "switch", name: "Spoiler protection" }
  await ctx.press(SIDEBAR)
  await ctx.press({ role: "link", name: "Playback", within: { role: "navigation", name: "Settings navigation" } })
  await ctx.press(spoilerProtection)
  await ctx.screenshot("07-save-bar-and-notice")
  await ctx.press({ role: "button", name: "Discard" })
  await ctx.press(spoilerProtection)
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(async () => (await ctx.api("/api/settings/viewing")).body?.spoilerProtection === true, "a setting to be saved beside the notice")
}

async function steps(ctx, { marker, installer, start }) {
  const notice = () => ctx.app.evaluate(`(() => {
    const notice = document.querySelector(${JSON.stringify(NOTICE)})
    return notice && { state: notice.dataset.state, text: [...notice.querySelectorAll("p")].map((line) => line.textContent) }
  })()`)
  const dialog = () => ctx.app.evaluate(`(() => {
    const dialog = document.querySelector("[role=dialog]")
    return dialog && {
      title: dialog.querySelector("h2").textContent,
      versions: [...dialog.querySelectorAll("h3")].map((heading) => heading.textContent),
      lines: [...dialog.querySelectorAll("li")].map((line) => line.textContent),
      links: Object.fromEntries([...dialog.querySelectorAll("a")].map((link) => [link.textContent.trim(), link.href])),
      buttons: [...dialog.querySelectorAll("[data-slot=dialog-footer] [data-slot=button]")].map((button) => button.textContent.trim()),
    }
  })()`)
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)
  const home = async () => {
    await ctx.relaunch()
    await ctx.signedInHome()
  }
  const seenVersion = () => ctx.readConfig("settings.json")?.whats_new_version

  await ctx.signIn({ server: DEMO, username: "demo", signedIn: SIDEBAR })
  const running = (await ctx.api("/api/settings/whats-new")).body.version
  ctx.check((await notice()) === null, "no notice while the release feed cannot be reached")
  ctx.check((await ctx.count({ role: "dialog" })) === 0, "no What's new on a fresh install")
  if (!ctx.account) ctx.check(seenVersion() === running, `a fresh install records ${running} as seen`)

  const feed = await start()
  const full = feed.entry("9.1.0", notes(...HIGHLIGHTS, "- **Script.** <script>document.title = 'owned'</script>"), { installer })
  const skipped = feed.entry("9.0.0", notes("- **Subtitle delay.** Shift subtitles earlier or later while you watch."))
  feed.releases = [
    feed.entry("9.2.0-rc.1", notes("- **Candidate.** Not released."), { prerelease: true }),
    feed.entry("9.1.9.0", notes("- **Companion.** Another product."), { tag: "companion-v9.1.9.0" }),
    full,
    feed.entry("9.0.1", "### Fixed\n\n- A fix.\n"),
    skipped,
    feed.entry("0.0.1", notes("- **Old.** Older than this app.")),
  ]
  feed.slowMs = SLOW_MS
  await home()
  await ctx.until(() => feed.stats.downloads === 1, "the background download to start")
  ctx.check((await notice()) === null, "no notice while the update downloads in the background")
  await ctx.find(INSTALL, { timeout: SLOW_MS + 20000 })
  const seconds = (Date.now() - feed.stats.startedAt) / 1000
  ctx.check(seconds > 31, `a download of ${seconds.toFixed(0)} s finishes, past the old limit of 30 s`)
  feed.slowMs = 0
  ctx.check(same(await notice(), { state: "ready", text: ["Update available", "MediaFlick Desktop 9.1.0"] }), "the notice offers 9.1.0")
  await ctx.screenshot("01-update-available")
  await saveSettingsBesideTheNotice(ctx)
  ctx.check(seenVersion() !== "9.1.0", "nothing is recorded as seen before the dialog opens")

  await ctx.press(INSTALL)
  await ctx.find({ role: "dialog", name: "What's new in MediaFlick 9.1.0" })
  const highlighted = await dialog()
  await ctx.writeEvidence("dialog.json", JSON.stringify(highlighted, null, 2))
  await ctx.snapshot("02-highlights")
  await ctx.screenshot("02-highlights")
  ctx.check(same(highlighted.lines, [...SHOWN, "Subtitle delay. Shift subtitles earlier or later while you watch."]), "the dialog lists the highlights of 9.1.0, then those of the skipped 9.0.0, and nothing else")
  ctx.check(same(highlighted.versions, ["9.0.0"]), "only the skipped release is headed by its version")
  ctx.check(highlighted.links["Full release notes"] === `${RELEASES_PAGE}/tag/v9.1.0`, "Full release notes links the release on GitHub")
  ctx.check(same(highlighted.buttons, ["Full release notes", "Later", "Install and restart"]), "the dialog asks for Later or Install and restart")
  ctx.check(!existsSync(marker), "opening the dialog does not start the installer")
  await ctx.until(() => seenVersion() === "9.1.0", "settings.json to record 9.1.0 as seen")
  await ctx.key("Escape", { keyCode: 27 })
  await ctx.until(async () => (await dialog()) === null, "the dialog to close")
  ctx.check((await notice())?.state === "ready", "closing the dialog keeps the notice")
  await ctx.press(INSTALL)
  await ctx.press({ role: "button", name: "Later" })
  await ctx.until(async () => (await dialog()) === null && (await notice()) === null, "Later to close the dialog and the notice")
  ctx.check(!existsSync(marker), "Later does not start the installer")

  feed.releases = [feed.entry("9.1.1", null, { installer })]
  feed.listFails = true
  await home()
  await ctx.press(INSTALL)
  await ctx.find({ role: "dialog", name: "MediaFlick 9.1.1 is available" })
  const plain = await dialog()
  await ctx.screenshot("03-no-highlights")
  ctx.check(same(plain.lines, []) && same(plain.buttons, ["Full release notes", "Later", "Install and restart"]), "without readable notes the update can still be installed")
  const kept = readdirSync(path.join(isWindows ? path.resolve(ctx.configDir, "../../Temp") : process.env.XDG_RUNTIME_DIR ?? os.tmpdir(), "mediaflick-desktop-installers"))
  ctx.check(same(kept, ["9.1.1"]), "the download of the older update is removed", kept)
  ctx.check(seenVersion() === "9.1.0", "a dialog without highlights records nothing as seen")
  feed.listFails = false

  feed.releases = [feed.entry("9.1.2", notes(HIGHLIGHTS[0]), { installer })]
  feed.download = "drop"
  await home()
  await ctx.find(TRY_AGAIN, { timeout: 30000 })
  ctx.check(same(await notice(), { state: "failed", text: ["Update failed", "The download failed."] }), "a broken download shows Update failed")
  await ctx.screenshot("04-download-failed")
  feed.download = "corrupt"
  const before = feed.stats.finished
  await ctx.press(TRY_AGAIN)
  await ctx.until(async () => feed.stats.finished > before && (await notice())?.state === "failed", "a download that does not match its checksum to fail", 30000)
  feed.download = "hold"
  await ctx.press(TRY_AGAIN)
  await ctx.until(async () => /^1\.\d MB of 3\.0 MB$/.test((await notice())?.text[1]), "the download progress", 30000)
  await ctx.screenshot("05-downloading")
  feed.download = "ok"
  feed.releaseDownload()
  await ctx.find(INSTALL, { timeout: 30000 })
  ctx.check(!existsSync(marker), "a finished retry waits for the dialog instead of installing")

  setInstalled(false)
  feed.releases = [feed.entry("9.1.3", notes(...HIGHLIGHTS), { installer: isWindows ? installer : null })]
  const fetched = feed.stats.downloads
  await home()
  await ctx.press(UPDATE)
  await ctx.find({ role: "dialog", name: "What's new in MediaFlick 9.1.3" })
  const manual = await dialog()
  await ctx.screenshot("06-download-page")
  ctx.check(same(manual.buttons, ["Full release notes", "Later", "Open download page"]) && manual.links["Open download page"] === `${RELEASES_PAGE}/latest`, "where the app cannot install, the dialog opens the download page")
  ctx.check(feed.stats.downloads === fetched, "where the app cannot install, it downloads nothing")
  await ctx.key("Escape", { keyCode: 27 })
  await ctx.press(DISMISS)
  await ctx.until(async () => (await notice()) === null, "the notice to close")

  if (ctx.account) await whilePlaying(ctx, notice, home)

  setInstalled(true)
  feed.releases = [full]
  await home()
  await ctx.find(INSTALL, { timeout: 30000 })
  const downloads = feed.stats.downloads
  await home()
  await ctx.find(INSTALL, { timeout: 30000 })
  ctx.check(feed.stats.downloads === downloads, "the next start installs the kept download instead of fetching it again")
  await ctx.press(INSTALL)
  await ctx.press({ role: "button", name: "Install and restart" })
  const exit = await ctx.appExit(20000)
  ctx.check(exit !== null, "Install and restart closes the app", exit)
  const args = await ctx.until(() => existsSync(marker) && readFileSync(marker, "utf8").trim().split(/\r?\n/), "the installer to run")
  ctx.check(same(args, INSTALLER_ARGS), "the installer got the arguments the update needs")
}

async function whilePlaying(ctx, notice, home) {
  await home()
  await ctx.find(UPDATE, { timeout: 30000 })
  const item = (await ctx.jellyfin(`/Items?userId=${ctx.account.userId}&recursive=true&includeItemTypes=Movie&limit=1&filters=IsUnplayed&sortBy=SortName`)).Items[0]
  await ctx.restoreItemAfterRun(item.Id)
  await ctx.hover({ css: '[data-sidebar="sidebar"]' })
  await ctx.fill({ role: "textbox", name: "Search the library" }, item.Name)
  await ctx.press({ role: "link", name: `Open details for ${item.Name}` }, { nth: 0 })
  await ctx.press({ role: "button", name: "Play" })
  await ctx.until(async () => (await ctx.player()).active, "playback to start", 60000)
  await ctx.key("m", { code: "KeyM", keyCode: 77 })
  await ctx.until(async () => (await notice()) === null, "the notice to hide while a player is active")
  await ctx.key("q", { code: "KeyQ", keyCode: 81 })
  await ctx.until(async () => !(await ctx.player()).active, "playback to stop", 30000)
  await ctx.find(UPDATE, { timeout: 30000 })
  ctx.check(true, "the notice returns once no player is active")
}
