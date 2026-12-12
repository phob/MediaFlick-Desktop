import { ArrowDownWideNarrow, ArrowUpNarrowWide, Check, Heart, ListFilter, Shuffle, X } from "lucide-react"
import { useId, useState, type ComponentProps, type FocusEvent, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import { useTouchInput } from "@/hooks/use-touch-input"
import type { BrowseCapabilities, LibraryFilterId } from "@/lib/api"
import type { ListingSource } from "@/lib/libraries"
import {
  activeLibraryFilterCount,
  CLEARED_LIBRARY_FILTERS,
  decadeLabel,
  librarySortLabel,
  newShuffleSeed,
  offersFilter,
  RELEASE_DECADES,
  SERIES_STATUSES,
  seriesStatusLabel,
  sortsFor,
  WATCH_FILTERS,
  type LibraryFilterState,
} from "@/lib/library-filters"
import { useI18n, useT, type TranslationKey } from "@/lib/i18n"
import { useGenres, useStudios, useTags } from "@/lib/facet-queries"
import { useLibraryOptions, useOfficialRatings } from "@/lib/library-queries"
import { cn } from "@/lib/utils"

const ANY = "__any__"

type FacetKind = "studio" | "network" | "tag"

const FACET_KEYS: Record<FacetKind, {
  search: TranslationKey
  listLabel: TranslationKey
  any: TranslationKey
  error: TranslationKey
  loading: TranslationKey
  empty: TranslationKey
}> = {
  studio: {
    search: "libraryFilters.facet.studio.search",
    listLabel: "libraryFilters.facet.studio.listLabel",
    any: "libraryFilters.facet.studio.any",
    error: "libraryFilters.facet.studio.error",
    loading: "libraryFilters.facet.studio.loading",
    empty: "libraryFilters.facet.studio.empty",
  },
  network: {
    search: "libraryFilters.facet.network.search",
    listLabel: "libraryFilters.facet.network.listLabel",
    any: "libraryFilters.facet.network.any",
    error: "libraryFilters.facet.network.error",
    loading: "libraryFilters.facet.network.loading",
    empty: "libraryFilters.facet.network.empty",
  },
  tag: {
    search: "libraryFilters.facet.tag.search",
    listLabel: "libraryFilters.facet.tag.listLabel",
    any: "libraryFilters.facet.tag.any",
    error: "libraryFilters.facet.tag.error",
    loading: "libraryFilters.facet.tag.loading",
    empty: "libraryFilters.facet.tag.empty",
  },
}

interface FacetList {
  values: readonly string[] | undefined
  error: Error | null
}

interface FilterOptions {
  genres: string[]
  genresLoading: boolean
  studios: FacetList
  studioFacet: "studio" | "network"
  studioLabel: string
  tags: FacetList
  ratings: string[]
  ratingsLoading: boolean
  offered: (filter: LibraryFilterId) => boolean
}

function watchFilter(value: string) {
  return WATCH_FILTERS.find((option) => option.id === value)?.id ?? ""
}

function seriesStatus(value: string) {
  return SERIES_STATUSES.find((status) => status === value) ?? ""
}

type LibraryFilterPersistence = "remembered" | "not-remembered" | "ephemeral"

interface LibraryFiltersProps {
  value: LibraryFilterState
  onChange: (patch: Partial<LibraryFilterState>) => void
  total: number | null
  capabilities: BrowseCapabilities
  source: ListingSource
  tvShowsLibrary?: boolean
  filterPersistence?: LibraryFilterPersistence
}

const DESKTOP_PERSISTENCE_KEY: Record<LibraryFilterPersistence, TranslationKey> = {
  remembered: "libraryFilters.persistence.remembered",
  "not-remembered": "libraryFilters.persistence.notRemembered",
  ephemeral: "libraryFilters.persistence.ephemeral",
}

const TOUCH_PERSISTENCE_KEY: Record<LibraryFilterPersistence, TranslationKey> = {
  remembered: "libraryFilters.persistence.touchRemembered",
  "not-remembered": "libraryFilters.persistence.notRemembered",
  ephemeral: "libraryFilters.persistence.touchEphemeral",
}

function currentValue(value: string, fallback: string) {
  return value || fallback
}

const NO_VALUES: readonly string[] = []

const FACET_MATCH_LIMIT = 100

function FacetPicker({
  facet,
  list,
  value,
  onChange,
}: {
  facet: FacetKind
  list: FacetList
  value: string
  onChange: (value: string) => void
}) {
  const { locale, t } = useI18n()
  const keys = FACET_KEYS[facet]
  const [term, setTerm] = useState("")
  const needle = term.trim().toLocaleLowerCase(locale)
  const values = list.values ?? NO_VALUES
  const matches = needle ? values.filter((option) => option.toLocaleLowerCase(locale).includes(needle)) : values
  const shown = matches.slice(0, FACET_MATCH_LIMIT)
  const choice = (option: string, label: string) => (
    <CommandItem key={option || ANY} value={option || ANY} className="min-h-9" onSelect={() => onChange(option)}>
      <Check aria-hidden className={cn("size-4", value === option ? "opacity-100" : "opacity-0")} />
      <span className="min-w-0 break-words">
        {label}
        {value === option && <span className="sr-only"> {t("libraryFilters.facet.selectedSrOnly")}</span>}
      </span>
    </CommandItem>
  )

  return (
    <Command shouldFilter={false} label={t(keys.search)} onKeyDown={(event) => event.stopPropagation()}>
      <CommandInput placeholder={t(keys.search)} value={term} onValueChange={setTerm} />
      <CommandList label={t(keys.listLabel)} className="max-h-72">
        <CommandGroup>
          {!needle && choice("", t(keys.any))}
          {shown.map((option) => choice(option, option))}
        </CommandGroup>
        {list.error && !list.values ? (
          <p className="px-3 py-2 text-sm text-destructive">{t(keys.error)}</p>
        ) : !list.values ? (
          <p className="px-3 py-2 text-sm text-muted-foreground">{t(keys.loading)}</p>
        ) : needle && !matches.length ? (
          <p className="px-3 py-2 text-sm text-muted-foreground">{t(keys.empty)}</p>
        ) : matches.length > shown.length ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {t("libraryFilters.facet.more", { count: (matches.length - shown.length).toLocaleString(locale) })}
          </p>
        ) : null}
      </CommandList>
    </Command>
  )
}

