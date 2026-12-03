import type { SyncFailure } from "@/lib/api"
import { defaultTranslator, type TranslationKey, type Translator } from "./i18n/translate.ts"

const SYNC_FAILURE_KEYS: Record<SyncFailure, { title: TranslationKey; detail: TranslationKey }> = {
  unreachable: {
    title: "sync.failure.unreachable.title",
    detail: "sync.failure.unreachable.detail",
  },
  server: {
    title: "sync.failure.server.title",
    detail: "sync.failure.server.detail",
  },
  storage: {
    title: "sync.failure.storage.title",
    detail: "sync.failure.storage.detail",
  },
}

export function syncFailureCopy(reason: SyncFailure, i18n: Translator = defaultTranslator) {
  const keys = SYNC_FAILURE_KEYS[reason]
  return {
    title: i18n.t(keys.title),
    detail: i18n.t(keys.detail),
  }
}
