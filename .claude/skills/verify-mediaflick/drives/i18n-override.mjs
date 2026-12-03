import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"

const LANGUAGE_COMBO = { role: "combobox", name: "Display language" }
const RELOAD_BUTTON = { role: "button", name: "Reload locale override file" }

async function fetchOverrideWithHeaders(ctx) {
  return ctx.app.evaluate(`fetch('/api/i18n/override').then(async (response) => ({
    status: response.status,
    cacheControl: response.headers.get('cache-control'),
    body: await response.json(),
  }))`)
}

async function htmlLang(ctx) {
  return ctx.app.evaluate("document.documentElement.lang")
}

async function toastText(ctx) {
  return ctx.app.evaluate("Array.from(document.querySelectorAll('[data-sonner-toast]')).map((node) => node.textContent ?? '').join(' | ')")
}

export default async function i18nOverride(ctx) {
  const report = {
    steps: {},
  }

  await ctx.find({ role: "button", name: "Sign in" }, { timeout: 30000 })
  const initialOverride = await fetchOverrideWithHeaders(ctx)
  ctx.check(initialOverride.status === 200, "GET /api/i18n/override returns 200 by default")
  ctx.check(initialOverride.cacheControl === "no-store", "GET /api/i18n/override sends Cache-Control: no-store")
  ctx.check(initialOverride.body?.active === false, "override is inactive when neither --locale-file nor locales/override.json is present")
  ctx.check((await htmlLang(ctx)) === "en", "document.documentElement.lang starts as en")
  ctx.check(!(await ctx.exists({ role: "region", name: "Locale preview" })), "no locale preview badge renders when inactive")
  report.steps.defaultStartup = {
    status: initialOverride.status,
    cacheControl: initialOverride.cacheControl,
    active: initialOverride.body?.active,
    htmlLang: await htmlLang(ctx),
  }

  await ctx.press({ role: "link", name: "Player and app settings" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/client/player", "signed-out settings opens Player shelf")
  await ctx.press({ role: "link", name: "Application" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/client/application", "Application shelf")
  await ctx.find(LANGUAGE_COMBO)

  const settingsBefore = ctx.readConfig("settings.json")
  const statBefore = ctx.configStat("settings.json")
  ctx.check(settingsBefore === null || !Object.hasOwn(settingsBefore, "language"), "settings.json omits language at default")
  ctx.check((await ctx.api("/api/settings")).body?.client?.application?.language === null, "/api/settings reports null language by default")
  await ctx.screenshot("01-application-language-default")

  await ctx.choose({ name: "Display language" }, "English")
  ctx.check(!(await ctx.state({ role: "button", name: "Save" })).disabled, "selecting English enables Save")
  ctx.check(ctx.configStat("settings.json")?.mtimeMs === statBefore?.mtimeMs, "settings.json stays untouched while language change is a draft")

  await ctx.press({ role: "button", name: "Discard" })
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Discard disables Save")
  ctx.check(ctx.configStat("settings.json")?.mtimeMs === statBefore?.mtimeMs, "Discard leaves settings.json untouched")

  await ctx.choose({ name: "Display language" }, "English")
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => ctx.readConfig("settings.json")?.language === "en", "settings.json persists language: en")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Save disables after persisting language")
  ctx.check((await ctx.api("/api/settings")).body?.client?.application?.language === "en", "/api/settings reports language: en after Save")

  await ctx.press({ role: "button", name: "Restore defaults" })
  await ctx.until(async () => !(await ctx.state({ role: "button", name: "Save" })).disabled, "Restore defaults enables Save")
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => !Object.hasOwn(ctx.readConfig("settings.json") ?? {}, "language"), "Restore defaults + Save omits language from settings.json")
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "Save disables after Restore defaults")
  ctx.check((await ctx.api("/api/settings")).body?.client?.application?.language === null, "/api/settings reports language: null after Restore defaults")
  report.steps.languageSettings = {
    savedValue: "en",
    restoredToDefault: true,
  }

  const cliLocalePath = path.join(ctx.dataDir, "cli-preview-zh-CN.json")
  const writeCliOverride = (payload) => {
    writeFileSync(cliLocalePath, typeof payload === "string" ? payload : `${JSON.stringify(payload, null, 2)}\n`)
  }
  writeCliOverride({
    _locale: "zh-CN",
    "signIn.title": "欢迎使用 MediaFlick",
    "signIn.submit": "登录",
    "signIn.serverLabel": "服务器",
    "signIn.settingsLink": "播放器与应用设置",
    "settings.nav.item.application": "应用程序",
    "settings.application.language.title": "语言",
    "settings.application.language.rowTitle": "界面语言",
    "settings.application.language.systemDefault": "系统默认（英语）",
    "settings.application.window.title": "窗口",
  })

  await ctx.relaunch({ localeFile: cliLocalePath })

  await ctx.find({ role: "button", name: "登录" }, { timeout: 30000 })
  const cliOverride = await fetchOverrideWithHeaders(ctx)
  ctx.check(cliOverride.status === 200 && cliOverride.cacheControl === "no-store", "CLI override endpoint returns 200 no-store")
  ctx.check(cliOverride.body?.active === true, "CLI --locale-file activates override")
  ctx.check(cliOverride.body?.sourceLabel === "cli-preview-zh-CN.json", "CLI override sourceLabel is basename only")
  ctx.check(cliOverride.body?.locale === "zh-CN", "CLI override reports _locale zh-CN")
  ctx.check(cliOverride.body?.parseError === null, "valid CLI override has null parseError")
  ctx.check((await htmlLang(ctx)) === "zh-CN", "document.documentElement.lang updates to zh-CN")
  ctx.check(await ctx.exists({ role: "textbox", name: "服务器" }), "translated Server label renders in CJK")
  ctx.check(await ctx.exists({ role: "textbox", name: "Password" }), "missing Password key falls back cleanly to English")
  ctx.check(await ctx.exists({ role: "region", name: "Locale preview" }), "locale preview indicator renders when CLI override is active")
  await ctx.snapshot("02-cli-override-signin")
  await ctx.screenshot("02-cli-override-signin")

  await ctx.press({ role: "link", name: "播放器与应用设置" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/client/player", "translated settings link opens Player shelf")
  await ctx.press({ role: "link", name: "应用程序" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/client/application", "translated Application link opens Application shelf")
  await ctx.find({ role: "combobox", name: "界面语言" })
  ctx.check(await ctx.exists({ role: "switch", name: "Show scrollbars" }), "omitted Show scrollbars key falls back to English in Application settings")
  await ctx.screenshot("03-cli-override-settings")
  report.steps.cliOverride = {
    sourceLabel: cliOverride.body?.sourceLabel,
    locale: cliOverride.body?.locale,
    htmlLang: await htmlLang(ctx),
  }

  writeCliOverride({
    _locale: "zh-CN",
    "signIn.submit": "登录",
    "settings.nav.item.application": "应用程序",
    "settings.application.language.rowTitle": "界面语言（按钮重载）",
  })
  await ctx.press(RELOAD_BUTTON)
  await ctx.find({ role: "combobox", name: "界面语言（按钮重载）" })
  await ctx.screenshot("04-after-button-reload")

  writeCliOverride({
    _locale: "zh-CN",
    "signIn.submit": "登录",
    "settings.nav.item.application": "应用程序",
    "settings.application.language.rowTitle": "界面语言（快捷键重载）",
  })
  await ctx.key("R", { code: "KeyR", keyCode: 82, modifiers: 9 })
  await ctx.find({ role: "combobox", name: "界面语言（快捷键重载）" })
  report.steps.liveReload = {
    buttonReloaded: true,
    shortcutReloaded: true,
  }

  writeCliOverride({
    _locale: "zh-CN",
    "settings.application.language.rowTitle": "占位符检查",
    "settings.application.deleteAccount.confirmPlaceholder": "输入 {{wrong_token}}",
  })
  await ctx.press(RELOAD_BUTTON)
  await ctx.until(
    async () => (await toastText(ctx)).includes("Locale override placeholder warning"),
    "placeholder mismatch warning toast after Reload",
  )
  report.steps.placeholderWarning = true

  writeCliOverride("{ broken json")
  await ctx.press(RELOAD_BUTTON)
  await ctx.until(
    async () => (await toastText(ctx)).includes("Locale override file could not be loaded"),
    "parse error warning toast after Reload",
  )
  await ctx.find(LANGUAGE_COMBO)
  const brokenResponse = await fetchOverrideWithHeaders(ctx)
  ctx.check(brokenResponse.body?.active === true && typeof brokenResponse.body?.parseError === "string", "malformed override reports active with parseError")
  ctx.check((await htmlLang(ctx)) === "en", "malformed override reverts html lang to en")
  await ctx.screenshot("05-malformed-fallback")

  await ctx.relaunch({ localeFile: cliLocalePath })
  await ctx.find({ role: "button", name: "Sign in" }, { timeout: 30000 })
  ctx.check((await htmlLang(ctx)) === "en", "cold launch with malformed override keeps English and does not crash")
  ctx.check(await ctx.exists({ role: "region", name: "Locale preview" }), "cold launch with malformed override keeps preview indicator for reload")
  report.steps.malformedGraceful = {
    parseError: brokenResponse.body?.parseError,
    coldLaunchSurvived: true,
  }

  const fixedDir = path.join(ctx.dataDir, "locales")
  const fixedPath = path.join(fixedDir, "override.json")
  mkdirSync(fixedDir, { recursive: true })
  writeFileSync(
    fixedPath,
    `${JSON.stringify({ _locale: "ja", "signIn.submit": "サインイン" }, null, 2)}\n`,
  )
  ctx.check(!existsSync(path.join(ctx.dataDir, "custom-art", "override.json")), "override file lives in locales/, never custom-art/")

  await ctx.relaunch({ localeFile: null })
  await ctx.find({ role: "button", name: "サインイン" }, { timeout: 30000 })
  const fixedResponse = await fetchOverrideWithHeaders(ctx)
  ctx.check(fixedResponse.body?.active === true && fixedResponse.body?.sourceLabel === "override.json", "fixed dataDir/locales/override.json activates automatically")
  ctx.check(fixedResponse.body?.locale === "ja" && (await htmlLang(ctx)) === "ja", "fixed-path override sets html lang to ja")
  await ctx.screenshot("06-fixed-path-override")

  rmSync(fixedPath, { force: true })
  await ctx.press(RELOAD_BUTTON)
  await ctx.find({ role: "button", name: "Sign in" })
  await ctx.until(async () => !(await ctx.exists({ role: "region", name: "Locale preview" })), "preview badge disappears after removing override file and reloading")
  ctx.check((await htmlLang(ctx)) === "en", "html lang returns to en after override removal")
  await ctx.screenshot("07-override-removed")

  report.steps.fixedPathOverride = {
    sourceLabel: fixedResponse.body?.sourceLabel,
    locale: fixedResponse.body?.locale,
    removedCleanly: true,
  }
  ctx.writeEvidence("i18n-override.json", report)
}