function focusSearch(event: FocusEvent<HTMLDivElement>) {
  if (event.target === event.currentTarget) event.currentTarget.querySelector("input")?.focus()
}

function FiltersButton({
  count,
  touch = false,
  className,
  ...props
}: { count: number; touch?: boolean } & Omit<ComponentProps<typeof Button>, "children">) {
  const t = useT()
  return (
    <Button
      {...props}
      type="button"
      variant="outline"
      size={touch ? "default" : "sm"}
      aria-label={count ? t("libraryFilters.buttonActiveAria", { count }) : t("libraryFilters.button")}
      className={cn(
        "border-edge bg-field shadow-none hover:bg-field-hover",
        touch && "min-h-11",
        className,
      )}
    >
      <ListFilter aria-hidden="true" />
      {t("libraryFilters.button")}
      {count > 0 && (
        <span
          aria-hidden="true"
          className="ml-0.5 inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[0.6875rem] leading-5 font-semibold text-primary-foreground"
        >
          {count}
        </span>
      )}
    </Button>
  )
}

function DesktopFilters({
  value,
  onChange,
  options: {
    genres,
    genresLoading,
    studios,
    studioFacet,
    studioLabel,
    tags,
    ratings,
    ratingsLoading,
    offered,
  },
  filterPersistence,
  onNeedOptions,
}: {
  value: LibraryFilterState
  onChange: LibraryFiltersProps["onChange"]
  options: FilterOptions
  filterPersistence?: LibraryFilterPersistence
  onNeedOptions: () => void
}) {
  const i18n = useI18n()
  const { t } = i18n
  const [open, setOpen] = useState(false)
  const count = activeLibraryFilterCount(value)
  const watchedOptions = [
    { id: ANY, label: t("libraryFilters.anyWatchStatus") },
    ...WATCH_FILTERS.map((option) => ({ id: option.id, label: t(option.labelKey) })),
  ]
  const watchedLabel = watchedOptions.find((option) => option.id === (value.watched || ANY))?.label
  const anyLabel = t("libraryFilters.any")
  const persistenceStatus = filterPersistence ? t(DESKTOP_PERSISTENCE_KEY[filterPersistence]) : null
  const persistenceAction = t("libraryFilters.persistence.settingsAction")
  const pick = (patch: Partial<LibraryFilterState>) => {
    onChange(patch)
    setOpen(false)
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next) onNeedOptions()
        setOpen(next)
      }}
    >
      <DropdownMenuTrigger asChild>
        <FiltersButton count={count} onPointerEnter={onNeedOptions} onFocus={onNeedOptions} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64" aria-label={t("libraryFilters.menuAria")}>
        <DropdownMenuLabel>{t("libraryFilters.filterLibrary")}</DropdownMenuLabel>
        <DropdownMenuSeparator />

        {offered("genre") && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="min-h-9">
              <span>{t("libraryFilters.genre")}</span>
              <span className="ml-auto max-w-28 truncate text-xs text-muted-foreground">
                {currentValue(value.genre, anyLabel)}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-80 w-56 overflow-y-auto">
              <DropdownMenuRadioGroup
                value={value.genre || ANY}
                onValueChange={(genre) => onChange({ genre: genre === ANY ? "" : genre })}
              >
                <DropdownMenuRadioItem value={ANY} className="min-h-9">
                  {t("libraryFilters.anyGenre")}
                </DropdownMenuRadioItem>
                {genres.map((genre) => (
                  <DropdownMenuRadioItem key={genre} value={genre} className="min-h-9">
                    {genre}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              {genresLoading && (
                <DropdownMenuItem disabled className="min-h-9">
                  {t("libraryFilters.loadingGenres")}
                </DropdownMenuItem>
              )}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}

        {offered("studio") && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="min-h-9">
              <span>{studioLabel}</span>
              <span className="ml-auto max-w-28 truncate text-xs text-muted-foreground">
                {currentValue(value.studio, anyLabel)}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-64 p-0" onFocus={focusSearch}>
              <FacetPicker
                facet={studioFacet}
                list={studios}
                value={value.studio}
                onChange={(studio) => pick({ studio })}
              />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}

        {offered("tag") && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="min-h-9">
              <span>{t("libraryFilters.facet.tag.label")}</span>
              <span className="ml-auto max-w-28 truncate text-xs text-muted-foreground">
                {currentValue(value.tag, anyLabel)}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-64 p-0" onFocus={focusSearch}>
              <FacetPicker
                facet="tag"
                list={tags}
                value={value.tag}
                onChange={(tag) => pick({ tag })}
              />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}

        {offered("decade") && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="min-h-9">
              <span>{t("libraryFilters.releaseDecade")}</span>
              <span className="ml-auto text-xs text-muted-foreground">
                {currentValue(value.decade, anyLabel)}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-80 w-44 overflow-y-auto">
              <DropdownMenuRadioGroup
                value={value.decade || ANY}
                onValueChange={(decade) => onChange({ decade: decade === ANY ? "" : decade })}
              >
                <DropdownMenuRadioItem value={ANY} className="min-h-9">
                  {t("libraryFilters.anyDecade")}
                </DropdownMenuRadioItem>
                {RELEASE_DECADES.map((decade) => (
                  <DropdownMenuRadioItem
                    key={decade.value}
                    value={String(decade.value)}
                    className="min-h-9"
                  >
                    {decadeLabel(decade.value, i18n)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}

        {offered("watched") && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="min-h-9">
              <span>{t("libraryFilters.watchStatus")}</span>
              <span className="ml-auto max-w-28 truncate text-xs text-muted-foreground">
                {watchedLabel}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-52">
              <DropdownMenuRadioGroup
                value={value.watched || ANY}
                onValueChange={(watched) => onChange({ watched: watchFilter(watched) })}
              >
                {watchedOptions.map((option) => (
                  <DropdownMenuRadioItem key={option.id} value={option.id} className="min-h-9">
                    {option.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}

        {offered("parental") && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="min-h-9">
              <span>{t("libraryFilters.parentalRating")}</span>
              <span className="ml-auto max-w-28 truncate text-xs text-muted-foreground">
                {currentValue(value.parental, anyLabel)}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-80 w-48 overflow-y-auto">
              <DropdownMenuRadioGroup
                value={value.parental || ANY}
                onValueChange={(parental) => onChange({ parental: parental === ANY ? "" : parental })}
              >
                <DropdownMenuRadioItem value={ANY} className="min-h-9">
                  {t("libraryFilters.anyRating")}
                </DropdownMenuRadioItem>
                {ratings.map((rating) => (
                  <DropdownMenuRadioItem key={rating} value={rating} className="min-h-9">
                    {rating}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              {ratingsLoading && (
                <DropdownMenuItem disabled className="min-h-9">
                  {t("libraryFilters.loadingRatings")}
                </DropdownMenuItem>
              )}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}

        {offered("seriesStatus") && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="min-h-9">
              <span>{t("libraryFilters.seriesStatus")}</span>
              <span className="ml-auto text-xs text-muted-foreground">
                {value.seriesStatus ? seriesStatusLabel(value.seriesStatus, i18n) : anyLabel}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-48">
              <DropdownMenuRadioGroup
                value={value.seriesStatus || ANY}
                onValueChange={(status) => onChange({ seriesStatus: seriesStatus(status) })}
              >
                <DropdownMenuRadioItem value={ANY} className="min-h-9">
                  {t("libraryFilters.anyStatus")}
                </DropdownMenuRadioItem>
                {SERIES_STATUSES.map((status) => (
                  <DropdownMenuRadioItem key={status} value={status} className="min-h-9">
                    {seriesStatusLabel(status, i18n)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}

        {offered("favorite") && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="min-h-9">
              <span>{t("libraryFilters.favorites")}</span>
              <span className="ml-auto text-xs text-muted-foreground">
                {value.favorite ? t("libraryFilters.only") : anyLabel}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-52">
              <DropdownMenuRadioGroup
                value={value.favorite ? "favorite" : ANY}
                onValueChange={(favorite) => onChange({ favorite: favorite === "favorite" })}
              >
                <DropdownMenuRadioItem value={ANY} className="min-h-9">
                  {t("libraryFilters.allTitles")}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="favorite" className="min-h-9">
                  <Heart aria-hidden="true" /> {t("libraryFilters.favoritesOnly")}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}

        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={count === 0}
          className="min-h-9"
          onSelect={() => onChange(CLEARED_LIBRARY_FILTERS)}
        >
          {t("libraryFilters.clearAllFilters")}
        </DropdownMenuItem>
        {persistenceStatus !== null && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild className="min-h-9 justify-between gap-2 text-xs text-muted-foreground">
              <Link
                to="/settings/general"
                aria-label={t("libraryFilters.persistence.desktopAria", {
                  status: persistenceStatus,
                  action: persistenceAction,
                })}
              >
                <span>{persistenceStatus}</span>
                {" "}
                <span className="text-foreground/80" aria-hidden="true">{persistenceAction}</span>
              </Link>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function TouchChoice({ value, children }: { value: string; children: ReactNode }) {
  return (
    <Label
      className={cn(
        "flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-edge bg-white/4 px-3 py-2 text-left text-sm leading-normal font-normal text-muted-foreground",
        "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
        "has-[[data-state=checked]]:border-primary/60 has-[[data-state=checked]]:bg-primary/12 has-[[data-state=checked]]:text-foreground",
      )}
    >
      <RadioGroupItem value={value} />
      {children}
    </Label>
  )
}

function TouchGroup({
  label,
  value,
  onValueChange,
  children,
}: {
  label: string
  value: string
  onValueChange: (value: string) => void
  children: ReactNode
}) {
  const labelId = useId()
  return (
    <div className="space-y-2">
      <p id={labelId} className="mb-2 text-sm font-medium text-foreground">{label}</p>
      <RadioGroup
        aria-labelledby={labelId}
        value={value}
        onValueChange={onValueChange}
        className="grid gap-2 sm:grid-cols-2"
      >
        {children}
      </RadioGroup>
    </div>
  )
}

function TouchFacet({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="mb-2 text-sm font-medium text-foreground">{label}</p>
      <div className="overflow-hidden rounded-md border border-edge">{children}</div>
    </div>
  )
}

function TouchFilters({
  value,
  onChange,
  options: {
    genres,
    genresLoading,
    studios,
    studioFacet,
    studioLabel,
    tags,
    ratings,
    ratingsLoading,
    offered,
  },
  filterPersistence,
  onNeedOptions,
}: {
  value: LibraryFilterState
  onChange: LibraryFiltersProps["onChange"]
  options: FilterOptions
  filterPersistence?: LibraryFilterPersistence
  onNeedOptions: () => void
}) {
  const i18n = useI18n()
  const { t } = i18n
  const count = activeLibraryFilterCount(value)
  const watchedOptions = [
    { id: ANY, label: t("libraryFilters.anyWatchStatus") },
    ...WATCH_FILTERS.map((option) => ({ id: option.id, label: t(option.labelKey) })),
  ]

  return (
    <Sheet onOpenChange={(next) => { if (next) onNeedOptions() }}>
      <SheetTrigger asChild>
        <FiltersButton count={count} touch onPointerEnter={onNeedOptions} onFocus={onNeedOptions} />
      </SheetTrigger>
      <SheetContent side="bottom" className="max-h-[88dvh] gap-0 rounded-t-xl">
        <SheetHeader className="border-b">
          <SheetTitle>{t("libraryFilters.filterLibrary")}</SheetTitle>
          <SheetDescription>
            {t("libraryFilters.sheetDescription")}
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-6 overflow-y-auto px-4 py-5">
          {offered("genre") && (
            <TouchGroup
              label={t("libraryFilters.genre")}
              value={value.genre || ANY}
              onValueChange={(genre) => onChange({ genre: genre === ANY ? "" : genre })}
            >
              <TouchChoice value={ANY}>{t("libraryFilters.anyGenre")}</TouchChoice>
              {genres.map((genre) => (
                <TouchChoice key={genre} value={genre}>{genre}</TouchChoice>
              ))}
              {genresLoading && (
                <p className="px-3 py-2 text-sm text-muted-foreground">{t("libraryFilters.loadingGenres")}</p>
              )}
            </TouchGroup>
          )}

          {offered("studio") && (
            <TouchFacet label={studioLabel}>
              <FacetPicker
                facet={studioFacet}
                list={studios}
                value={value.studio}
                onChange={(studio) => onChange({ studio })}
              />
            </TouchFacet>
          )}

          {offered("tag") && (
            <TouchFacet label={t("libraryFilters.facet.tag.label")}>
              <FacetPicker
                facet="tag"
                list={tags}
                value={value.tag}
                onChange={(tag) => onChange({ tag })}
              />
            </TouchFacet>
          )}

          {offered("decade") && (
            <TouchGroup
              label={t("libraryFilters.releaseDecade")}
              value={value.decade || ANY}
              onValueChange={(decade) => onChange({ decade: decade === ANY ? "" : decade })}
            >
              <TouchChoice value={ANY}>{t("libraryFilters.anyDecade")}</TouchChoice>
              {RELEASE_DECADES.map((decade) => (
                <TouchChoice key={decade.value} value={String(decade.value)}>
                  {decadeLabel(decade.value, i18n)}
                </TouchChoice>
              ))}
            </TouchGroup>
          )}

          {offered("watched") && (
            <TouchGroup
              label={t("libraryFilters.watchStatus")}
              value={value.watched || ANY}
              onValueChange={(watched) => onChange({ watched: watchFilter(watched) })}
            >
              {watchedOptions.map((option) => (
                <TouchChoice key={option.id} value={option.id}>{option.label}</TouchChoice>
              ))}
            </TouchGroup>
          )}

          {offered("parental") && (
            <TouchGroup
              label={t("libraryFilters.parentalRating")}
              value={value.parental || ANY}
              onValueChange={(parental) => onChange({ parental: parental === ANY ? "" : parental })}
            >
              <TouchChoice value={ANY}>{t("libraryFilters.anyRating")}</TouchChoice>
              {ratings.map((rating) => (
                <TouchChoice key={rating} value={rating}>{rating}</TouchChoice>
              ))}
              {ratingsLoading && (
                <p className="px-3 py-2 text-sm text-muted-foreground">{t("libraryFilters.loadingRatings")}</p>
              )}
            </TouchGroup>
          )}

          {offered("seriesStatus") && (
            <TouchGroup
              label={t("libraryFilters.seriesStatus")}
              value={value.seriesStatus || ANY}
              onValueChange={(status) => onChange({ seriesStatus: seriesStatus(status) })}
            >
              <TouchChoice value={ANY}>{t("libraryFilters.anyStatus")}</TouchChoice>
              {SERIES_STATUSES.map((status) => (
                <TouchChoice key={status} value={status}>{seriesStatusLabel(status, i18n)}</TouchChoice>
              ))}
            </TouchGroup>
          )}

          {offered("favorite") && (
            <TouchGroup
              label={t("libraryFilters.favorites")}
              value={value.favorite ? "favorite" : ANY}
              onValueChange={(favorite) => onChange({ favorite: favorite === "favorite" })}
            >
              <TouchChoice value={ANY}>{t("libraryFilters.allTitles")}</TouchChoice>
              <TouchChoice value="favorite">{t("libraryFilters.favoritesOnly")}</TouchChoice>
            </TouchGroup>
          )}
        </div>
        {filterPersistence !== undefined && (
          <div className="flex items-center justify-between gap-2 border-t border-hairline px-4 py-2.5 text-xs text-muted-foreground">
            <span>{t(TOUCH_PERSISTENCE_KEY[filterPersistence])}</span>
            <SheetClose asChild>
              <Link
                to="/settings/general"
                className="font-medium text-foreground underline-offset-4 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t("libraryFilters.persistence.generalSettings")}
              </Link>
            </SheetClose>
          </div>
        )}
        <SheetFooter className="flex-row border-t">
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 flex-1"
            disabled={count === 0}
            onClick={() => onChange(CLEARED_LIBRARY_FILTERS)}
          >
            {t("libraryFilters.clearAll")}
          </Button>
          <SheetClose asChild>
            <Button type="button" className="min-h-11 flex-1">{t("libraryFilters.done")}</Button>
          </SheetClose>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function ActiveFilters({
  value,
  onChange,
  touch,
  studioLabel,
}: {
  value: LibraryFilterState
  onChange: LibraryFiltersProps["onChange"]
  touch: boolean
  studioLabel: string
}) {
  const i18n = useI18n()
  const { t } = i18n
  const watchedMatch = WATCH_FILTERS.find((option) => option.id === value.watched)
  type FilterChip = { key: string; label: string; patch: Partial<LibraryFilterState> }
  const candidates: Array<FilterChip | null> = [
    value.genre ? { key: "genre", label: t("libraryFilters.chip.genre", { value: value.genre }), patch: { genre: "" } } : null,
    value.studio ? { key: "studio", label: t("libraryFilters.chip.studio", { label: studioLabel, value: value.studio }), patch: { studio: "" } } : null,
    value.tag ? { key: "tag", label: t("libraryFilters.chip.tag", { value: value.tag }), patch: { tag: "" } } : null,
    value.decade ? { key: "decade", label: t("libraryFilters.chip.decade", { decade: value.decade }), patch: { decade: "" } } : null,
    value.watched ? {
      key: "watched",
      label: watchedMatch ? t(watchedMatch.labelKey) : value.watched,
      patch: { watched: "" },
    } : null,
    value.parental
      ? { key: "parental", label: t("libraryFilters.chip.parental", { value: value.parental }), patch: { parental: "" } }
      : null,
    value.seriesStatus
      ? { key: "seriesStatus", label: seriesStatusLabel(value.seriesStatus, i18n), patch: { seriesStatus: "" } }
      : null,
    value.favorite ? { key: "favorite", label: t("libraryFilters.chip.favorites"), patch: { favorite: false } } : null,
  ]
  const chips = candidates.filter((chip) => chip !== null)

  if (!chips.length) return null

  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("libraryFilters.activeFiltersAria")}>
      {chips.map((chip) => (
        <Button
          key={chip.key}
          type="button"
          variant="secondary"
          size="default"
          className={cn("h-9 rounded-full px-3 text-xs", touch && "min-h-11")}
          aria-label={t("libraryFilters.chip.removeAria", { label: chip.label })}
          onClick={() => onChange(chip.patch)}
        >
          {chip.label}
          <X aria-hidden="true" />
        </Button>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="default"
        className={cn("h-9 px-3 text-xs text-muted-foreground", touch && "min-h-11")}
        onClick={() => onChange(CLEARED_LIBRARY_FILTERS)}
      >
        {t("libraryFilters.clearAll")}
      </Button>
    </div>
  )
}

export function LibraryFilters({
  value,
  onChange,
  total,
  capabilities,
  source,
  tvShowsLibrary = false,
  filterPersistence,
}: LibraryFiltersProps) {
  const i18n = useI18n()
  const { locale, t, tPlural } = i18n
  const [facetsRequested, setFacetsRequested] = useState(false)
  const requestFacets = () => setFacetsRequested(true)
  const offered = (filter: LibraryFilterId) => offersFilter(capabilities, filter)
  const libraryId = source.scope === "library" ? source.libraryId : null
  const listsOptions = offered("genre") || offered("studio") || offered("tag") || offered("parental")
  const loadOptions = listsOptions && facetsRequested
  const libraryOptions = useLibraryOptions(loadOptions ? libraryId : null, loadOptions)
  const titleViewOptions = loadOptions && source.scope === "titles"
  const genres = useGenres(titleViewOptions)
  const studios = useStudios(titleViewOptions && offered("studio"))
  const tags = useTags(titleViewOptions && offered("tag"))
  const studioFacet = tvShowsLibrary ? "network" : "studio"
  const studioLabel = tvShowsLibrary
    ? t("libraryFilters.facet.network.label")
    : t("libraryFilters.facet.studio.label")
  const ratings = useOfficialRatings(source.scope === "titles" ? source.query.kind ?? [] : [], titleViewOptions)
  const touchInput = useTouchInput()
  const options: FilterOptions = libraryId === null
    ? {
        genres: genres.data?.genres ?? [],
        genresLoading: genres.isPending,
        studios: { values: studios.data?.studios, error: studios.error },
        studioFacet,
        studioLabel,
        tags: { values: tags.data?.tags, error: tags.error },
        ratings: ratings.data?.officialRatings ?? [],
        ratingsLoading: ratings.isPending,
        offered,
      }
    : {
        genres: libraryOptions.data?.genres ?? [],
        genresLoading: libraryOptions.isPending,
        studios: { values: libraryOptions.data?.studios, error: libraryOptions.error },
        studioFacet,
        studioLabel,
        tags: { values: libraryOptions.data?.tags, error: libraryOptions.error },
        ratings: libraryOptions.data?.officialRatings ?? [],
        ratingsLoading: libraryOptions.isPending,
        offered,
      }
  const sorts = sortsFor(capabilities)
  const fieldClass = cn(
    "border-edge bg-field shadow-none hover:bg-field-hover",
    touchInput && "min-h-11",
  )
  const iconSize = touchInput ? "icon" : "icon-sm"
  const chooseSort = (id: string) => {
    const sort = sorts.find((option) => option.id === id)
    if (!sort) return
    onChange(sort.id === "random" ? { sort: sort.id, seed: newShuffleSeed() } : { sort: sort.id })
  }
  const ascending = value.order === "asc"

  return (
    <div className="space-y-3 border-b border-hairline px-6 pb-5 sm:px-10 lg:px-14">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={value.sort} onValueChange={chooseSort}>
          <SelectTrigger
            size={touchInput ? "default" : "sm"}
            aria-label={t("libraryFilters.sortByAria")}
            className={fieldClass}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sorts.map((sort) => (
              <SelectItem key={sort.id} value={sort.id}>
                {t("libraryFilters.sortPrefix", { label: librarySortLabel(sort, tvShowsLibrary, i18n) })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {value.sort === "random" ? (
          <Button
            type="button"
            variant="outline"
            size={iconSize}
            aria-label={t("libraryFilters.shuffleAgain")}
            title={t("libraryFilters.shuffleAgain")}
            className={cn(fieldClass, touchInput && "min-w-11")}
            onClick={() => onChange({ seed: newShuffleSeed() })}
          >
            <Shuffle aria-hidden="true" />
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size={iconSize}
            aria-label={ascending ? t("libraryFilters.sortDescending") : t("libraryFilters.sortAscending")}
            title={ascending ? t("libraryFilters.sortDescendingTitle") : t("libraryFilters.sortAscendingTitle")}
            className={cn(fieldClass, touchInput && "min-w-11")}
            onClick={() => onChange({ order: ascending ? "desc" : "asc" })}
          >
            {ascending ? <ArrowUpNarrowWide aria-hidden="true" /> : <ArrowDownWideNarrow aria-hidden="true" />}
          </Button>
        )}

        {capabilities.filters.length > 0 && (touchInput ? (
          <TouchFilters
            value={value}
            onChange={onChange}
            options={options}
            filterPersistence={filterPersistence}
            onNeedOptions={requestFacets}
          />
        ) : (
          <DesktopFilters
            value={value}
            onChange={onChange}
            options={options}
            filterPersistence={filterPersistence}
            onNeedOptions={requestFacets}
          />
        ))}

        {total !== null && (
          <span className="ml-auto text-sm text-muted-foreground" aria-live="polite">
            {tPlural("common.itemCount", total, { count: total.toLocaleString(locale) })}
          </span>
        )}
      </div>
      <ActiveFilters value={value} onChange={onChange} touch={touchInput} studioLabel={studioLabel} />
    </div>
  )
}
