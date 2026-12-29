import type { UpdateStatus } from "./api"

export interface UpdateNoticeCopy {
  mark: string
  title: string
  detail: string
  action: string
  fraction: number | null
}

const UNITS = ["B", "KB", "MB", "GB"] as const

function formatBytes(value: number) {
  let scaled = Math.max(0, value)
  let unit = 0
  while (scaled >= 1024 && unit < UNITS.length - 1) {
    scaled /= 1024
    unit += 1
  }
  return `${scaled >= 10 || unit === 0 ? scaled.toFixed(0) : scaled.toFixed(1)} ${UNITS[unit]}`
}

export function updateNoticeCopy({ version, installs, progress }: UpdateStatus): UpdateNoticeCopy {
  switch (progress.state) {
    case "none":
    case "ready":
      return {
        mark: installs ? "↑" : "↗",
        title: "Update available",
        detail: `MediaFlick Desktop ${version}`,
        action: installs ? "Install" : "Update",
        fraction: null,
      }
    case "downloading": {
      const { downloaded, total } = progress
      const fraction = total ? Math.min(1, downloaded / total) : 0
      return {
        mark: "↓",
        title: "Downloading update",
        detail: total ? `${formatBytes(downloaded)} of ${formatBytes(total)}` : formatBytes(downloaded),
        action: total ? `${Math.round(fraction * 100)}%` : "Working",
        fraction,
      }
    }
    case "installing":
      return {
        mark: "✓",
        title: "Installing update",
        detail: "MediaFlick Desktop will restart.",
        action: "Ready",
        fraction: 1,
      }
    case "failed":
      return {
        mark: "!",
        title: "Update failed",
        detail: progress.reason === "installer" ? "The installer did not start." : "The download failed.",
        action: "Try again",
        fraction: null,
      }
  }
}
