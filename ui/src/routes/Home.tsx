import { Check, CircleAlert, Film, Settings2, Tv } from "lucide-react"
import { Fragment, useEffect, useMemo, useRef, useState } from "react"
import { Link, useLocation } from "react-router-dom"
import { Billboard } from "@/components/Billboard"
import { MediaCard } from "@/components/MediaCard"
import { MediaRail } from "@/components/MediaRail"
import { PageErrorState } from "@/components/PageHeader"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  api,
  imageUrl,
  type CalendarEntry,
  type HomeElement,
  type HomeRow,
  type ItemSummary,
  type LibraryLatest,
  type LibrarySortId,
} from "@/lib/api"
import { useI18n, type TranslationKey, type Translator } from "@/lib/i18n"
import { isIntersectionObserverSupported, observeIntersection } from "@/lib/intersection"
import { detailNavigationState } from "@/lib/navigation"
import { EPHEMERAL_LIBRARY_STATE, firstLibraryOf, libraryPath } from "@/lib/libraries"
import { useBillboard, useHome, useHomeResume, useLibraryShelves } from "@/lib/home-queries"
import { useReleaseCalendar } from "@/lib/integration-queries"
import { useLibraries } from "@/lib/library-queries"
import { cn } from "@/lib/utils"
import { useViewing } from "@/lib/viewing"

const UPCOMING_DAYS = 90
const RECENT_DAYS = 30
const UPCOMING_LIMIT = 24
const RECENT_SHARE = 0.3
const EAGER_RAIL_CARDS = 8
const SHELF_REVEAL_MARGIN = "500px 0px"

type ReleaseStatus = "downloaded" | "missing"

interface UpcomingShelfEntry {
  entry: CalendarEntry
  past: boolean
  status: ReleaseStatus | null
}

function useShelfReveal(defer: boolean) {
  const [revealed, setRevealed] = useState(() => !defer || !isIntersectionObserverSupported())
  if (!defer && !revealed) setRevealed(true)
  const placeholderRef = useRef<HTMLDivElement | null>(null)
  const active = revealed || !defer

  useEffect(() => {
    if (active) return
    const node = placeholderRef.current
    if (!node) return
    const stop = observeIntersection(node, SHELF_REVEAL_MARGIN, (isIntersecting) => {
      if (isIntersecting) setRevealed(true)
    })
    if (!stop) {
      setRevealed(true)
      return
    }
    return stop
  }, [active])

  return { placeholderRef, revealed: active }
}

function isoDate(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function upcomingWindow(now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - RECENT_DAYS)
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + UPCOMING_DAYS)
  return { start: isoDate(start), today: isoDate(now), end: isoDate(end) }
}

function upcomingIdentity(entry: CalendarEntry) {
  if (entry.kind === "movie") return `movie:${entry.tmdbId ?? entry.tvdbId ?? entry.title}`
  return `series:${entry.seriesTmdbId ?? entry.seriesTvdbId ?? entry.seriesLibraryItemId ?? entry.seriesTitle}`
}

function isSeasonPremiere(entry: CalendarEntry) {
  return entry.kind === "episode" && entry.episode === 1 && entry.season != null && entry.season > 0
}

function seasonDay(entry: CalendarEntry) {
  return `${upcomingIdentity(entry)}:${entry.season}:${entry.date}`
}

function isDownloaded(entry: CalendarEntry) {
  return entry.hasFile || entry.libraryItemId != null
}

function shelfKey(entry: CalendarEntry, past: boolean, premieres: Set<string>) {
  if (entry.kind === "episode" && premieres.has(seasonDay(entry))) return `${upcomingIdentity(entry)}:${entry.season}:premiere`
  if (entry.kind === "movie" && past) return `released:${upcomingIdentity(entry)}`
  return `${entry.kind}:${entry.dateKind}:${entry.date}:${entry.tmdbId ?? entry.tvdbId ?? entry.title}`
}

