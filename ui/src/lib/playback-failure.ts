import { toast } from "sonner"
import type * as Wire from "./api/wire.gen.ts"
import type { TranslationKey, Translator } from "./i18n/translate.ts"

const TOAST_ID = "playback-failure"

const MESSAGES: Readonly<Partial<Record<string, TranslationKey>>> = {
  playback_failed: "playback.failed",
  player_busy: "playback.playerBusy",
  player_crashed: "playback.playerCrashed",
  player_unavailable: "playback.playerUnavailable",
} satisfies Record<Wire.PlaybackErrorCode, TranslationKey>

export function showPlaybackFailure({ code, detail }: Wire.PlaybackFailure, i18n: Translator, copied = false) {
  const { t } = i18n
  const message = t(MESSAGES[code] ?? "playback.failed")
  toast.error(message, {
    id: TOAST_ID,
    description: detail,
    duration: Infinity,
    cancel: { label: t("common.close"), onClick: dismissPlaybackFailure },
    action: detail
      ? {
          label: copied ? t("common.copied") : t("common.copy"),
          onClick: (event) => {
            event.preventDefault()
            navigator.clipboard.writeText(`${message}\n${detail}`).then(
              () => showPlaybackFailure({ code, detail }, i18n, true),
              () => toast.error(t("common.unexpectedError")),
            )
          },
        }
      : undefined,
  })
}

export function dismissPlaybackFailure() {
  toast.dismiss(TOAST_ID)
}
