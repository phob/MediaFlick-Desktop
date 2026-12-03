import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Slider } from "@/components/ui/slider"
import type { ReaderAppearance } from "@/lib/api"
import { useI18n, type TranslationKey, type Translator } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import { FONT_SIZE } from "./appearance"
import { bindingsFor, type KeyContext } from "./keys"
import type { MenuEntry, ReaderCommand, ReaderLayer } from "./model"
import type { JumpTarget, ReadingPosition, TocEntry } from "./open-book"

type Move = Extract<ReaderCommand, { kind: "move" }>["to"]

export interface PanelControl {
  move(to: Move): void
  confirm(): void
  adjust(by: -1 | 1): void
}

const ROW = "[data-reader-row]"

function moveFocus(container: HTMLElement | null, to: Move) {
  const rows = [...(container?.querySelectorAll<HTMLElement>(ROW) ?? [])]
  if (!rows.length) return
  const current = rows.findIndex((row) => row.contains(document.activeElement))
  const step = { previous: -1, next: 1, previousTen: -10, nextTen: 10, first: -Infinity, last: Infinity }[to]
  const index = Math.min(rows.length - 1, Math.max(0, (current < 0 ? 0 : current) + step))
  focusRow(rows[index])
}

function focusTarget(row: HTMLElement | undefined) {
  return (
    row?.querySelector<HTMLElement>('[role="slider"], [role="radio"][data-state="checked"], [role="radio"]') ?? row
  )
}

function focusRow(row: HTMLElement | undefined): boolean {
  const target = focusTarget(row)
  if (!target || target.style.display === "none") return false
  target.focus()
  row?.scrollIntoView({ block: "nearest" })
  return document.activeElement === target
}

interface PanelsProps {
  layer: ReaderLayer
  control: Ref<PanelControl | null>
  layout: "reflowable" | "fixed"
  toc: readonly TocEntry[]
  position: ReadingPosition | null
  appearance: ReaderAppearance
  keyContext: KeyContext
  run(command: ReaderCommand): void
  jump(target: JumpTarget): void
  changeAppearance(next: ReaderAppearance): void
  leave(): void
}

const TITLE_KEYS: Record<Exclude<ReaderLayer["kind"], "reading">, TranslationKey> = {
  menu: "reader.panel.menu",
  toc: "reader.panel.toc",
  goto: "reader.panel.goto",
  settings: "reader.panel.settings",
  keys: "reader.panel.keys",
}