function releaseStatus(entries: CalendarEntry[]): ReleaseStatus | null {
  if (entries.every(isDownloaded)) return "downloaded"
  return entries.some((entry) => entry.monitored && !isDownloaded(entry)) ? "missing" : null
}

function upcomingEntries(entries: CalendarEntry[], today: string): UpcomingShelfEntry[] {
  const eligible = entries
    .filter((entry) => entry.kind === "episode" || entry.dateKind !== "air")
    .sort((left, right) => left.date.localeCompare(right.date))
  const premieres = new Set(eligible.filter(isSeasonPremiere).map(seasonDay))
  const groups = new Map<string, CalendarEntry[]>()
  for (const entry of eligible) {
    const past = entry.date < today
    if (past && entry.kind === "movie" && entry.dateKind === "cinema") continue
    const key = shelfKey(entry, past, premieres)
    const group = groups.get(key)
    if (group) group.push(entry)
    else groups.set(key, [entry])
  }

  const past: UpcomingShelfEntry[] = []
  const future: UpcomingShelfEntry[] = []
  for (const group of groups.values()) {
    const entry = group.find(isSeasonPremiere) ?? group[group.length - 1]
    if (entry.date < today) past.push({ entry, past: true, status: releaseStatus(group) })
    else future.push({ entry, past: false, status: null })
  }
  past.sort((left, right) => right.entry.date.localeCompare(left.entry.date))
  future.sort((left, right) => left.entry.date.localeCompare(right.entry.date))

  const recentTarget = Math.round(UPCOMING_LIMIT * RECENT_SHARE)
  const futureCount = Math.min(future.length, UPCOMING_LIMIT - Math.min(past.length, recentTarget))
  const pastCount = Math.min(past.length, UPCOMING_LIMIT - futureCount)
  return [...past.slice(0, pastCount).reverse(), ...future.slice(0, futureCount)]
}

function upcomingDate(date: string, locale: string) {
  return new Date(`${date}T12:00:00`).toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
  })
}

function episodeCode(entry: CalendarEntry) {
  if (entry.season == null || entry.episode == null) return null
  return `S${String(entry.season).padStart(2, "0")}E${String(entry.episode).padStart(2, "0")}`
}

function movieReleaseLabel(entry: CalendarEntry, i18n: Translator) {
  switch (entry.dateKind) {
    case "cinema": return i18n.t("home.release.cinema")
    case "physical": return i18n.t("home.release.physical")
    default: return i18n.t("home.release.digital")
  }
}

const STATUS_LABEL_KEYS: Record<ReleaseStatus, TranslationKey> = {
  downloaded: "home.release.downloaded",
  missing: "home.release.missing",
}

