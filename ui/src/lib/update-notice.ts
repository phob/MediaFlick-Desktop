import type { UpdateStatus } from "./api"
import type { Translator } from "./i18n"

export interface UpdateNoticeCopy {
  mark: string
  title: string
  detail: string
  action: string
  fraction: number | null
}

const UNITS = ["B", "KB", "MB", "GB"] as const

function formatBytes(value: number, locale: string) {
  let scaled = Math.max(0, value)
  let unit = 0
  while (scaled >= 1024 && unit < UNITS.length - 1) {
    scaled /= 1024
    unit += 1
  }
  const digits = scaled >= 10 || unit === 0 ? 0 : 1
  return `${scaled.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${UNITS[unit]}`
}

export function updateNoticeCopy({ version, installs, progress }: UpdateStatus, { locale, t }: Translator): UpdateNoticeCopy {
  switch (progress.state) {
    case "none":
    case "ready":
      return {
        mark: installs ? "↑" : "↗",
        title: t("updates.available"),
        detail: `MediaFlick Desktop ${version}`,
        action: installs ? t("updates.install") : t("updates.update"),
        fraction: null,
      }
    case "downloading": {
      const { downloaded, total } = progress
      const fraction = total ? Math.min(1, downloaded / total) : 0
      return {
        mark: "↓",
        title: t("updates.downloading"),
        detail: total ? t("updates.downloadProgress", { downloaded: formatBytes(downloaded, locale), total: formatBytes(total, locale) }) : formatBytes(downloaded, locale),
        action: total ? `${Math.round(fraction * 100)}%` : t("updates.working"),
        fraction,
      }
    }
    case "installing":
      return {
        mark: "✓",
        title: t("updates.installing"),
        detail: t("updates.willRestart"),
        action: t("updates.ready"),
        fraction: 1,
      }
    case "failed":
      return {
        mark: "!",
        title: t("updates.failed"),
        detail: progress.reason === "installer" ? t("updates.installerFailed") : t("updates.downloadFailed"),
        action: t("common.tryAgain"),
        fraction: null,
      }
  }
}
