const DEMO = "https://demo.jellyfin.org/stable"
const saveBarStatus = (ctx) => ctx.app.evaluate(`document.querySelector(".settings-save-bar [role=status]")?.textContent.trim() ?? null`)
const scrollbarStyle = (ctx) => ctx.app.evaluate(`!!document.getElementById("__mediaFlickDesktopScrollbarStyle")`)

export default async function clientSettings(ctx) {
  await ctx.signIn({ server: DEMO, username: "demo" })
  await ctx.press({ role: "link", name: "Settings" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/playback", "the Playback shelf")
  await ctx.press({ role: "link", name: "Player & Controls" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/player", "the Player & Controls shelf")
  await ctx.find({ role: "combobox", name: "Player backend" }, { timeout: 30000 })
  const { capabilities, client } = (await ctx.api("/api/settings")).body
  ctx.step(`capabilities ${JSON.stringify(capabilities)}, backend ${client.player.playerBackend}`)
  await ctx.snapshot("01-player")
  await ctx.screenshot("01-player")

  if (capabilities.libmpv) {
    ctx.check((await ctx.state({ role: "combobox", name: "Player backend" })).value === "Built-in player", "Built-in player is selected")
    await ctx.find({ role: "button", name: "Pause key" })
  }

  const saved = ctx.configStat("settings.json")?.mtimeMs
  await ctx.choose({ name: "Player backend" }, "External mpv")
  await ctx.find({ role: "textbox", name: "mpv executable" })
  await ctx.find({ role: "button", name: "Choose mpv executable" })
  await ctx.find({ role: "button", name: "Mark watched key" })
  ctx.check(!(await ctx.exists({ role: "button", name: "Pause key" })), "player shortcut recorders are built-in only")
  ctx.check((await ctx.exists({ role: "button", name: "Install mpv" })) === capabilities.mpvInstaller, "Install mpv follows capabilities.mpvInstaller")
  const backendStatus = await saveBarStatus(ctx)
  ctx.step(`status: ${backendStatus}`)
  if (client.player.playerBackend === "libmpv") {
    ctx.check(backendStatus === "Restart MediaFlick to switch player backends.", "leaving the Built-in player asks for a restart")
  }
  await ctx.snapshot("02-external-mpv")
  await ctx.screenshot("02-external-mpv")
  await ctx.press({ role: "button", name: "Discard" })
  ctx.check(ctx.configStat("settings.json")?.mtimeMs === saved, "Discard leaves settings.json alone")

  if (capabilities.libmpv) {
    await ctx.press({ role: "link", name: "Audio & Subtitles" })
    await ctx.until(async () => (await ctx.pathname()) === "/settings/audio-subtitles", "the Audio & Subtitles shelf")
    await ctx.fill({ role: "spinbutton", name: "Subtitle size (%)" }, "300")
    const alert = await ctx.until(() => ctx.app.evaluate(`[...document.querySelectorAll("[role=alert]")].map((e) => e.textContent.trim()).join(" | ") || null`), "a range alert")
    ctx.step(`alert: ${alert}`)
    ctx.check(alert.includes("Enter a whole number from 50 to 200."), "the range alert names the allowed range")
    ctx.check((await ctx.state({ role: "button", name: "Save" })).disabled === true, "Save is disabled while a value is out of range")
    await ctx.press({ role: "button", name: "Discard" })
  }

  await ctx.press({ role: "link", name: "Appearance" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/appearance", "the Appearance shelf")
  await ctx.press({ role: "switch", name: "Show scrollbars" })
  await ctx.until(async () => (await saveBarStatus(ctx)) === "You have unsaved changes.", "the unsaved-changes notice")
  await ctx.press({ role: "link", name: "Playback" })
  await ctx.find({ role: "dialog", name: "Leave without saving?" })
  await ctx.screenshot("03-leave-guard")
  await ctx.press({ role: "button", name: "Keep editing" })
  ctx.check((await ctx.pathname()) === "/settings/appearance", "Keep editing stays on the shelf")
  await ctx.press({ role: "link", name: "Playback" })
  await ctx.press({ role: "button", name: "Discard and leave" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/playback", "Discard and leave opens Playback")

  await ctx.choose({ name: "Intro skipping" }, "Always skip")
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => ctx.readConfig("settings.json")?.skip_intro === "always", "settings.json to record skip_intro: always")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Playback save bar settles")

  await ctx.press({ role: "link", name: "Appearance" })
  ctx.check((await ctx.state({ role: "switch", name: "Show scrollbars" })).checked === false, "Discard and leave dropped the draft")
  ctx.check(await scrollbarStyle(ctx), "the scrollbar-hiding style is present")
  await ctx.press({ role: "switch", name: "Show scrollbars" })
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => ctx.readConfig("settings.json")?.show_scrollbars === true, "settings.json to record show_scrollbars: true")
  await ctx.until(async () => !(await scrollbarStyle(ctx)), "the scrollbar style to go without a restart")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Appearance save bar settles")

  await ctx.press({ role: "button", name: "Restore defaults" })
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => !("show_scrollbars" in (ctx.readConfig("settings.json") ?? {})), "Restore defaults + Save to drop show_scrollbars")
  await ctx.until(() => scrollbarStyle(ctx), "the scrollbar style to return")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Appearance reset settles")

  await ctx.press({ role: "link", name: "General" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/general", "the General shelf")
  await ctx.choose({ name: "Log level" }, "Info")
  await ctx.until(async () => (await saveBarStatus(ctx)) === "Log-level changes apply after restarting MediaFlick.", "the log-level restart notice")
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => ctx.app.evaluate(`[...document.querySelectorAll("[data-sonner-toast]")].some((t) => t.textContent.trim().startsWith("Settings saved"))`), "the Settings saved toast")
  await ctx.until(() => ctx.readConfig("settings.json")?.log_level === "info", "settings.json to record log_level: info")
  await ctx.screenshot("04-saved")

  await ctx.press({ role: "button", name: "Restore defaults" })
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => !("log_level" in (ctx.readConfig("settings.json") ?? {})), "Restore defaults + Save to drop log_level")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "General reset settles")

  await ctx.fill({ role: "textbox", name: "Type DELETE to confirm local account deletion" }, "DELETE")
  await ctx.press({ role: "button", name: "Delete local account data" })
  await ctx.find({ role: "alertdialog", name: "Delete local account data?" })
  await ctx.screenshot("05-delete-dialog")
  await ctx.press({ role: "button", name: "Cancel" })
  await ctx.until(async () => !(await ctx.exists({ role: "alertdialog" })), "the dialog to close")
  ctx.check((await ctx.api("/api/status")).body?.authenticated === true, "still signed in after Cancel")
  ctx.writeEvidence("settings-final.json", ctx.readConfig("settings.json"))
}
