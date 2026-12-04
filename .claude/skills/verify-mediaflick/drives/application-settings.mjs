const DEMO = "https://demo.jellyfin.org/stable"
const CLOSE_COMBO = { role: "combobox", name: "Close behavior" }
const saveBarStatus = (ctx) => ctx.app.evaluate(`document.querySelector(".settings-save-bar [role=status]")?.textContent.trim() ?? null`)

export default async function applicationSettings(ctx) {
  await ctx.signIn({ server: DEMO, username: "demo" })

  await ctx.press({ role: "link", name: "Settings" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/playback", "the Playback shelf (settings index)")
  await ctx.press({ role: "link", name: "General" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/general", "the General shelf")
  await ctx.find(CLOSE_COMBO)

  const before = ctx.readConfig("settings.json")
  const beforeStat = ctx.configStat("settings.json")
  ctx.check(before?.close_behavior !== "minimize_window", "settings.json starts without close_behavior: minimize_window")
  ctx.check((await ctx.state(CLOSE_COMBO)).value === "Exit MediaFlick", "Close behavior starts as Exit MediaFlick")
  await ctx.screenshot("01-application-clean")

  await ctx.choose({ name: "Close behavior" }, "Minimize window")
  await ctx.until(async () => (await ctx.state(CLOSE_COMBO)).value === "Minimize window", "Close behavior draft changes to Minimize window")
  await ctx.until(async () => (await saveBarStatus(ctx)) === "You have unsaved changes.", "the save bar to report unsaved changes")
  ctx.check(!(await ctx.state({ role: "button", name: "Save" })).disabled, "Save is enabled for the draft")
  ctx.check(ctx.configStat("settings.json")?.mtimeMs === beforeStat?.mtimeMs, "settings.json is untouched while the change is a draft")
  await ctx.snapshot("02-draft")
  await ctx.screenshot("02-draft")

  await ctx.press({ role: "button", name: "Discard" })
  await ctx.until(async () => (await ctx.state(CLOSE_COMBO)).value === "Exit MediaFlick", "Discard to restore the saved value")
  ctx.check((await saveBarStatus(ctx)) === "", "the unsaved-changes notice is gone after Discard")
  ctx.check(ctx.configStat("settings.json")?.mtimeMs === beforeStat?.mtimeMs, "Discard did not write settings.json")

  await ctx.choose({ name: "Close behavior" }, "Minimize window")
  await ctx.until(async () => (await ctx.state(CLOSE_COMBO)).value === "Minimize window", "Close behavior draft changes to Minimize window again")
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => ctx.readConfig("settings.json")?.close_behavior === "minimize_window", "settings.json to record close_behavior: minimize_window")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Save to disable once clean")
  const saved = await ctx.api("/api/settings")
  ctx.check(saved.body?.client?.application?.closeBehavior === "minimize_window", "/api/settings reports closeBehavior: minimize_window")
  await ctx.screenshot("03-saved")

  await ctx.press({ role: "link", name: "Playback" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/playback", "the Playback shelf")
  await ctx.press({ role: "link", name: "General" })
  await ctx.until(async () => (await ctx.state(CLOSE_COMBO)).value === "Minimize window", "Close behavior to read back as Minimize window")
  await ctx.snapshot("04-reopened")

  const DELETE_INPUT = { role: "textbox", name: "Type DELETE to confirm local account deletion" }
  const DELETE_TRIGGER = { role: "button", name: "Delete local account data" }
  const DELETE_DIALOG = { role: "alertdialog", name: "Delete local account data?" }

  await ctx.choose({ name: "Close behavior" }, "Exit MediaFlick")
  await ctx.until(async () => (await ctx.state(CLOSE_COMBO)).value === "Exit MediaFlick", "Close behavior set to Exit MediaFlick as an unsaved draft")
  await ctx.until(async () => (await saveBarStatus(ctx)) === "You have unsaved changes.", "unsaved-changes notice before local account deletion")
  await ctx.fill(DELETE_INPUT, "DELETE")
  await ctx.press(DELETE_TRIGGER)
  await ctx.find(DELETE_DIALOG)
  const hasKeepEditing = await ctx.exists({ role: "button", name: "Keep editing", within: DELETE_DIALOG })
  const hasDiscardAndDelete = await ctx.exists({ role: "button", name: "Discard and delete", within: DELETE_DIALOG })
  if (!hasKeepEditing || !hasDiscardAndDelete) {
    if (await ctx.exists({ role: "button", name: "Cancel", within: DELETE_DIALOG })) {
      await ctx.press({ role: "button", name: "Cancel", within: DELETE_DIALOG })
    }
    if (await ctx.exists({ role: "button", name: "Discard" })) {
      await ctx.press({ role: "button", name: "Discard" })
    }
    ctx.check(false, "Delete local account data dialog warns about unsaved General settings with Keep editing and Discard and delete")
  }
  await ctx.snapshot("05-delete-dirty-guard")
  await ctx.screenshot("05-delete-dirty-guard")
  await ctx.press({ role: "button", name: "Keep editing", within: DELETE_DIALOG })
  await ctx.until(async () => !(await ctx.exists(DELETE_DIALOG)), "delete confirmation dialog to close on Keep editing")
  ctx.check((await ctx.api("/api/status")).body?.authenticated === true, "Keep editing on dirty delete keeps the account signed in")
  ctx.check((await ctx.state(CLOSE_COMBO)).value === "Exit MediaFlick", "Keep editing preserves the dirty Close behavior draft")
  ctx.check((await saveBarStatus(ctx)) === "You have unsaved changes.", "Keep editing keeps the unsaved-changes notice")

  await ctx.press(DELETE_TRIGGER)
  await ctx.find(DELETE_DIALOG)
  await ctx.press({ role: "button", name: "Discard and delete", within: DELETE_DIALOG })
  await ctx.until(async () => (await ctx.api("/api/status")).body?.authenticated === false, "Discard and delete to sign the device out")
  await ctx.find({ role: "link", name: "Back to sign in" })
  await ctx.until(async () => (await ctx.state(CLOSE_COMBO)).value === "Minimize window", "Discard and delete restores the saved Close behavior value")
  ctx.check((await saveBarStatus(ctx)) === "", "the unsaved-changes notice is cleared after Discard and delete")
  ctx.check(ctx.readConfig("settings.json")?.close_behavior === "minimize_window", "settings.json kept the saved close_behavior value and did not write the discarded draft")
  await ctx.screenshot("06-after-delete-discard")

  await ctx.choose({ name: "Close behavior" }, "Exit MediaFlick")
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => !("close_behavior" in (ctx.readConfig("settings.json") ?? {})), "settings.json restored to Exit MediaFlick before teardown")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Save disabled before exit")
  ctx.writeEvidence("settings-before.json", before ?? {})
  ctx.writeEvidence("settings-after.json", ctx.readConfig("settings.json"))
}