function UpcomingCard({ entry, past, status, lazyImage }: UpcomingShelfEntry & { lazyImage: boolean }) {
  const i18n = useI18n()
  const { t, locale } = i18n
  const location = useLocation()
  const viewing = useViewing()
  const newSeason = isSeasonPremiere(entry)
  const itemId = entry.kind === "episode"
    ? newSeason ? entry.seriesLibraryItemId : entry.libraryItemId ?? entry.seriesLibraryItemId
    : entry.libraryItemId
  const posterOwner = entry.kind === "episode" ? entry.seriesLibraryItemId : entry.libraryItemId
  const posters = [
    posterOwner ? imageUrl({ id: posterOwner, primaryImageTag: null }) : null,
    api.collections.providerArtworkUrl(entry.posterPath),
  ].filter((poster): poster is string => poster != null)
  const [imageIndex, setImageIndex] = useState(0)
  const image = posters[imageIndex]
  const title = entry.kind === "episode" ? entry.seriesTitle ?? entry.title : entry.title
  const code = episodeCode(entry)
  const episodeName = !newSeason && viewing.data?.spoilerProtection === false ? entry.title : null
  const subtitle = entry.kind === "episode"
    ? [code, episodeName].filter(Boolean).join(" · ") || t("living.episodeFallback")
    : movieReleaseLabel(entry, i18n)
  const destination = itemId ? `/item/${encodeURIComponent(itemId)}` : "/calendar"
  const statusLabel = status ? t(STATUS_LABEL_KEYS[status]) : null
  const StatusIcon = status === "missing" ? CircleAlert : Check
  const linkName = [title, entry.kind === "episode" && !newSeason ? code : null, statusLabel].filter(Boolean).join(", ")
  const navState = itemId ? detailNavigationState(location, undefined, i18n) : undefined

  return (
    <article className="signal-card home-media-card group flex w-poster-w shrink-0 snap-start flex-col gap-2">
      <div className="media-frame relative h-poster-h w-poster-w overflow-hidden rounded-media bg-card ring-1 ring-hairline">
        <Link to={destination} state={navState} aria-label={t("home.release.openAria", { name: linkName })} className="absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          {image ? <img src={image} alt="" decoding="async" loading={lazyImage ? "lazy" : undefined} onError={() => setImageIndex((current) => current + 1)} className="media-artwork-image h-full w-full object-cover" /> : <span className="flex h-full w-full items-center justify-center px-3 text-center text-xs text-muted-foreground">{title}</span>}
          {statusLabel && (
            <span title={statusLabel} className={cn("absolute top-0 left-0 z-[4] grid size-6 place-items-center", status === "missing" ? "bg-destructive text-white" : "bg-primary text-primary-foreground")}>
              <StatusIcon className="size-3.5" aria-hidden />
            </span>
          )}
          <span className={cn("data-label absolute top-0 right-0 z-[4] px-1.5 py-1 leading-none", past ? "bg-background/85 text-foreground" : "bg-primary text-primary-foreground")}>{upcomingDate(entry.date, locale)}</span>
          {newSeason && <span className="data-label absolute inset-x-0 bottom-0 z-[4] bg-primary py-1.5 text-center whitespace-nowrap text-primary-foreground">{t("home.release.newSeason")}</span>}
        </Link>
      </div>
      <Link to={destination} state={navState} className="min-w-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <div className="truncate text-sm font-medium transition-colors group-hover:text-primary">{title}</div>
        <div className="data-value truncate text-muted-foreground">{subtitle}</div>
      </Link>
    </article>
  )
}

function TodayMark() {
  const { t } = useI18n()
  return (
    <div role="separator" aria-orientation="vertical" aria-label={t("home.release.today")} className="-mx-[calc(var(--card-gap)/2)] flex h-poster-h w-0 shrink-0 flex-col items-center gap-1.5">
      <span className="data-label leading-none text-primary [writing-mode:vertical-rl]">{t("home.release.today")}</span>
      <span className="release-today-rule min-h-0 flex-1" />
    </div>
  )
}

function UpcomingRow({
  entries,
  defer,
  lazyOffscreen,
}: {
  entries: UpcomingShelfEntry[]
  defer: boolean
  lazyOffscreen: boolean
}) {
  const { t } = useI18n()
  const { placeholderRef, revealed } = useShelfReveal(defer)
  if (!entries.length) return null
  const first = entries[0].entry
  const todayIndex = entries.findIndex((item) => !item.past)
  return (
    <MediaRail
      title={t("home.release.heading")}
      viewAll="/calendar"
      itemCount={entries.length}
      resetKey={`${first.kind}-${first.date}`}
      deferred={!revealed}
      placeholderRef={placeholderRef}
    >
      {revealed ? entries.map(({ entry, past, status }, index) => (
        <Fragment key={`${entry.kind}-${entry.dateKind}-${entry.date}-${entry.tmdbId ?? entry.tvdbId ?? entry.title}-${index}`}>
          {index > 0 && index === todayIndex && <TodayMark />}
          <UpcomingCard entry={entry} past={past} status={status} lazyImage={lazyOffscreen || index >= EAGER_RAIL_CARDS} />
        </Fragment>
      )) : null}
    </MediaRail>
  )
}

interface LibraryRow {
  kind: "library"
  id: string
  title: string
  items: ItemSummary[]
  sort: LibrarySortId
}

interface WatchingRow {
  kind: "watching"
  title: string
  items: ItemSummary[]
}

