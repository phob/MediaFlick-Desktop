import { useState } from "react"
import { Keyboard, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import { shortcutFromEvent, shortcutLabel } from "@/lib/player-shortcuts"

export function ShortcutRecorder({ id, label, value, onChange, disabled = false }: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
}) {
  const { locale, t } = useI18n()
  const [recording, setRecording] = useState(false)
  const [messageKey, setMessageKey] = useState<TranslationKey | null>(null)
  return <div className="w-64 max-w-full min-w-0 space-y-2" data-shortcut-recorder>
    <div className="flex items-center gap-2">
      <Button id={id} type="button" variant="outline" className="min-w-0 flex-1 shrink justify-start aria-pressed:border-primary aria-pressed:bg-primary/10" aria-label={label} aria-describedby={`${id}-capture-help`} aria-pressed={recording} disabled={disabled} title={value ? shortcutLabel(value) : t("settings.shortcutRecorder.disabled")}
        onClick={() => { setRecording(true); setMessageKey("settings.shortcutRecorder.recordingHint") }}
        onBlur={() => { setRecording(false); setMessageKey(null) }}
        onKeyDown={(event) => {
          if (!recording) return
          event.stopPropagation()
          if (event.key === "Tab") { setRecording(false); setMessageKey(null); return }
          event.preventDefault()
          if (event.key === "Escape") { setRecording(false); setMessageKey("settings.shortcutRecorder.cancelled"); return }
          if (event.repeat || event.nativeEvent.isComposing) return
          if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return
          const binding = shortcutFromEvent(event)
          if (!binding) { setMessageKey("settings.shortcutRecorder.trySupported"); return }
          if (binding === "Alt+F4") { setMessageKey("settings.shortcutRecorder.altF4Reserved"); return }
          onChange(binding)
          setRecording(false)
          setMessageKey("settings.shortcutRecorder.recorded")
        }}>
        <Keyboard className="size-4 text-muted-foreground" />
        {recording ? <span className="truncate">{t("settings.shortcutRecorder.pressCombination")}</span> : value ? <kbd className="truncate font-mono text-sm">{shortcutLabel(value)}</kbd> : t("settings.shortcutRecorder.disabled")}
      </Button>
      <Button type="button" variant="ghost" size="icon" aria-label={t("settings.shortcutRecorder.clearAria", { label: label.toLocaleLowerCase(locale) })} disabled={disabled || !value} onClick={() => { setRecording(false); setMessageKey(null); onChange("") }}><X /></Button>
    </div>
    <p id={`${id}-capture-help`} role="status" className="min-h-[2lh] text-xs text-muted-foreground">{t(messageKey ?? "settings.shortcutRecorder.idleHint")}</p>
  </div>
}
