export const DEFAULT_LOCALE = "en" as const

export const SUPPORTED_LOCALES = [{ code: "en", nativeName: "English" }] as const

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number]["code"]

export function isSupportedLocale(value: string | null | undefined): value is SupportedLocale {
  if (!value) return false
  return SUPPORTED_LOCALES.some((entry) => entry.code === value)
}

export function canonicalizeLocale(tag: string | null | undefined): string | null {
  if (!tag) return null
  const normalized = tag.trim().replaceAll("_", "-")
  if (!normalized || normalized.length > 35) return null
  try {
    const [canonical] = Intl.getCanonicalLocales(normalized)
    return canonical ?? null
  } catch {
    return null
  }
}

export function resolveLocale(input: {
  overrideActive?: boolean
  overrideLocale?: string | null
  savedLanguage?: string | null
}): string {
  if (input.overrideActive) {
    const override = canonicalizeLocale(input.overrideLocale)
    if (override) return override
  }
  if (isSupportedLocale(input.savedLanguage)) return input.savedLanguage
  return DEFAULT_LOCALE
}