type ShelfRow = HomeRow | LibraryRow | WatchingRow

function rowViewAll(row: ShelfRow) {
  if (row.kind === "watching") return undefined
  if (row.kind === "library") return libraryPath(row.id, new URLSearchParams({ sort: row.sort }))
  if (row.kind === "genre") return `/library?kind=Movie,Series&genre=${encodeURIComponent(row.id)}&sort=rating`
  if (row.kind === "collection") return `/collections/mine/${encodeURIComponent(row.id)}`
  switch (row.id) {
    case "recentlyAdded": return "/library?kind=Movie&sort=added"
    case "latestMovies": return "/library?kind=Movie&sort=year"
    case "latestShows": return "/library?kind=Series&sort=year"
    case "myList": return "/library?favorite=true"
    default: return undefined
  }
}

function Row({
  row,
  landscape = false,
  defer = false,
  lazyOffscreen = false,
}: {
  row: ShelfRow
  landscape?: boolean
  defer?: boolean
  lazyOffscreen?: boolean
}) {
  const { placeholderRef, revealed } = useShelfReveal(defer)
  if (!row.items.length) return null
  return (
    <MediaRail
      title={row.title}
      viewAll={rowViewAll(row)}
      viewAllState={row.kind === "library" ? EPHEMERAL_LIBRARY_STATE : undefined}
      itemCount={row.items.length}
      resetKey={row.items[0]?.id}
      deferred={!revealed}
      landscape={landscape}
      placeholderRef={placeholderRef}
    >
      {revealed ? row.items.map((item, index) => (
        <MediaCard
          key={item.id}
          item={item}
          landscape={landscape}
          lazyImage={lazyOffscreen || index >= EAGER_RAIL_CARDS}
          className="home-media-card shrink-0 snap-start"
        />
      )) : null}
    </MediaRail>
  )
}

function LibraryShelf({
  element,
  latest,
  pending,
  defer,
  lazyOffscreen,
}: {
  element: HomeElement
  latest: LibraryLatest | undefined
  pending: boolean
  defer: boolean
  lazyOffscreen: boolean
}) {
  if (pending) return <RowSkeleton />
  return latest
    ? (
      <Row
        row={{ kind: "library", id: element.id, title: element.label, items: latest.items, sort: latest.sort }}
        defer={defer}
        lazyOffscreen={lazyOffscreen}
      />
    )
    : null
}

function RowSkeleton({ landscape = false }: { landscape?: boolean }) {
  return <section className="flex flex-col gap-3"><Skeleton className="mx-6 h-6 w-44 sm:mx-10 lg:mx-14" /><div className="flex gap-[var(--card-gap)] overflow-hidden px-6 sm:px-10 lg:px-14">{Array.from({ length: 7 }, (_, index) => <Skeleton key={index} className={landscape ? "h-landscape-h w-landscape-w shrink-0 rounded-lg" : "h-poster-h w-poster-w shrink-0 rounded-lg"} />)}</div></section>
}

function HomeSkeleton() {
  return <div className="flex h-full flex-col gap-9"><div className="relative flex h-1/2 min-h-[30rem] shrink-0 items-end px-10 pb-28"><Skeleton className="absolute inset-0 rounded-none" /></div><div className="-mt-20 flex flex-col gap-9 pb-12"><RowSkeleton landscape /><RowSkeleton /></div></div>
}

function EmptyHome() {
  const { t } = useI18n()
  const libraries = useLibraries().data?.libraries ?? []
  const movies = firstLibraryOf(libraries, "movies")
  const shows = firstLibraryOf(libraries, "shows")
  return <div className="flex min-h-full items-center justify-center px-6 py-16"><div className="flex max-w-lg flex-col items-center gap-5 text-center"><div className="flex size-16 items-center justify-center rounded-full bg-secondary"><Film className="size-7 text-muted-foreground" /></div><div className="space-y-2"><h1 className="text-2xl font-semibold tracking-tight">{t("home.empty.title")}</h1><p className="text-sm leading-relaxed text-muted-foreground">{t("home.empty.description")}</p></div><div className="flex flex-wrap justify-center gap-2">{movies && <Button asChild><Link to={libraryPath(movies.id)}><Film />{t("home.empty.browseMovies")}</Link></Button>}{shows && <Button variant="secondary" asChild><Link to={libraryPath(shows.id)}><Tv />{t("home.empty.browseSeries")}</Link></Button>}</div></div></div>
}

