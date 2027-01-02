import type { CompanionFeature, CompanionStatus } from "./api"
import { useI18n } from "./i18n"
import { useCompanion, useCompanionUpdate } from "./integration-queries"
import { useStatus } from "./session-queries"

export const COMPANION_GUIDE_URL = "https://flick.media/companion/"

export function companionMissing(status: CompanionStatus | undefined) {
  return Boolean(status?.checked && !status.available && status.error === null && !status.serverTooOld)
}

export function useCompanionCapabilities() {
  const companion = useCompanion()
  const capabilities = companion.data?.compatible ? companion.data.info?.capabilities ?? [] : []
  return {
    isPending: companion.isPending,
    isLoading: companion.isLoading,
    has: (feature: CompanionFeature) => capabilities.includes(feature),
  }
}

export function useNeedsCompanion(feature: CompanionFeature) {
  const { t } = useI18n()
  const { data: companion } = useCompanion()
  const state = companion?.features.find((entry) => entry.feature === feature)?.state
  if (state?.kind !== "needsCompanion" || !companion?.info) return null
  return t("companion.needsVersion", { version: state.version, installed: companion.info.pluginVersion })
}

export function useWithheldFromAccount(feature: CompanionFeature) {
  const { data: companion } = useCompanion()
  return companion?.features.some((entry) => entry.feature === feature && entry.state.kind === "notForAccount") ?? false
}

export function useCompanionNotice() {
  const { t } = useI18n()
  const administrator = useStatus().data?.administrator
  const { data: companion } = useCompanion()
  const { data: update } = useCompanionUpdate(companion?.info?.pluginVersion)
  if (companion?.tooOld) {
    return administrator ? t("settings.companion.version.tooOldAdmin") : t("settings.companion.version.tooOldUser")
  }
  if (!companion?.available || update?.state !== "available") return null
  return administrator
    ? t("settings.companion.version.updateAdmin", { version: update.version })
    : t("settings.companion.version.updateUser", { version: update.version })
}
