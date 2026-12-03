import { useId, useState } from "react"
import type { PlayerComfort } from "@/lib/api"
import { useT, type TranslationKey } from "@/lib/i18n"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

const scenes = {
  Day: ["#86c5e4", "#f9ead1", "#899ea1", "#496d76", "#acc7c6"],
  Dusk: ["#514f82", "#f3b48e", "#74718d", "#343f5c", "#9585a1"],
  Night: ["#101b34", "#485574", "#34435d", "#15283b", "#425a70"],
} as const

const SCENE_LABELS: Record<keyof typeof scenes, TranslationKey> = {
  Day: "settings.subtitlePreview.sceneDay",
  Dusk: "settings.subtitlePreview.sceneDusk",
  Night: "settings.subtitlePreview.sceneNight",
}

export function SubtitlePreview({ comfort }: { comfort: PlayerComfort }) {
  const t = useT()
  const [scene, setScene] = useState<keyof typeof scenes>("Day")
  const id = useId()
  const [sky, horizon, mountain, foreground, water] = scenes[scene]
  const sampleLines = [
    t("settings.subtitlePreview.sampleLine1"),
    t("settings.subtitlePreview.sampleLine2"),
  ]
  return <figure className="space-y-3" aria-label={t("settings.subtitlePreview.label")}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-sm font-medium">{t("settings.subtitlePreview.label")}</span>
      <ToggleGroup type="single" value={scene} aria-label={t("settings.subtitlePreview.sceneAria")} onValueChange={(value) => {
        if (value === "Day" || value === "Dusk" || value === "Night") setScene(value)
      }}>
        {(Object.keys(scenes) as Array<keyof typeof scenes>).map((name) => (
          <ToggleGroupItem key={name} value={name}>{t(SCENE_LABELS[name])}</ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
    <div className="relative aspect-video overflow-hidden rounded-lg border" style={{ containerType: "inline-size" }}>
      <svg className="absolute inset-0 size-full" viewBox="0 0 800 450" aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-sky`} x2="0" y2="1"><stop stopColor={sky} /><stop offset="1" stopColor={horizon} /></linearGradient>
          <linearGradient id={`${id}-water`} x2="1" y2="1"><stop stopColor={horizon} /><stop offset="1" stopColor={water} /></linearGradient>
        </defs>
        <path fill={`url(#${id}-sky)`} d="M0 0H800V450H0Z" />
        <circle cx="610" cy="108" r="35" fill="#fff3d3" opacity={scene === "Night" ? 0.65 : 0.9} />
        <path fill={mountain} d="M0 260 130 105 235 214 360 90 550 275 685 165 800 260V450H0Z" />
        <path fill={horizon} opacity=".65" d="m97 145 33-40 58 60-56-23-15 21Zm220-10 43-45 62 61-58-28-22 29Z" />
        <path fill={`url(#${id}-water)`} d="M0 278Q220 246 420 278T800 272V450H0Z" />
        <path stroke={horizon} strokeWidth="2" opacity=".5" d="M420 303h240m-315 25h245m-125 34h285m-430 29h260m-110 30h270" />
        <path fill={foreground} d="M0 230 80 270 180 293 95 320 230 354 85 380 0 395Zm800 84-110 25 62 24-147 40 195 47Z" />
      </svg>
      <div className="absolute inset-[7%]">
        <div className="absolute w-full text-center font-sans font-medium text-white" style={{
          top: `${comfort.subtitlePosition}%`,
          transform: `translateY(-${comfort.subtitlePosition}%)`,
          fontSize: `${3.5 * comfort.subtitleSize / 100}cqw`,
          lineHeight: 1.4,
        }}>
          {sampleLines.map((line, index) => <div key={index}><span style={{
            backgroundColor: `rgb(0 0 0 / ${comfort.subtitleBackground}%)`,
            padding: "0.08em 0.25em",
            paintOrder: "stroke fill",
            WebkitTextFillColor: "white",
            WebkitTextStroke: `${comfort.subtitleOutline * 0.16}cqw black`,
          }}>{line}</span></div>)}
        </div>
      </div>
    </div>
    <figcaption className="text-xs text-muted-foreground">{t("settings.subtitlePreview.caption")}</figcaption>
  </figure>
}