function DisabledHome() {
  const { t } = useI18n()
  return <div className="flex min-h-full items-center justify-center px-6 py-16"><div className="flex max-w-lg flex-col items-center gap-5 text-center"><Settings2 className="size-10 text-muted-foreground" /><div className="space-y-2"><h1 className="text-2xl font-semibold tracking-tight">{t("home.disabled.title")}</h1><p className="text-sm text-muted-foreground">{t("home.disabled.description")}</p></div><Button asChild><Link to="/settings/home">{t("home.disabled.configure")}</Link></Button></div></div>
}

function matches(row: HomeRow, element: HomeElement) {
  return row.kind === element.kind && row.id === element.id
}

type RenderableShelf =
  | { kind: "row"; key: string; row: ShelfRow; landscape: boolean }
  | { kind: "upcoming"; key: string; entries: UpcomingShelfEntry[] }
  | { kind: "library"; key: string; element: HomeElement; latest: LibraryLatest | undefined; pending: boolean }

function HomeShelves({
  renderable,
  eagerShelfCount,
  hasBillboard,
}: {
  renderable: RenderableShelf[]
  eagerShelfCount: number
  hasBillboard: boolean
}) {
  const deferredCount = Math.max(0, renderable.length - eagerShelfCount)
  const [idleRevealed, setIdleRevealed] = useState(0)

  useEffect(() => {
    if (idleRevealed >= deferredCount || !isIntersectionObserverSupported()) return
    let cancelled = false
    let cancelInner: (() => void) | null = null
    const rafId = window.requestAnimationFrame(() => {
      if (cancelled) return
      const revealNext = () => {
        if (!cancelled) setIdleRevealed((count) => count + 1)
      }
      if (typeof window.requestIdleCallback === "function") {
        const idleId = window.requestIdleCallback(revealNext, { timeout: 120 })
        cancelInner = () => window.cancelIdleCallback(idleId)
      } else {
        const timerId = window.setTimeout(revealNext, 32)
        cancelInner = () => window.clearTimeout(timerId)
      }
    })
    return () => {
      cancelled = true
      window.cancelAnimationFrame(rafId)
      cancelInner?.()
    }
  }, [idleRevealed, deferredCount])

  return (
    <div className={cn("relative z-10 flex flex-col gap-9 pb-12", hasBillboard && "-mt-20")}>
      {renderable.map((entry, index) => {
        const offFold = index >= eagerShelfCount
        const defer = index >= eagerShelfCount + idleRevealed
        switch (entry.kind) {
          case "upcoming":
            return <UpcomingRow key={entry.key} entries={entry.entries} defer={defer} lazyOffscreen={offFold} />
          case "library":
            return (
              <LibraryShelf
                key={entry.key}
                element={entry.element}
                latest={entry.latest}
                pending={entry.pending}
                defer={defer}
                lazyOffscreen={offFold}
              />
            )
          case "row":
            return (
              <Row
                key={entry.key}
                row={entry.row}
                landscape={entry.landscape}
                defer={defer}
                lazyOffscreen={offFold}
              />
            )
        }
      })}
    </div>
  )
}

