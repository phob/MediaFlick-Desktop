import type { TranslationKey } from "../lib/i18n/translate.ts"
import type { LayerKind, ReaderCommand } from "./model"

type Chord = string

export type MouseChord = "Click" | "RightClick"

interface Binding {
  chords: readonly Chord[]
  command: ReaderCommand
  labelKey: TranslationKey
  repeat?: true
  flow?: "paginated" | "scrolled"
  reflowable?: true
}

const BACK: Binding = {
  chords: ["Escape", "Backspace", "BrowserBack", "Alt+ArrowLeft"],
  command: { kind: "back" },
  labelKey: "reader.keys.action.closePanel",
}

const LIST: readonly Binding[] = [
  { chords: ["ArrowUp"], command: { kind: "move", to: "previous" }, labelKey: "reader.keys.action.previousEntry", repeat: true },
  { chords: ["ArrowDown"], command: { kind: "move", to: "next" }, labelKey: "reader.keys.action.nextEntry", repeat: true },
  { chords: ["PageUp"], command: { kind: "move", to: "previousTen" }, labelKey: "reader.keys.action.tenUp", repeat: true },
  { chords: ["PageDown"], command: { kind: "move", to: "nextTen" }, labelKey: "reader.keys.action.tenDown", repeat: true },
  { chords: ["Home"], command: { kind: "move", to: "first" }, labelKey: "reader.keys.action.firstEntry" },
  { chords: ["End"], command: { kind: "move", to: "last" }, labelKey: "reader.keys.action.lastEntry" },
]

const KEYMAP: Readonly<Record<LayerKind, readonly Binding[]>> = {
  reading: [
    { chords: ["ArrowRight"], command: { kind: "turn", to: "right" }, labelKey: "reader.keys.action.pageRight", repeat: true },
    { chords: ["ArrowLeft"], command: { kind: "turn", to: "left" }, labelKey: "reader.keys.action.pageLeft", repeat: true },
    { chords: ["PageDown", "Space", "Click"], command: { kind: "turn", to: "next" }, labelKey: "reader.keys.action.nextPage", repeat: true },
    { chords: ["PageUp", "Shift+Space", "RightClick"], command: { kind: "turn", to: "prev" }, labelKey: "reader.keys.action.previousPage", repeat: true },
    { chords: ["ArrowDown"], command: { kind: "turn", to: "next" }, labelKey: "reader.keys.action.nextPage", repeat: true, flow: "paginated" },
    { chords: ["ArrowUp"], command: { kind: "turn", to: "prev" }, labelKey: "reader.keys.action.previousPage", repeat: true, flow: "paginated" },
    { chords: ["ArrowDown"], command: { kind: "scroll", by: 1 }, labelKey: "reader.keys.action.scrollDown", repeat: true, flow: "scrolled" },
    { chords: ["ArrowUp"], command: { kind: "scroll", by: -1 }, labelKey: "reader.keys.action.scrollUp", repeat: true, flow: "scrolled" },
    { chords: ["MediaTrackNext", "]", "MediaFastForward"], command: { kind: "section", to: "next" }, labelKey: "reader.menu.nextChapter" },
    { chords: ["MediaTrackPrevious", "[", "MediaRewind"], command: { kind: "section", to: "prev" }, labelKey: "reader.menu.previousChapter" },
    { chords: ["Home"], command: { kind: "edge", to: "start" }, labelKey: "reader.keys.action.startOfBook" },
    { chords: ["End"], command: { kind: "edge", to: "end" }, labelKey: "reader.keys.action.endOfBook" },
    { chords: ["b"], command: { kind: "return" }, labelKey: "reader.menu.returnJump" },
    { chords: ["+", "="], command: { kind: "font", step: 1 }, labelKey: "reader.keys.action.largerText", reflowable: true },
    { chords: ["-"], command: { kind: "font", step: -1 }, labelKey: "reader.keys.action.smallerText", reflowable: true },
    { chords: ["Enter", "ContextMenu", "m"], command: { kind: "open", layer: "menu" }, labelKey: "reader.menu" },
    { chords: ["t"], command: { kind: "open", layer: "toc" }, labelKey: "reader.menu.contents" },
    { chords: ["g"], command: { kind: "open", layer: "goto" }, labelKey: "reader.menu.goto" },
    { chords: ["a"], command: { kind: "open", layer: "settings" }, labelKey: "settings.nav.item.appearance" },
    { chords: ["?"], command: { kind: "open", layer: "keys" }, labelKey: "reader.menu.keys" },
    { ...BACK, labelKey: "reader.menu.closeBook" },
  ],
  menu: [
    { chords: ["ArrowUp"], command: { kind: "move", to: "previous" }, labelKey: "reader.keys.action.previousEntry", repeat: true },
    { chords: ["ArrowDown"], command: { kind: "move", to: "next" }, labelKey: "reader.keys.action.nextEntry", repeat: true },
    { ...BACK, chords: [...BACK.chords, "ContextMenu"], labelKey: "reader.keys.action.backToBook" },
  ],
  toc: [...LIST, BACK],
  goto: [{ chords: ["Enter"], command: { kind: "confirm" }, labelKey: "reader.goto.submit" }, BACK],
  settings: [
    { chords: ["ArrowUp"], command: { kind: "move", to: "previous" }, labelKey: "reader.keys.action.previousSetting", repeat: true },
    { chords: ["ArrowDown"], command: { kind: "move", to: "next" }, labelKey: "reader.keys.action.nextSetting", repeat: true },
    { chords: ["ArrowLeft"], command: { kind: "adjust", by: -1 }, labelKey: "reader.keys.action.smallerOrPrevious", repeat: true },
    { chords: ["ArrowRight"], command: { kind: "adjust", by: 1 }, labelKey: "reader.keys.action.largerOrNext", repeat: true },
    BACK,
  ],
  keys: [...LIST, BACK],
}

export interface KeyContext {
  flow: "paginated" | "scrolled"
  reflowable: boolean
}

function chordOf(event: KeyboardEvent): Chord {
  const key = event.key === " " ? "Space" : event.key
  const shifted = event.shiftKey && key.length > 1 ? "Shift+" : ""
  return `${event.ctrlKey ? "Ctrl+" : ""}${event.altKey ? "Alt+" : ""}${event.metaKey ? "Meta+" : ""}${shifted}${key}`
}

function applies(binding: Binding, context: KeyContext) {
  return (
    (!binding.flow || binding.flow === (context.reflowable ? context.flow : "paginated")) &&
    (!binding.reflowable || context.reflowable)
  )
}

export function commandFor(layer: LayerKind, event: KeyboardEvent, context: KeyContext): ReaderCommand | null {
  if (event.isComposing) return null
  const chord = chordOf(event)
  const binding = KEYMAP[layer].find((candidate) => candidate.chords.includes(chord) && applies(candidate, context))
  if (!binding || (event.repeat && !binding.repeat)) return null
  return binding.command
}

export function commandForMouse(layer: LayerKind, chord: MouseChord, context: KeyContext): ReaderCommand | null {
  return KEYMAP[layer].find((binding) => binding.chords.includes(chord) && applies(binding, context))?.command ?? null
}

export function bindingsFor(layer: LayerKind, context: KeyContext) {
  return KEYMAP[layer].filter((binding) => applies(binding, context))
}
