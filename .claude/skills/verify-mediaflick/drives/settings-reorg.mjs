const DEMO = "https://demo.jellyfin.org/stable"
const NAV = { role: "navigation", name: "Settings navigation" }

async function openByUrl(ctx, path) {
  await ctx.app.evaluate(`history.pushState(null, "", ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent("popstate"))`)
}

async function waitForSaveSettled(ctx) {
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Save button to settle disabled", 20000)
}

function readAccount(ctx, userId) {
  const accounts = ctx.readConfig("accounts.json")?.accounts ?? []
  return accounts.find((entry) => entry?.userId === userId) ?? accounts[0] ?? null
}

async function navSnapshot(ctx) {
  return ctx.app.evaluate(`(() => {
    const nav = document.querySelector('nav[aria-label="Settings navigation"]')
    if (!nav) return null
    const groups = [...nav.querySelectorAll('.settings-nav-group')].map((node) => node.textContent.trim())
    const items = [...nav.querySelectorAll('a')]
      .filter((link) => link.getAttribute('href')?.startsWith('/settings/'))
      .map((link) => ({
        name: link.textContent.trim(),
        href: link.getAttribute('href'),
        ariaDisabled: link.getAttribute('aria-disabled'),
      }))
    return { groups, items }
  })()`)
}