export function ReaderPanels(props: PanelsProps) {
  const { t } = useI18n()
  const { layer } = props
  const body = useRef<HTMLDivElement>(null)
  const goTo = useRef<{ confirm(): void } | null>(null)
  const settings = useRef<{ adjust(by: -1 | 1): void } | null>(null)
  useImperativeHandle(
    props.control,
    () => ({
      move: (to) => moveFocus(body.current, to),
      confirm: () => goTo.current?.confirm(),
      adjust: (by) => settings.current?.adjust(by),
    }),
    [],
  )
  return (
    <Sheet open={layer.kind !== "reading"} onOpenChange={(open) => !open && props.run({ kind: "back" })}>
      <SheetContent
        side="left"
        className="w-full gap-0 sm:max-w-md"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        data-reader-panel={layer.kind}
      >
        {layer.kind !== "reading" && (
          <SheetHeader>
            <SheetTitle>{t(TITLE_KEYS[layer.kind])}</SheetTitle>
            <SheetDescription className="sr-only">{t("reader.panel.description")}</SheetDescription>
          </SheetHeader>
        )}
        <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          {layer.kind === "menu" && <Menu {...props} focus={layer.focus} />}
          {layer.kind === "toc" && <Contents {...props} />}
          {layer.kind === "goto" && <GoTo {...props} control={goTo} />}
          {layer.kind === "settings" && <Settings {...props} control={settings} />}
          {layer.kind === "keys" && <Keys {...props} />}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function useInitialFocus<T extends HTMLElement = HTMLDivElement>(entry: string | null) {
  const list = useRef<T>(null)
  useEffect(() => {
    const container = list.current
    if (!container) return
    const initialRow = () => {
      const rows = [...container.querySelectorAll<HTMLElement>(ROW)]
      return rows.find((row) => row.dataset.readerEntry === entry) ?? rows[0]
    }
    const focusInitial = () => focusRow(initialRow())
    if (focusInitial()) return
    const observer = new MutationObserver(() => {
      if (container.contains(document.activeElement) || focusInitial()) observer.disconnect()
    })
    observer.observe(initialRow() ?? container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["style"],
    })
    return () => observer.disconnect()
  }, [entry])
  return list
}

function Row({ entry, children, className, onSelect }: { entry: string; children: ReactNode; className?: string; onSelect(): void }) {
  return (
    <Button
      variant="ghost"
      data-reader-row
      data-reader-entry={entry}
      className={cn("h-auto min-h-11 w-full justify-start text-left whitespace-normal", className)}
      onClick={onSelect}
    >
      {children}
    </Button>
  )
}

function Menu({ focus, run, position, layout, leave }: PanelsProps & { focus: MenuEntry }) {
  const { t } = useI18n()
  const list = useInitialFocus<HTMLElement>(focus)
  const open = (panel: Exclude<MenuEntry, "close">) => run({ kind: "open", layer: panel })
  const back = (command: ReaderCommand) => {
    run({ kind: "back" })
    run(command)
  }
  return (
    <nav ref={list} className="flex flex-col gap-1" aria-label={t("reader.menu.ariaLabel")}>
      <Row entry="toc" onSelect={() => open("toc")}>{layout === "fixed" ? t("reader.menu.contentsAndPages") : t("reader.menu.contents")}</Row>
      <Row entry="goto" onSelect={() => open("goto")}>{t("reader.menu.goto")}</Row>
      <Row entry="settings" onSelect={() => open("settings")}>{t("reader.menu.appearance")}</Row>
      <Row entry="previous" onSelect={() => back({ kind: "section", to: "prev" })}>{t("reader.menu.previousChapter")}</Row>
      <Row entry="next" onSelect={() => back({ kind: "section", to: "next" })}>{t("reader.menu.nextChapter")}</Row>
      {position?.canReturn && (
        <Row entry="return" onSelect={() => back({ kind: "return" })}>{t("reader.menu.returnJump")}</Row>
      )}
      <Row entry="keys" onSelect={() => open("keys")}>{t("reader.menu.keys")}</Row>
      <Row entry="close" onSelect={leave}>{t("reader.menu.closeBook")}</Row>
    </nav>
  )
}

function Contents({ toc, position, jump }: PanelsProps) {
  const { t } = useI18n()
  const current = position?.tocTarget ?? null
  const list = useInitialFocus(current === null ? null : String(current))
  if (!toc.length) return <p className="py-4 text-sm text-muted-foreground">{t("reader.toc.empty")}</p>
  return (
    <div ref={list} className="flex flex-col gap-0.5">
      {toc.map((entry, index) => (
        <Row
          key={`${index}:${entry.target}`}
          entry={String(entry.target)}
          className={cn(String(entry.target) === String(current) && "text-primary")}
          onSelect={() => jump({ kind: "toc", target: entry.target })}
        >
          <span style={{ paddingInlineStart: `${entry.depth * 1.25}rem` }}>{entry.label || t("reader.toc.entryFallback", { number: index + 1 })}</span>
        </Row>
      ))}
    </div>
  )
}

function GoTo({ layout, position, jump, control }: Omit<PanelsProps, "control"> & { control: Ref<{ confirm(): void } | null> }) {
  const { t } = useI18n()
  const pages = position?.page?.total ?? null
  const fixed = layout === "fixed" && pages !== null
  const [value, setValue] = useState(() => (fixed ? (position?.page?.current ?? 0) + 1 : Math.round((position?.fraction ?? 0) * 1000) / 10))
  const list = useInitialFocus("position")
  const label = fixed ? t("reader.pageOfTotal", { current: value, total: pages }) : `${value.toFixed(1)}%`
  const go = () => jump(fixed ? { kind: "page", page: value - 1 } : { kind: "fraction", fraction: value / 100 })
  useImperativeHandle(control, () => ({ confirm: go }))
  return (
    <div ref={list} className="flex flex-col gap-6 py-4">
      <div data-reader-row data-reader-entry="position" className="flex flex-col gap-4">
        <p className="text-3xl font-semibold tabular-nums" aria-live="polite">{label}</p>
        <Slider
          aria-label={t("reader.goto.positionAria")}
          aria-valuetext={label}
          min={fixed ? 1 : 0}
          max={fixed ? pages : 100}
          step={fixed ? 1 : 0.5}
          value={[value]}
          onValueChange={([next]) => setValue(next ?? value)}
        />
      </div>
      <p className="text-sm text-muted-foreground">{t("reader.goto.instructions")}</p>
      <Button onClick={go}>{t("reader.goto.submit")}</Button>
    </div>
  )
}

type Setting =
  | { kind: "slider"; key: string; label: string; text: string; value: number; min: number; max: number; step: number; change(value: number): void }
  | { kind: "choice"; key: string; label: string; value: string; options: readonly (readonly [string, string])[]; change(value: string): void }

function settingRows(layout: "reflowable" | "fixed", appearance: ReaderAppearance, change: (next: ReaderAppearance) => void, i18n: Translator): Setting[] {
  const { t } = i18n
  const choice = <K extends "theme" | "fit" | "lineSpacing" | "margins" | "flow">(
    key: K,
    label: string,
    options: readonly (readonly [ReaderAppearance[K], string])[],
  ): Setting => ({
    kind: "choice",
    key,
    label,
    value: appearance[key],
    options,
    change: (value) => {
      const option = options.find(([candidate]) => candidate === value)
      if (option) change({ ...appearance, [key]: option[0] })
    },
  })
  const theme = choice("theme", t("reader.settings.theme"), [
    ["app", t("reader.settings.theme.app")],
    ["light", t("reader.settings.theme.light")],
    ["sepia", t("reader.settings.theme.sepia")],
    ["dark", t("reader.settings.theme.dark")],
  ])
  if (layout === "fixed") {
    return [
      choice("fit", t("reader.settings.fit"), [
        ["page", t("reader.settings.fit.page")],
        ["width", t("reader.settings.fit.width")],
      ]),
      theme,
    ]
  }
  return [
    {
      kind: "slider",
      key: "fontSize",
      label: t("reader.settings.textSize"),
      text: `${appearance.fontSize}%`,
      value: appearance.fontSize,
      min: FONT_SIZE.min,
      max: FONT_SIZE.max,
      step: FONT_SIZE.step,
      change: (fontSize) => change({ ...appearance, fontSize }),
    },
    theme,
    choice("lineSpacing", t("reader.settings.lineSpacing"), [
      ["compact", t("reader.settings.lineSpacing.compact")],
      ["normal", t("reader.settings.lineSpacing.normal")],
      ["relaxed", t("reader.settings.lineSpacing.relaxed")],
    ]),
    choice("margins", t("reader.settings.margins"), [
      ["narrow", t("reader.settings.margins.narrow")],
      ["normal", t("reader.settings.margins.normal")],
      ["wide", t("reader.settings.margins.wide")],
    ]),
    choice("flow", t("reader.settings.layout"), [
      ["paginated", t("reader.settings.layout.paginated")],
      ["scrolled", t("reader.settings.layout.scrolled")],
    ]),
  ]
}

function Settings({ layout, appearance, changeAppearance, control }: Omit<PanelsProps, "control"> & { control: Ref<{ adjust(by: -1 | 1): void } | null> }) {
  const i18n = useI18n()
  const { t } = i18n
  const list = useInitialFocus(null)
  const rows = settingRows(layout, appearance, changeAppearance, i18n)
  const changed = useRef<number | null>(null)
  const rowElements = () => [...(list.current?.querySelectorAll<HTMLElement>(ROW) ?? [])]
  useLayoutEffect(() => {
    if (changed.current === null) return
    const row = rowElements()[changed.current]
    if (row?.contains(document.activeElement)) focusRow(row)
    changed.current = null
  })
  useImperativeHandle(control, () => ({
    adjust(by) {
      const index = rowElements().findIndex((element) => element.contains(document.activeElement))
      const row = rows[index]
      if (!row) return
      changed.current = index
      if (row.kind === "slider") row.change(Math.min(row.max, Math.max(row.min, row.value + by * row.step)))
      else {
        const at = row.options.findIndex(([option]) => option === row.value)
        const next = row.options[(at + by + row.options.length) % row.options.length]
        if (next) row.change(next[0])
      }
    },
  }))
  return (
    <div ref={list} className="flex flex-col gap-4 py-2">
      {rows.map((row) => (
        <div key={row.key} data-reader-row className="flex flex-col gap-3 rounded-md p-2 focus-within:bg-accent">
          <p className="text-sm font-medium">
            {row.kind === "slider"
              ? t("reader.settings.sliderHeading", { label: row.label, value: row.text })
              : row.label}
          </p>
          {row.kind === "slider" ? (
            <Slider
              aria-label={row.label}
              aria-valuetext={row.text}
              min={row.min}
              max={row.max}
              step={row.step}
              value={[row.value]}
              onValueChange={([next]) => next !== undefined && row.change(next)}
            />
          ) : (
            <RadioGroup aria-label={row.label} orientation="horizontal" className="flex flex-wrap gap-x-5 gap-y-2" value={row.value} onValueChange={row.change}>
              {row.options.map(([option, text]) => (
                <Label key={option} className="flex items-center gap-2 font-normal">
                  <RadioGroupItem value={option} />
                  {text}
                </Label>
              ))}
            </RadioGroup>
          )}
        </div>
      ))}
    </div>
  )
}

const KEY_SYMBOL_NAMES: Readonly<Record<string, string>> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
}

