import enCatalog from "../../locales/en.json" with { type: "json" }
import { canonicalizeLocale, DEFAULT_LOCALE } from "./locales.ts"

type RawCatalog = typeof enCatalog
export type TranslationKey = Exclude<keyof RawCatalog, "_locale">
type PluralKey = {
  [K in TranslationKey]: K extends `${infer Base}_other` ? Base : never
}[TranslationKey]
type TranslationParams = Readonly<Record<string, string | number>>
type OverrideEntries = Readonly<Record<string, string>>

interface PlaceholderMismatch {
  key: string
  expected: readonly string[]
  actual: readonly string[]
}

export interface OverrideValidation {
  malformed: readonly string[]
  mismatches: readonly PlaceholderMismatch[]
}

export interface Translator {
  readonly locale: string
  t(key: TranslationKey, params?: TranslationParams): string
  tPlural(key: PluralKey, count: number, params?: TranslationParams): string
}

const VALID_PLACEHOLDER = /\{\{([A-Za-z0-9_]+)\}\}/g
const PLURAL_SUFFIX = /_(?:zero|one|two|few|many|other)$/
const EN_STRINGS: Readonly<Record<string, string>> = enCatalog

export function extractPlaceholders(template: string): { placeholders: string[]; malformed: boolean } {
  const names = new Set<string>()
  const stripped = template.replace(VALID_PLACEHOLDER, (_, name: string) => {
    names.add(name)
    return ""
  })
  const malformed = stripped.includes("{{") || stripped.includes("}}")
  return { placeholders: [...names].sort(), malformed }
}

export function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template
  return template.replace(VALID_PLACEHOLDER, (match, name: string) => {
    if (!Object.hasOwn(params, name)) return match
    const value = params[name]
    return value === undefined || value === null ? match : String(value)
  })
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function referenceTemplate(key: string, baseCatalog: Readonly<Record<string, string>>): string | undefined {
  if (Object.hasOwn(baseCatalog, key)) return baseCatalog[key]
  if (PLURAL_SUFFIX.test(key)) {
    const otherKey = key.replace(PLURAL_SUFFIX, "_other")
    if (Object.hasOwn(baseCatalog, otherKey)) return baseCatalog[otherKey]
  }
  return undefined
}

export function validateOverrideEntries(
  entries: OverrideEntries,
  baseCatalog: Readonly<Record<string, string>> = EN_STRINGS,
): OverrideValidation {
  const malformed: string[] = []
  const mismatches: PlaceholderMismatch[] = []
  for (const [key, value] of Object.entries(entries)) {
    if (typeof value !== "string" || value.length === 0) continue
    const actual = extractPlaceholders(value)
    if (actual.malformed) malformed.push(key)
    const reference = referenceTemplate(key, baseCatalog)
    if (reference === undefined) continue
    const expected = extractPlaceholders(reference)
    if (actual.malformed || !sameStringList(expected.placeholders, actual.placeholders)) {
      mismatches.push({ key, expected: expected.placeholders, actual: actual.placeholders })
    }
  }
  return { malformed, mismatches }
}

function nonEmptyOverride(overrides: OverrideEntries | null | undefined, key: string): string | null {
  if (!overrides || !Object.hasOwn(overrides, key)) return null
  const value = overrides[key]
  return typeof value === "string" && value.length > 0 ? value : null
}

function englishPluralTemplate(key: PluralKey, category: Intl.LDMLPluralRule): string {
  const exactKey = `${key}_${category}`
  if (Object.hasOwn(EN_STRINGS, exactKey)) return EN_STRINGS[exactKey]
  return EN_STRINGS[`${key}_other`]
}

export function createTranslator(locale: string, overrides?: OverrideEntries | null): Translator {
  const resolvedLocale = canonicalizeLocale(locale) ?? DEFAULT_LOCALE
  const localePluralRules = new Intl.PluralRules(resolvedLocale)
  const englishPluralRules = new Intl.PluralRules(DEFAULT_LOCALE)

  return {
    locale: resolvedLocale,
    t(key, params) {
      const template = nonEmptyOverride(overrides, key) ?? enCatalog[key]
      return interpolate(template, params)
    },
    tPlural(key, count, params) {
      const category = localePluralRules.select(count)
      const overrideTemplate =
        nonEmptyOverride(overrides, `${key}_${category}`) ??
        (category !== "other" ? nonEmptyOverride(overrides, `${key}_other`) : null)
      const template = overrideTemplate ?? englishPluralTemplate(key, englishPluralRules.select(count))
      return interpolate(template, { count, ...params })
    },
  }
}

export const defaultTranslator: Translator = createTranslator(DEFAULT_LOCALE, null)
