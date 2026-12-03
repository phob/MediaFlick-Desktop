import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu"
import type { PlayerCommand } from "@/lib/api"
import { useI18n, type TranslationKey } from "@/lib/i18n"

export interface PlaybackTuning {
  audioDelay: string
  subtitleDelay: string
  subtitleScale: string
  videoFit: "fit" | "fill"
  videoAspect: "source" | "4:3" | "16:9" | "21:9"
  toneMapping: "auto" | "clip" | "mobius" | "reinhard" | "hable" | "bt.2390"
  deinterlace: boolean
}

function isVideoFit(value: string): value is PlaybackTuning["videoFit"] {
  return value === "fit" || value === "fill"
}

function isVideoAspect(value: string): value is PlaybackTuning["videoAspect"] {
  return value === "source" || value === "4:3" || value === "16:9" || value === "21:9"
}

function isToneMapping(value: string): value is PlaybackTuning["toneMapping"] {
  return ["auto", "clip", "mobius", "reinhard", "hable", "bt.2390"].includes(value)
}

const DELAYS = ["-2", "-1", "-0.5", "0", "0.5", "1", "2"]

function signedSeconds(value: string) {
  return `${Number(value) >= 0 ? "+" : ""}${value}s`
}

function DelaySubmenu({ label, value, onValueChange }: {
  label: string
  value: string
  onValueChange: (value: string) => void
}) {
  const { t } = useI18n()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup value={value} onValueChange={onValueChange}>
          {DELAYS.map((delay) => (
            <DropdownMenuRadioItem key={delay} value={delay}>
              {Number(delay) === 0 ? t("player.tuning.noDelay") : signedSeconds(delay)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

const SUBTITLE_SCALES: ReadonlyArray<readonly [string, TranslationKey]> = [
  ["0.75", "player.tuning.sizeSmall"],
  ["1", "player.tuning.sizeNormal"],
  ["1.25", "player.tuning.sizeLarge"],
  ["1.5", "player.tuning.sizeExtraLarge"],
]

const TONE_MAPPINGS: ReadonlyArray<readonly [PlaybackTuning["toneMapping"], TranslationKey]> = [
  ["auto", "player.tuning.toneAuto"],
  ["bt.2390", "player.tuning.toneBt2390"],
  ["mobius", "player.tuning.toneMobius"],
  ["reinhard", "player.tuning.toneReinhard"],
  ["hable", "player.tuning.toneHable"],
  ["clip", "player.tuning.toneClip"],
]

export function TuningMenu({
  tuning,
  onChange,
}: {
  tuning: PlaybackTuning
  onChange: (patch: Partial<PlaybackTuning>, command: PlayerCommand, feedback: string) => void
}) {
  const { t } = useI18n()
  return (
    <>
      <DelaySubmenu
        label={t("player.tuning.audioDelay")}
        value={tuning.audioDelay}
        onValueChange={(value) => onChange(
          { audioDelay: value },
          { command: "set-audio-delay", delaySeconds: Number(value) },
          t("player.tuning.audioDelayFeedback", { delay: signedSeconds(value) }),
        )}
      />
      <DelaySubmenu
        label={t("player.tuning.subtitleDelay")}
        value={tuning.subtitleDelay}
        onValueChange={(value) => onChange(
          { subtitleDelay: value },
          { command: "set-subtitle-delay", delaySeconds: Number(value) },
          t("player.tuning.subtitleDelayFeedback", { delay: signedSeconds(value) }),
        )}
      />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>{t("player.tuning.subtitleSize")}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuRadioGroup
            value={tuning.subtitleScale}
            onValueChange={(value) =>
              onChange(
                { subtitleScale: value },
                { command: "set-subtitle-scale", scale: Number(value) },
                t("player.tuning.subtitleSizeFeedback", { percent: Math.round(Number(value) * 100) }),
              )
            }
          >
            {SUBTITLE_SCALES.map(([value, key]) => (
              <DropdownMenuRadioItem key={value} value={value}>
                {t(key)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>{t("player.tuning.videoFit")}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuRadioGroup
            value={tuning.videoFit}
            onValueChange={(value) => {
              if (!isVideoFit(value)) return
              onChange(
                { videoFit: value },
                { command: "set-video-fit", fit: value },
                value === "fill" ? t("player.tuning.videoFitFillFeedback") : t("player.tuning.videoFitFitFeedback"),
              )
            }}
          >
            <DropdownMenuRadioItem value="fit">{t("player.tuning.videoFitFit")}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="fill">{t("player.tuning.videoFitFill")}</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>{t("player.tuning.aspectRatio")}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuRadioGroup
            value={tuning.videoAspect}
            onValueChange={(value) => {
              if (!isVideoAspect(value)) return
              onChange(
                { videoAspect: value },
                { command: "set-video-aspect", aspect: value },
                value === "source"
                  ? t("player.tuning.aspectSourceFeedback")
                  : t("player.tuning.aspectFeedback", { aspect: value }),
              )
            }}
          >
            <DropdownMenuRadioItem value="source">{t("player.tuning.aspectFromSource")}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="4:3">4:3</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="16:9">16:9</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="21:9">21:9</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>{t("player.tuning.hdrToneMapping")}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuRadioGroup
            value={tuning.toneMapping}
            onValueChange={(value) => {
              if (!isToneMapping(value)) return
              onChange(
                { toneMapping: value },
                { command: "set-tone-mapping", mode: value },
                t("player.tuning.toneMappingFeedback", { mode: value }),
              )
            }}
          >
            {TONE_MAPPINGS.map(([value, key]) => (
              <DropdownMenuRadioItem key={value} value={value}>
                {t(key)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem
        onSelect={() =>
          onChange(
            { deinterlace: !tuning.deinterlace },
            { command: "set-deinterlace", enabled: !tuning.deinterlace },
            tuning.deinterlace ? t("player.tuning.deinterlacingOff") : t("player.tuning.deinterlacingOn"),
          )
        }
      >
        {t("player.tuning.deinterlacing")}
        <span className="ml-auto text-xs text-muted-foreground">
          {tuning.deinterlace ? t("common.on") : t("common.off")}
        </span>
      </DropdownMenuItem>
    </>
  )
}