const KEY_TRANSLATION_KEYS: Readonly<Record<string, TranslationKey>> = {
  PageUp: "reader.keys.chord.pageUp",
  PageDown: "reader.keys.chord.pageDown",
  Escape: "reader.keys.chord.escape",
  Backspace: "reader.keys.chord.backspace",
  BrowserBack: "reader.keys.chord.browserBack",
  ContextMenu: "reader.keys.chord.contextMenu",
  Enter: "reader.keys.chord.enter",
  Space: "reader.keys.chord.space",
  "Shift+Space": "reader.keys.chord.shiftSpace",
  "Alt+ArrowLeft": "reader.keys.chord.altLeft",
  Click: "reader.keys.chord.click",
  RightClick: "reader.keys.chord.rightClick",
  MediaTrackNext: "reader.keys.chord.mediaNext",
  MediaTrackPrevious: "reader.keys.chord.mediaPrevious",
  MediaFastForward: "reader.keys.chord.mediaFastForward",
  MediaRewind: "reader.keys.chord.mediaRewind",
}

function chordLabel(chord: string, i18n: Translator) {
  if (Object.hasOwn(KEY_SYMBOL_NAMES, chord)) return KEY_SYMBOL_NAMES[chord]
  if (Object.hasOwn(KEY_TRANSLATION_KEYS, chord)) return i18n.t(KEY_TRANSLATION_KEYS[chord])
  return chord
}

function Keys({ keyContext }: PanelsProps) {
  const i18n = useI18n()
  const { t } = i18n
  const list = useInitialFocus(null)
  const sections = [
    ["reading", t("reader.keys.section.reading"), bindingsFor("reading", keyContext)],
    ["menu", t("reader.keys.section.menu"), bindingsFor("menu", keyContext)],
    ["toc", t("reader.keys.section.toc"), bindingsFor("toc", keyContext)],
    ["goto", t("reader.keys.section.goto"), bindingsFor("goto", keyContext)],
    ["settings", t("reader.keys.section.settings"), bindingsFor("settings", keyContext)],
  ] as const
  return (
    <div ref={list} className="flex flex-col gap-5 py-2">
      {sections.map(([sectionKey, title, bindings]) => (
        <section key={sectionKey} className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">{title}</h3>
          {bindings.map((binding) => (
            <div key={binding.labelKey + binding.chords.join()} data-reader-row tabIndex={-1} className="flex justify-between gap-4 rounded-sm px-2 py-1 text-sm outline-none focus-visible:bg-accent">
              <span>{t(binding.labelKey)}</span>
              <span className="text-right text-muted-foreground">{binding.chords.map((chord) => chordLabel(chord, i18n)).join(", ")}</span>
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}
