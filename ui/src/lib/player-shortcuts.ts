import type { PlayerComfort } from "./api"
import { defaultTranslator, type TranslationKey, type Translator } from "./i18n/translate.ts"

export const PLAYER_SHORTCUTS = [
  ["pauseKey", "settings.player.shortcuts.pauseKey"],
  ["muteKey", "settings.player.shortcuts.muteKey"],
  ["fullscreenKey", "settings.player.shortcuts.fullscreenKey"],
  ["seekBackKey", "settings.player.shortcuts.seekBackKey"],
  ["seekForwardKey", "settings.player.shortcuts.seekForwardKey"],
  ["stopKey", "settings.player.shortcuts.stopKey"],
  ["subtitlesKey", "settings.player.shortcuts.subtitlesKey"],
  ["seekBackThirtyKey", "settings.player.shortcuts.seekBackThirtyKey"],
  ["seekForwardThirtyKey", "settings.player.shortcuts.seekForwardThirtyKey"],
] as const satisfies ReadonlyArray<readonly [keyof PlayerComfort, TranslationKey]>

const NAMED_KEYS: Record<string, string> = {
  " ": "SPACE", Enter: "ENTER", Tab: "TAB", Escape: "ESC", Backspace: "BS", Delete: "DEL",
  Insert: "INS", Home: "HOME", End: "END", PageUp: "PGUP", PageDown: "PGDWN",
  ArrowUp: "UP", ArrowDown: "DOWN", ArrowLeft: "LEFT", ArrowRight: "RIGHT",
}
const RESERVED_KEYS = new Set(["SPACE", "LEFT", "RIGHT", "ESC", "TAB", "Alt+F4"])

export function normalizeShortcut(binding: string): string | null {
  if (!binding.trim()) return ""
  if (binding.length > 80) return null
  const parts = binding.trim().split("+")
  let key = parts.pop() ?? ""
  const modifiers = new Set<string>()
  for (const part of parts) {
    const name = ({ctrl:"Ctrl", control:"Ctrl", alt:"Alt", shift:"Shift", meta:"Meta", super:"Meta"} as Record<string, string>)[part.toLowerCase()]
    if (!name) return null
    modifiers.add(name)
  }
  if (/^[a-z0-9]$/i.test(key)) {
    if (/^[A-Z]$/.test(key)) modifiers.add("Shift")
    key = key.toLowerCase()
  } else {
    key = key.toUpperCase()
    if (!Object.values(NAMED_KEYS).includes(key) && !/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return null
  }
  return [...["Ctrl", "Alt", "Shift", "Meta"].filter((name) => modifiers.has(name)), key].join("+")
}

export function shortcutFromEvent(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"> & {code?: string}): string | null {
  const physicalKey = (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) && /^(Key[A-Z]|Digit[0-9])$/.test(event.code ?? "") ? event.code?.replace(/^(Key|Digit)/, "").toLowerCase() : null
  const key = /^[a-z0-9]$/i.test(event.key) ? event.key.toLowerCase() : NAMED_KEYS[event.key] ?? (/^F([1-9]|1[0-9]|2[0-4])$/.test(event.key) ? event.key : physicalKey)
  if (!key) return null
  return [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Meta", key].filter(Boolean).join("+")
}

export function shortcutError(
  comfort: PlayerComfort,
  watchedNext: string | null,
  i18n: Translator = defaultTranslator,
): string | null {
  const keys = PLAYER_SHORTCUTS.map(([key]) => normalizeShortcut(comfort[key]))
  if (keys.some((key) => key === null)) return i18n.t("settings.player.shortcuts.invalid")
  if (keys.some((key) => key && (RESERVED_KEYS.has(key) || key.split("+").at(-1) === "F11"))) {
    return i18n.t("settings.player.shortcuts.reserved")
  }
  const enabled = keys.filter(Boolean)
  if (new Set(enabled).size !== enabled.length) return i18n.t("settings.player.shortcuts.conflict")
  const watched = normalizeShortcut(watchedNext ?? "")
  if (watched === null) return i18n.t("settings.player.shortcuts.invalidWatchedNext")
  if (watched && (enabled.includes(watched) || (RESERVED_KEYS.has(watched) || watched.split("+").at(-1) === "F11"))) {
    return i18n.t("settings.player.shortcuts.conflictWatchedNext")
  }
  return null
}

export function shortcutLabel(binding: string): string {
  const meta = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "⌘" : "Meta"
  return (normalizeShortcut(binding) ?? binding).split("+").map((part) => part.length === 1 ? part.toUpperCase() : ({Meta:meta, SPACE:"Space", UP:"↑", DOWN:"↓", LEFT:"←", RIGHT:"→", ENTER:"Enter", ESC:"Esc", TAB:"Tab", BS:"Backspace", DEL:"Delete", INS:"Insert", HOME:"Home", END:"End", PGUP:"Page Up", PGDWN:"Page Down"} as Record<string, string>)[part] ?? part).join(" + ")
}