export default function Home() {
  const { t } = useI18n()
  const home = useHome()
  const configuration = home.data?.configuration
  const shown = configuration?.elements.filter((element) => element.available && element.enabled) ?? []
  const shelves = useLibraryShelves(shown.filter((element) => element.kind === "library").map((element) => element.id))
  const watching = configuration?.elements.find((element) => element.kind === "builtIn" && element.id === "watching")
  const upcomingElement = configuration?.elements.find((element) => element.kind === "builtIn" && element.id === "upcoming")
  const watchingEnabled = Boolean(watching?.enabled && watching.available)
  const nextUpEnabled = Boolean(watchingEnabled && configuration?.watching.nextUp)
  const resume = useHomeResume(nextUpEnabled)
  const billboardEnabled = Boolean(configuration?.billboard)
  const billboard = useBillboard(billboardEnabled)
  const [releaseWindow] = useState(upcomingWindow)
  const calendar = useReleaseCalendar(
    releaseWindow.start,
    releaseWindow.end,
    Boolean(upcomingElement?.enabled && upcomingElement.available),
  )
  const upcoming = useMemo(() => upcomingEntries(calendar.data?.entries ?? [], releaseWindow.today), [calendar.data?.entries, releaseWindow.today])

  if (home.error && !home.data) return <div className="p-6 sm:p-10 lg:p-14"><PageErrorState title={t("home.error.title")} description={home.error.message} action={<Button variant="outline" onClick={() => void home.refetch()}>{t("common.tryAgain")}</Button>} /></div>
  if (home.isPending || !configuration) return <HomeSkeleton />

  const configured = configuration.billboard || shown.length > 0
  if (!configured) return <DisabledHome />

  const continueWatching = configuration.watching.continueWatching
    ? resume.data?.continueWatching ?? home.data.continueWatching
    : []
  const nextUp = configuration.watching.nextUp ? resume.data?.nextUp ?? [] : []
  const featured = billboardEnabled ? billboard.data?.items ?? [] : []
  const shelvesPending = [...shelves.values()].some((shelf) => shelf.isPending)
  const hasShelves = [...shelves.values()].some((shelf) => Boolean(shelf.data?.items.length))
  const hasRows = home.data.rows.length > 0 || continueWatching.length > 0 || nextUp.length > 0 || upcoming.length > 0 || hasShelves
  if (!featured.length && !hasRows && !shelvesPending) return <EmptyHome />

  const renderable: RenderableShelf[] = []
  for (const element of shown) {
    if (element.kind === "builtIn" && element.id === "watching") {
      if (configuration.watching.combine) {
        const combined = [...continueWatching, ...nextUp]
        if (combined.length > 0) {
          renderable.push({ kind: "row", key: "watching", row: { kind: "watching", title: t("home.row.watching"), items: combined }, landscape: true })
        }
      } else {
        if (continueWatching.length > 0) {
          renderable.push({ kind: "row", key: "watching:continue", row: { kind: "watching", title: t("home.row.continueWatching"), items: continueWatching }, landscape: true })
        }
        if (nextUp.length > 0) {
          renderable.push({ kind: "row", key: "watching:nextup", row: { kind: "watching", title: t("home.row.nextUp"), items: nextUp }, landscape: true })
        }
      }
      continue
    }
    if (element.kind === "builtIn" && element.id === "upcoming") {
      if (upcoming.length > 0) {
        renderable.push({ kind: "upcoming", key: "upcoming", entries: upcoming })
      }
      continue
    }
    if (element.kind === "library") {
      const shelf = shelves.get(element.id)
      if (shelf?.isPending || shelf?.data?.items.length) {
        renderable.push({
          kind: "library",
          key: `library:${element.id}`,
          element,
          latest: shelf?.data,
          pending: Boolean(shelf?.isPending),
        })
      }
      continue
    }
    const row = home.data.rows.find((candidate) => matches(candidate, element))
    if (row && row.items.length > 0) {
      renderable.push({
        kind: "row",
        key: `${element.kind}:${element.id}`,
        row,
        landscape: row.kind === "builtIn" && row.id === "recentlyAddedShows",
      })
    }
  }

  const eagerShelfCount = featured.length > 0 ? 3 : 4

  return (
    <div className="home-page flex h-full flex-col">
      {featured.length > 0 && <Billboard items={featured} />}
      <HomeShelves renderable={renderable} eagerShelfCount={eagerShelfCount} hasBillboard={featured.length > 0} />
    </div>
  )
}