export default async function settingsReorg(ctx) {
  const report = { checks: [], redirects: {} }
  const record = (ok, message, detail) => {
    report.checks.push({ ok: Boolean(ok), message, ...(detail === undefined ? {} : { detail }) })
    ctx.step(`${ok ? "ok" : "FAIL"}: ${message}${detail === undefined ? "" : ` (${JSON.stringify(detail)})`}`)
  }

  try {
    await ctx.until("document.title === 'Sign in — MediaFlick'", "the sign-in screen", 30000)
    await ctx.press({ role: "link", name: "Player and app settings" })
    await ctx.until(async () => (await ctx.pathname()) === "/settings/playback", "signed-out Settings lands on /settings/playback")
    await ctx.find({ role: "combobox", name: "Default streaming quality" }, { timeout: 20000 })

    const signedOutNav = await navSnapshot(ctx)
    report.signedOutNav = signedOutNav
    record(
      JSON.stringify(signedOutNav?.groups) === JSON.stringify(["Watching", "Interface", "Integrations", "App"]),
      "Settings navigation renders 4 intent groups: Watching, Interface, Integrations, App",
      signedOutNav?.groups,
    )
    const expectedOrder = [
      ["Playback", "/settings/playback", null],
      ["Audio & Subtitles", "/settings/audio-subtitles", null],
      ["Player & Controls", "/settings/player", null],
      ["Appearance", "/settings/appearance", null],
      ["Home", "/settings/home", "true"],
      ["Collections", "/settings/collections", "true"],
      ["MediaFlick Companion", "/settings/integrations/companion", "true"],
      ["Letterboxd", "/settings/integrations/letterboxd", "true"],
      ["General", "/settings/general", null],
    ]
    const actualOrder = (signedOutNav?.items ?? []).map((item) => [item.name, item.href, item.ariaDisabled])
    record(
      JSON.stringify(actualOrder) === JSON.stringify(expectedOrder),
      "Settings navigation renders 9 tabs with exact routes and pre-sign-in availability",
      actualOrder,
    )

    const playbackSignedOutText = await ctx.app.evaluate(`document.querySelector("main")?.textContent ?? ""`)
    record(
      playbackSignedOutText.includes("Sign in to your Jellyfin server to configure resume rewind, episode progression, and spoiler protection."),
      "Signed-out Playback shows inline sign-in guidance while keeping device controls enabled",
    )

    await ctx.press({ role: "link", name: "Audio & Subtitles", within: NAV })
    await ctx.until(async () => (await ctx.pathname()) === "/settings/audio-subtitles", "Audio & Subtitles reachable while signed out")
    await ctx.find({ role: "switch", name: "Audio passthrough" }, { timeout: 15000 })
    const audioSignedOutText = await ctx.app.evaluate(`document.querySelector("main")?.textContent ?? ""`)
    record(
      audioSignedOutText.includes("Sign in to your Jellyfin server to configure preferred audio languages.")
        && audioSignedOutText.includes("Sign in to your Jellyfin server to configure preferred subtitle languages and automatic subtitles."),
      "Signed-out Audio & Subtitles shows inline sign-in guidance while keeping Audio passthrough enabled",
    )

    await ctx.press({ role: "link", name: "General", within: NAV })
    await ctx.until(async () => (await ctx.pathname()) === "/settings/general", "General reachable while signed out")
    await ctx.find({ role: "combobox", name: "Close behavior" }, { timeout: 15000 })
    const generalSignedOutText = await ctx.app.evaluate(`document.querySelector("main")?.textContent ?? ""`)
    record(
      generalSignedOutText.includes("Sign in to your Jellyfin server to configure startup destination and library browsing defaults."),
      "Signed-out General shows inline sign-in guidance while keeping device controls enabled",
    )

    await ctx.press({ role: "link", name: "Appearance", within: NAV })
    await ctx.until(async () => (await ctx.pathname()) === "/settings/appearance", "Appearance reachable while signed out")
    await ctx.find({ role: "switch", name: "Show scrollbars" }, { timeout: 15000 })
    const hasSignInLock = await ctx.exists({ role: "heading", name: "Sign in required" })
    const appearanceSignedOutText = await ctx.app.evaluate(`document.querySelector("main")?.textContent ?? ""`)
    record(!hasSignInLock, "Appearance does not lock out signed-out users with Sign in required")
    record(
      appearanceSignedOutText.includes("Control how scrollbars appear on this device.")
        && !appearanceSignedOutText.includes("Lower artwork intensity"),
      "Signed-out Appearance shows scrollbar-specific section description",
    )
    await ctx.press({ role: "switch", name: "Show scrollbars" })
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(() => ctx.readConfig("settings.json")?.show_scrollbars === true, "settings.json records show_scrollbars while signed out")
    await waitForSaveSettled(ctx)
    await ctx.screenshot("06-signed-out-multi-store")
    record(ctx.readConfig("settings.json")?.show_scrollbars === true, "Appearance saves Show scrollbars while signed out")
    await ctx.press({ role: "button", name: "Restore defaults" })
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(() => !("show_scrollbars" in (ctx.readConfig("settings.json") ?? {})), "signed-out Appearance Restore defaults drops show_scrollbars")
    await waitForSaveSettled(ctx)

    await ctx.press({ role: "link", name: "Back to sign in", within: NAV })
    await ctx.signIn({ server: DEMO, username: "demo" })
    const { userId } = (await ctx.api("/api/status")).body
    const { capabilities } = (await ctx.api("/api/settings")).body
    report.capabilities = capabilities

    const redirects = [
      ["/settings/viewing", "/settings/playback"],
      ["/settings/client/player", "/settings/player"],
      ["/settings/client/playback", "/settings/playback"],
      ["/settings/client/application", "/settings/general"],
      ["/settings", "/settings/playback"],
    ]
    for (const [legacy, canonical] of redirects) {
      await openByUrl(ctx, legacy)
      const landed = await ctx.until(async () => ((await ctx.pathname()) === canonical ? canonical : null), `${legacy} redirects to ${canonical}`, 10000).catch(() => null)
      const actual = await ctx.pathname()
      report.redirects[legacy] = actual
      record(landed === canonical, `legacy route ${legacy} redirects to ${canonical}`, actual)
    }

    await ctx.find({ role: "combobox", name: "Default fullscreen" }, { timeout: 20000 })
    const statBeforeDiscard = ctx.configStat("settings.json")?.mtimeMs
    await ctx.choose({ name: "Default fullscreen" }, "Windowed")
    await ctx.press({ role: "button", name: "Discard" })
    record((await ctx.state({ role: "combobox", name: "Default fullscreen" })).value === "Fullscreen", "Playback Discard restores Default fullscreen")
    record(ctx.configStat("settings.json")?.mtimeMs === statBeforeDiscard, "Playback Discard leaves settings.json untouched")

    await ctx.choose({ name: "Default fullscreen" }, "Windowed")
    await ctx.choose({ name: "Intro skipping" }, "Always skip")
    await ctx.press({ role: "switch", name: "Spoiler protection" })
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(
      () =>
        ctx.readConfig("settings.json")?.default_fullscreen === "windowed"
        && ctx.readConfig("settings.json")?.skip_intro === "always"
        && readAccount(ctx, userId)?.viewing?.spoilerProtection === true,
      "Playback saves across client.player, client.playback, and viewing",
    )
    await waitForSaveSettled(ctx)
    await ctx.screenshot("01-playback")
    record(true, "Playback saves Default fullscreen, Intro skipping, and Spoiler protection")

    await ctx.press({ role: "link", name: "Audio & Subtitles", within: NAV })
    await ctx.until(async () => (await ctx.pathname()) === "/settings/audio-subtitles", "Audio & Subtitles route")
    await ctx.find({ role: "textbox", name: "Audio languages" }, { timeout: 20000 })
    await ctx.fill({ role: "textbox", name: "Audio languages" }, "EN, ja")
    await ctx.press({ role: "switch", name: "Audio passthrough" })
    if (capabilities.libmpv) {
      await ctx.fill({ role: "spinbutton", name: "Subtitle size (%)" }, "130")
    }
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(
      () =>
        ctx.readConfig("settings.json")?.audio_passthrough === true
        && JSON.stringify(readAccount(ctx, userId)?.viewing?.audioLanguages) === JSON.stringify(["en", "ja"])
        && (!capabilities.libmpv || ctx.readConfig("settings.json")?.comfort?.subtitleSize === 130),
      "Audio & Subtitles saves across client.player and viewing",
    )
    await waitForSaveSettled(ctx)
    await ctx.screenshot("02-audio-subtitles")
    record(
      ctx.readConfig("settings.json")?.default_fullscreen === "windowed"
        && readAccount(ctx, userId)?.viewing?.spoilerProtection === true,
      "Audio & Subtitles save preserves Playback default_fullscreen and spoilerProtection",
    )

    await ctx.press({ role: "link", name: "Player & Controls", within: NAV })
    await ctx.until(async () => (await ctx.pathname()) === "/settings/player", "Player & Controls route")
    await ctx.find({ role: "combobox", name: "Player backend" }, { timeout: 20000 })
    if (capabilities.libmpv) {
      await ctx.fill({ role: "spinbutton", name: "Seek backward seconds" }, "15")
      await ctx.press({ role: "button", name: "Save" })
      await ctx.until(() => ctx.readConfig("settings.json")?.comfort?.seekBackSeconds === 15, "Player & Controls saves seekBackSeconds")
      await waitForSaveSettled(ctx)
    }
    await ctx.screenshot("03-player-controls")
    record(
      ctx.readConfig("settings.json")?.default_fullscreen === "windowed"
        && ctx.readConfig("settings.json")?.audio_passthrough === true
        && (!capabilities.libmpv || ctx.readConfig("settings.json")?.comfort?.subtitleSize === 130),
      "Player & Controls save preserves Playback and Audio & Subtitles player fields",
    )

    await ctx.press({ role: "link", name: "Appearance", within: NAV })
    await ctx.until(async () => (await ctx.pathname()) === "/settings/appearance", "Appearance route")
    await ctx.find({ role: "combobox", name: "Accent" }, { timeout: 20000 })
    await ctx.choose({ name: "Accent" }, "Cobalt")
    await ctx.fill({ role: "spinbutton", name: "Text size percent" }, "120")
    await ctx.press({ role: "switch", name: "Show scrollbars" })
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(
      () =>
        ctx.readConfig("settings.json")?.show_scrollbars === true
        && readAccount(ctx, userId)?.appearance?.accent === "cobalt"
        && readAccount(ctx, userId)?.viewing?.textScale === 120,
      "Appearance saves across appearance, client.application, and viewing",
    )
    await waitForSaveSettled(ctx)
    await ctx.screenshot("04-appearance")
    record(
      readAccount(ctx, userId)?.viewing?.spoilerProtection === true
        && JSON.stringify(readAccount(ctx, userId)?.viewing?.audioLanguages) === JSON.stringify(["en", "ja"]),
      "Appearance save preserves Playback and Audio & Subtitles viewing fields",
    )

    await ctx.press({ role: "link", name: "General", within: NAV })
    await ctx.until(async () => (await ctx.pathname()) === "/settings/general", "General route")
    await ctx.find({ role: "combobox", name: "Log level" }, { timeout: 20000 })
    await ctx.choose({ name: "Log level" }, "Info")
    await ctx.press({ role: "switch", name: "Hide watched by default" })
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(
      () =>
        ctx.readConfig("settings.json")?.log_level === "info"
        && readAccount(ctx, userId)?.viewing?.hideWatched === true,
      "General saves across client.application and viewing",
    )
    await waitForSaveSettled(ctx)
    await ctx.screenshot("05-general")
    record(
      ctx.readConfig("settings.json")?.show_scrollbars === true
        && readAccount(ctx, userId)?.viewing?.textScale === 120,
      "General save preserves Appearance show_scrollbars and textScale",
    )

    await ctx.press({ role: "button", name: "Restore defaults" })
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(
      () =>
        !("log_level" in (ctx.readConfig("settings.json") ?? {}))
        && readAccount(ctx, userId)?.viewing?.hideWatched === false,
      "General Restore defaults clears only General fields",
    )
    await waitForSaveSettled(ctx)
    record(
      ctx.readConfig("settings.json")?.show_scrollbars === true
        && ctx.readConfig("settings.json")?.default_fullscreen === "windowed"
        && ctx.readConfig("settings.json")?.audio_passthrough === true
        && readAccount(ctx, userId)?.viewing?.textScale === 120
        && readAccount(ctx, userId)?.viewing?.spoilerProtection === true
        && JSON.stringify(readAccount(ctx, userId)?.viewing?.audioLanguages) === JSON.stringify(["en", "ja"]),
      "General Restore defaults does not clobber Appearance, Playback, or Audio & Subtitles",
    )

    await ctx.press({ role: "link", name: "Appearance", within: NAV })
    await ctx.press({ role: "button", name: "Restore defaults" })
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(
      () =>
        !("show_scrollbars" in (ctx.readConfig("settings.json") ?? {}))
        && !readAccount(ctx, userId)?.appearance?.accent
        && readAccount(ctx, userId)?.viewing?.textScale === 100,
      "Appearance Restore defaults clears only Appearance fields",
    )
    await waitForSaveSettled(ctx)
    record(
      ctx.readConfig("settings.json")?.default_fullscreen === "windowed"
        && ctx.readConfig("settings.json")?.audio_passthrough === true
        && readAccount(ctx, userId)?.viewing?.spoilerProtection === true
        && JSON.stringify(readAccount(ctx, userId)?.viewing?.audioLanguages) === JSON.stringify(["en", "ja"]),
      "Appearance Restore defaults does not clobber Playback or Audio & Subtitles",
    )

    if (capabilities.libmpv) {
      await ctx.press({ role: "link", name: "Player & Controls", within: NAV })
      await ctx.press({ role: "button", name: "Restore defaults" })
      await ctx.press({ role: "button", name: "Save" })
      await ctx.until(() => ctx.readConfig("settings.json")?.comfort?.seekBackSeconds === 10, "Player & Controls Restore defaults resets seekBackSeconds")
      await waitForSaveSettled(ctx)
      record(
        ctx.readConfig("settings.json")?.default_fullscreen === "windowed"
          && ctx.readConfig("settings.json")?.audio_passthrough === true
          && ctx.readConfig("settings.json")?.comfort?.subtitleSize === 130,
        "Player & Controls Restore defaults does not clobber Playback or Audio & Subtitles",
      )
    }

    await ctx.press({ role: "link", name: "Audio & Subtitles", within: NAV })
    await ctx.press({ role: "button", name: "Restore defaults" })
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(
      () =>
        !("audio_passthrough" in (ctx.readConfig("settings.json") ?? {}))
        && (!capabilities.libmpv || ctx.readConfig("settings.json")?.comfort?.subtitleSize === 100)
        && (readAccount(ctx, userId)?.viewing?.audioLanguages?.length ?? 0) === 0,
      "Audio & Subtitles Restore defaults clears only Audio & Subtitles fields",
    )
    await waitForSaveSettled(ctx)
    record(
      ctx.readConfig("settings.json")?.default_fullscreen === "windowed"
        && ctx.readConfig("settings.json")?.skip_intro === "always"
        && readAccount(ctx, userId)?.viewing?.spoilerProtection === true,
      "Audio & Subtitles Restore defaults does not clobber Playback",
    )

    await ctx.press({ role: "link", name: "Playback", within: NAV })
    await ctx.press({ role: "button", name: "Restore defaults" })
    await ctx.press({ role: "button", name: "Save" })
    await ctx.until(
      () =>
        !("default_fullscreen" in (ctx.readConfig("settings.json") ?? {}))
        && !("skip_intro" in (ctx.readConfig("settings.json") ?? {}))
        && readAccount(ctx, userId)?.viewing?.spoilerProtection === false,
      "Playback Restore defaults clears Playback fields",
    )
    await waitForSaveSettled(ctx)
    report.finalSettings = ctx.readConfig("settings.json")
    report.finalViewing = readAccount(ctx, userId)?.viewing ?? null
  } finally {
    ctx.writeEvidence("settings-reorg.json", report)
  }

  const failed = report.checks.filter((check) => !check.ok).map((check) => check.message)
  if (failed.length) {
    throw new Error(`${failed.length} check(s) failed: ${failed.join("; ")}`)
  }
}
