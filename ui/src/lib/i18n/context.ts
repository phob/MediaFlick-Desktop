import type { QueryClient } from "@tanstack/react-query"
import { createContext, useContext } from "react"
import { api } from "../api.ts"
import { queryKeys } from "../query-client.ts"
import { defaultTranslator, type Translator } from "./translate.ts"

export interface I18nContextValue extends Translator {
  readonly overrideActive: boolean
  readonly overrideSource: string | null
  readonly overrideError: string | null
  readonly reloadingOverride: boolean
  reloadOverride(): Promise<void>
}

const DEFAULT_CONTEXT: I18nContextValue = {
  locale: defaultTranslator.locale,
  t: (key, params) => defaultTranslator.t(key, params),
  tPlural: (key, count, params) => defaultTranslator.tPlural(key, count, params),
  overrideActive: false,
  overrideSource: null,
  overrideError: null,
  reloadingOverride: false,
  reloadOverride: async () => {},
}

export const I18nContext = createContext<I18nContextValue>(DEFAULT_CONTEXT)

export function useI18n(): I18nContextValue {
  return useContext(I18nContext)
}

export function useT(): Translator["t"] {
  return useContext(I18nContext).t
}

export async function primeLocaleOverride(client: QueryClient): Promise<void> {
  try {
    const override = await api.i18n.override()
    client.setQueryData(queryKeys.i18nOverride, override)
  } catch {
    return
  }
}
