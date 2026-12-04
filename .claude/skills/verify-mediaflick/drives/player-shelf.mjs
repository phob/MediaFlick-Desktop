const DEMO = "https://demo.jellyfin.org/stable"
const alerts = (ctx) => ctx.app.evaluate(`[...document.querySelectorAll("[role=alert]")].map((e) => e.textContent.trim()).filter(Boolean).join(" | ") || null`)
const toasts = (ctx) => ctx.app.evaluate(`[...document.querySelectorAll("[data-sonner-toast]")].map((e) => e.textContent.trim()).join(" | ") || null`)

export default async function playerShelf(ctx) {
  const results = {}
  await ctx.signIn({ server: DEMO, username: "demo" })
  await ctx.press({ role: "link", name: "Settings" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/playback", "the Playback shelf")
  const { capabilities } = (await ctx.api("/api/settings")).body
  ctx.step(`capabilities ${JSON.stringify(capabilities)}`)
  results.settingsFresh = ctx.readConfig("settings.json")

  await ctx.choose({ name: "Default fullscreen" }, "Windowed")
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => ctx.readConfig("settings.json")?.default_fullscreen === "windowed", "settings.json to record default_fullscreen")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Playback save bar settles")

  await ctx.press({ role: "link", name: "Audio & Subtitles" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/audio-subtitles", "the Audio & Subtitles shelf")
  await ctx.press({ role: "switch", name: "Audio passthrough" })
  ctx.check((await ctx.state({ role: "switch", name: "Audio passthrough" })).checked === true, "Audio passthrough switch turns on")
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(
    () =>
      ctx.readConfig("settings.json")?.default_fullscreen === "windowed" &&
      ctx.readConfig("settings.json")?.audio_passthrough === true,
    "settings.json to record default_fullscreen and audio_passthrough",
  )
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Audio & Subtitles save bar settles")
  results.settingsSaved = ctx.readConfig("settings.json")
  results.apiAfterSave = (await ctx.api("/api/settings")).body?.client?.player
  ctx.check(results.apiAfterSave?.audioPassthrough === true, "/api/settings reports audioPassthrough: true")

  await ctx.press({ role: "link", name: "Player & Controls" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/player", "the Player & Controls shelf")
  await ctx.find({ role: "combobox", name: "Player backend" }, { timeout: 30000 })

  if (capabilities.libmpv) {
    await ctx.press({ role: "button", name: "Pause key" })
    ctx.check((await ctx.state({ role: "button", name: "Pause key" })).pressed === true, "Pause key is recording")
    await ctx.key("m", { code: "KeyM", keyCode: 77 })
    results.conflictAlert = await ctx.until(() => alerts(ctx), "a conflict alert")
    ctx.check(results.conflictAlert === "Assign each key combination to only one action.", "the conflict alert")
    ctx.check((await ctx.state({ role: "button", name: "Save" })).disabled === true, "Save is disabled on a conflict")
    await ctx.screenshot("01-shortcut-conflict")
    await ctx.press({ role: "button", name: "Discard" })

    await ctx.fill({ role: "spinbutton", name: "Seek backward seconds" }, "15")
    await ctx.press({ role: "button", name: "Save" })
    results.playerToast = await ctx.until(() => toasts(ctx), "the save toast")
    ctx.check(results.playerToast.includes("Player settings saved"), "the Player shelf's own toast")
    await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Player save bar settles")
    await ctx.screenshot("02-player-saved")

    await ctx.press({ role: "button", name: "Restore defaults" })
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(() => ctx.readConfig("settings.json")?.comfort?.seekBackSeconds === 10, "seekBackSeconds restored to 10")
    await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Player reset settles")
    ctx.check(ctx.readConfig("settings.json")?.default_fullscreen === "windowed", "Player Restore defaults preserves Playback default_fullscreen")
    ctx.check(ctx.readConfig("settings.json")?.audio_passthrough === true, "Player Restore defaults preserves Audio & Subtitles audio_passthrough")
  } else {
    await ctx.screenshot("02-player-saved")
  }

  await ctx.press({ role: "link", name: "Audio & Subtitles" })
  await ctx.press({ role: "button", name: "Restore defaults" })
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => !ctx.readConfig("settings.json")?.audio_passthrough, "audio_passthrough to leave settings.json")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Audio & Subtitles reset settles")

  await ctx.press({ role: "link", name: "Playback" })
  await ctx.press({ role: "button", name: "Restore defaults" })
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => !ctx.readConfig("settings.json")?.default_fullscreen, "default_fullscreen to leave settings.json")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Save to disable once clean")
  results.settingsRestored = ctx.readConfig("settings.json")
  ctx.check(!("audio_passthrough" in results.settingsRestored), "Restore defaults + Save drops audio_passthrough")
  results.apiRestored = (await ctx.api("/api/settings")).body?.client?.player
  ctx.check(results.apiRestored?.audioPassthrough === false, "/api/settings resets audioPassthrough to false")
  for (const key of ["player_backend", "comfort", "mark_watched_next"]) {
    ctx.check(key in results.settingsRestored, `Restore defaults + Save keeps ${key}`)
  }
  await ctx.writeEvidence("player-shelf.json", results)
}
