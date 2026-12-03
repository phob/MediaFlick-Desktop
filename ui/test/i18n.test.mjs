import assert from "node:assert/strict"
import test from "node:test"
import { canonicalizeLocale, isSupportedLocale, resolveLocale } from "../src/lib/i18n/locales.ts"
import {
  createTranslator,
  extractPlaceholders,
  interpolate,
  validateOverrideEntries,
} from "../src/lib/i18n/translate.ts"

test("canonicalizeLocale normalizes valid BCP-47 tags and rejects invalid ones", () => {
  assert.equal(canonicalizeLocale("en"), "en")
  assert.equal(canonicalizeLocale("zh_cn"), "zh-CN")
  assert.equal(canonicalizeLocale("  zh-Hans-CN "), "zh-Hans-CN")
  assert.equal(canonicalizeLocale(""), null)
  assert.equal(canonicalizeLocale("   "), null)
  assert.equal(canonicalizeLocale("not a locale!!!"), null)
  assert.equal(canonicalizeLocale(null), null)
})

test("resolveLocale prioritizes active override locale over saved language and default", () => {
  assert.equal(isSupportedLocale("en"), true)
  assert.equal(isSupportedLocale("fr"), false)
  assert.equal(
    resolveLocale({ overrideActive: true, overrideLocale: "zh-CN", savedLanguage: "en" }),
    "zh-CN",
  )
  assert.equal(
    resolveLocale({ overrideActive: false, overrideLocale: "zh-CN", savedLanguage: "en" }),
    "en",
  )
  assert.equal(
    resolveLocale({ overrideActive: true, overrideLocale: "bad!!!", savedLanguage: null }),
    "en",
  )
  assert.equal(resolveLocale({}), "en")
})

test("interpolate replaces repeated placeholders, keeps 0, leaves missing params, and is single-pass", () => {
  assert.equal(interpolate("{{a}} + {{a}} = {{b}}", { a: 2, b: 4 }), "2 + 2 = 4")
  assert.equal(interpolate("Count: {{count}}", { count: 0 }), "Count: 0")
  assert.equal(interpolate("Hello {{name}}", {}), "Hello {{name}}")
  assert.equal(
    interpolate("{{first}} and {{second}}", { first: "{{second}}", second: "real" }),
    "{{second}} and real",
  )
})

test("extractPlaceholders detects valid names and malformed braces", () => {
  assert.deepEqual(extractPlaceholders("{{b}} then {{a}} then {{b}}"), {
    placeholders: ["a", "b"],
    malformed: false,
  })
  assert.equal(extractPlaceholders("Broken {{count").malformed, true)
  assert.equal(extractPlaceholders("Broken count}}").malformed, true)
  assert.equal(extractPlaceholders("Broken {{}}").malformed, true)
  assert.equal(extractPlaceholders("Broken {{bad name}}").malformed, true)
})

test("createTranslator falls back per-key on missing, empty, or non-string override values", () => {
  const broken = Object.assign(Object.create(null), {
    "i18n.preview.reload": "重新加载",
    "i18n.preview.label": "",
    "settings.application.language.rowTitle": 123,
  })
  const translator = createTranslator("zh-CN", broken)
  assert.equal(translator.t("i18n.preview.reload"), "重新加载")
  assert.equal(translator.t("i18n.preview.label"), "Locale preview")
  assert.equal(translator.t("settings.application.language.rowTitle"), "Display language")
  assert.equal(translator.t("settings.application.language.systemDefault"), "System / Default (English)")
})

test("tPlural uses Intl.PluralRules for en and zh-CN and uses English rules when falling back", () => {
  const en = createTranslator("en", null)
  assert.equal(en.tPlural("common.itemCount", 0), "0 items")
  assert.equal(en.tPlural("common.itemCount", 1), "1 item")
  assert.equal(en.tPlural("common.itemCount", 2), "2 items")

  const zh = createTranslator("zh-CN", {
    "common.itemCount_other": "{{count}} 项",
  })
  assert.equal(zh.tPlural("common.itemCount", 0), "0 项")
  assert.equal(zh.tPlural("common.itemCount", 1), "1 项")
  assert.equal(zh.tPlural("common.itemCount", 5), "5 项")

  const zhFallback = createTranslator("zh-CN", {})
  assert.equal(zhFallback.tPlural("common.itemCount", 1), "1 item")
  assert.equal(zhFallback.tPlural("common.itemCount", 2), "2 items")
})

test("validateOverrideEntries catches unknown, missing, and malformed placeholders while allowing reordered ones", () => {
  const base = {
    greeting: "Hello {{first}} {{second}}",
    count_one: "{{count}} item",
    count_other: "{{count}} items",
  }
  const clean = validateOverrideEntries(
    {
      greeting: "{{second}} {{first}} 你好",
      count_other: "{{count}} 项",
      count_few: "{{count}} items (few)",
    },
    base,
  )
  assert.deepEqual(clean, { malformed: [], mismatches: [] })

  const broken = validateOverrideEntries(
    {
      greeting: "Hello {{first}} {{typo}}",
      count_other: "Unclosed {{count",
    },
    base,
  )
  assert.deepEqual(broken.malformed, ["count_other"])
  assert.equal(broken.mismatches.length, 2)
  assert.deepEqual(broken.mismatches[0], {
    key: "greeting",
    expected: ["first", "second"],
    actual: ["first", "typo"],
  })
})
