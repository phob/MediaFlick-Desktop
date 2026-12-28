import {
  ArrowLeft,
  Bookmark,
  ExternalLink,
  Eye,
  EyeOff,
  Filter,
  Globe,
  Loader2,
  PlusCircle,
  SearchX,
  Sparkles,
  Square,
  Trash2,
  Undo2,
} from "lucide-react"
import { useMemo, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { PageEmptyState, PageErrorState } from "@/components/PageHeader"
import { SeerrCard } from "@/components/seerr/SeerrCard"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Pressable } from "@/components/ui/pressable"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { api, type AskTitle, type DiscoveryRunSnapshot, type SeerrMediaType } from "@/lib/api"
import { installDiscoveryDetail, useDiscoveryDetail, useDismissTitle } from "@/lib/discovery-queries"
import { useI18n } from "@/lib/i18n"
import { queryKeys } from "@/lib/query-client"
import { useSeerrStatus } from "@/lib/seerr-queries"
import { cn } from "@/lib/utils"

type SortMode = "rating" | "match" | "newest" | "oldest"
type MediaFilter = "all" | SeerrMediaType
type LibraryFilter = "all" | "outside" | "library"

const PRIOR_MEAN = 6.5
const PRIOR_VOTES = 120

function weightedRating(title: AskTitle): number | null {
  if (!title.voteAverage || !Number.isFinite(title.voteAverage) || title.voteAverage <= 0) {
    return null
  }
  if (title.voteCount !== null && title.voteCount >= 0) {
    return (title.voteCount * title.voteAverage + PRIOR_VOTES * PRIOR_MEAN) / (title.voteCount + PRIOR_VOTES)
  }
  return title.voteAverage
}

function sortTitles(titles: AskTitle[], sort: SortMode): AskTitle[] {
  const copy = [...titles]
  copy.sort((left, right) => {
    if (sort === "match") {
      if (right.fit !== left.fit) return right.fit - left.fit
      return (weightedRating(right) ?? -1) - (weightedRating(left) ?? -1)
    }
    if (sort === "newest") return (right.year ?? -Infinity) - (left.year ?? -Infinity)
    if (sort === "oldest") return (left.year ?? Infinity) - (right.year ?? Infinity)
    const r = weightedRating(right)
    const l = weightedRating(left)
    if (r === null && l === null) return 0
    if (r === null) return -1
    if (l === null) return 1
    return r - l
  })
  return copy
}

function runStatusLabel(run: DiscoveryRunSnapshot, t: ReturnType<typeof useI18n>["t"]) {
  if (run.statusQuery) return t("discover.ask.searchingQuery", { query: run.statusQuery })
  switch (run.phase) {
    case "planning":
      return t("discover.ask.phasePlanning")
    case "researching":
      return t("discover.ask.phaseResearching")
    case "deepening":
      return t("discover.ask.phaseDeepening")
    case "verifying":
      return t("discover.ask.phaseVerifying")
    default:
      return t("discover.ask.phaseResearching")
  }
}

export default function DiscoveryPage() {
  const { id } = useParams<{ id: string }>()
  const { t } = useI18n()
  const navigate = useNavigate()
  const cache = useQueryClient()
  const detailQuery = useDiscoveryDetail(id)
  const seerrStatus = useSeerrStatus()
  const dismiss = useDismissTitle()

  const [change, setChange] = useState("")
  const [format, setFormat] = useState<MediaFilter>("all")
  const [library, setLibrary] = useState<LibraryFilter>("all")
  const [decade, setDecade] = useState<string>("all")
  const [minRating, setMinRating] = useState<number>(0)
  const [hideWatched, setHideWatched] = useState<boolean>(true)
  const [sort, setSort] = useState<SortMode>("rating")
  const [showSources, setShowSources] = useState(false)

  const requireDiscoveryId = () => {
    if (!id) throw new Error("missing discovery id")
    return id
  }

  const toggleSave = useMutation({
    mutationFn: (saved: boolean) => api.discovery.update(requireDiscoveryId(), { saved }),
    onSuccess: (updated) => {
      cache.setQueryData(queryKeys.discoveryDetail(updated.discovery.id), updated)
      void cache.invalidateQueries({ queryKey: queryKeys.discoveries, exact: true })
    },
  })

  const refine = useMutation({
    mutationFn: (instruction: string) =>
      api.discovery.refine(requireDiscoveryId(), { change: instruction, webSearch: null }),
    onSuccess: (updated) => {
      setChange("")
      installDiscoveryDetail(cache, updated)
      void cache.invalidateQueries({ queryKey: queryKeys.discoveries, exact: true })
    },
  })

  const deepen = useMutation({
    mutationFn: () => api.discovery.deepen(requireDiscoveryId()),
    onSuccess: (updated) => {
      installDiscoveryDetail(cache, updated)
      void cache.invalidateQueries({ queryKey: queryKeys.discoveries, exact: true })
    },
  })

  const undo = useMutation({
    mutationFn: () => api.discovery.undo(requireDiscoveryId()),
    onSuccess: (updated) => {
      cache.setQueryData(queryKeys.discoveryDetail(updated.discovery.id), updated)
      void cache.invalidateQueries({ queryKey: queryKeys.discoveries, exact: true })
    },
  })

  const stop = useMutation({
    mutationFn: () => api.discovery.stop(requireDiscoveryId()),
  })

  const remove = useMutation({
    mutationFn: () => api.discovery.remove(requireDiscoveryId()),
    onSuccess: () => {
      if (id) cache.removeQueries({ queryKey: queryKeys.discoveryDetail(id) })
      void cache.invalidateQueries({ queryKey: queryKeys.discoveries, exact: true })
      void navigate("/discover?row=ask", { replace: true })
    },
  })

  const discovery = detailQuery.data?.discovery
  const activeRun = detailQuery.data?.activeRun ?? null
  const canUndo = detailQuery.data?.canUndo ?? false
  const running = Boolean(activeRun)

  const decades = useMemo(() => {
    const set = new Set<number>()
    for (const item of discovery?.titles ?? []) {
      if (item.year) set.add(Math.floor(item.year / 10) * 10)
    }
    return [...set].sort((a, b) => b - a)
  }, [discovery?.titles])

  const filtered = useMemo(() => {
    const raw = discovery?.titles ?? []
    const matched = raw.filter((item) => {
      if (hideWatched && item.played) return false
      if (format !== "all" && item.mediaType !== format) return false
      if (library === "library" && !item.libraryItemId) return false
      if (library === "outside" && item.libraryItemId) return false
      if (decade !== "all") {
        const start = Number(decade)
        if (!item.year || item.year < start || item.year > start + 9) return false
      }
      if (minRating > 0 && (item.voteAverage ?? 0) < minRating) return false
      return true
    })
    return sortTitles(matched, sort)
  }, [discovery?.titles, hideWatched, format, library, decade, minRating, sort])

  if (detailQuery.isPending) {
    return (
      <div className="flex flex-col gap-6 px-6 py-8 sm:px-10 lg:px-14">
        <Skeleton className="h-9 w-72 rounded-lg" />
        <div className="flex flex-wrap gap-[var(--card-gap)]">
          {Array.from({ length: 12 }, (_, index) => (
            <Skeleton key={index} className="h-poster-h w-poster-w shrink-0 rounded-lg" />
          ))}
        </div>
      </div>
    )
  }

  if (detailQuery.error || !discovery) {
    return (
      <div className="px-6 py-10 sm:px-10 lg:px-14">
        <PageErrorState
          title={t("discover.ask.errorTitle")}
          description={detailQuery.error?.message ?? t("common.nothingFound")}
          action={
            <Button asChild variant="outline">
              <Link to="/discover?row=ask">{t("sidebar.nav.discover")}</Link>
            </Button>
          }
        />
      </div>
    )
  }

  const totalCount = discovery.titles.length
  const actionError = refine.error ?? deepen.error ?? undo.error

  return (
    <div className="flex min-h-full min-w-0 flex-col gap-6 px-6 py-8 pb-14 sm:px-10 lg:px-14">
      <div className="flex flex-col gap-3">
        <Link
          to="/discover?row=ask"
          className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground transition hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          {t("sidebar.nav.discover")}
        </Link>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{discovery.name}</h1>
            <p className="text-sm text-muted-foreground">{discovery.prompts[0]}</p>
            {discovery.prompts.length > 1 ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {discovery.prompts.slice(1).map((step, index) => (
                  <span
                    key={index}
                    className="rounded-full border border-hairline bg-card px-2.5 py-0.5 text-xs text-muted-foreground"
                  >
                    {step}
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant={discovery.saved ? "default" : "outline"}
              size="sm"
              disabled={toggleSave.isPending}
              onClick={() => toggleSave.mutate(!discovery.saved)}
            >
              <Bookmark className={cn("size-4", discovery.saved && "fill-current")} />
              {discovery.saved ? t("discover.ask.saved") : t("discover.ask.save")}
            </Button>
            {!running && discovery.scope === "all" && totalCount < 100 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={deepen.isPending}
                onClick={() => deepen.mutate()}
              >
                <PlusCircle className="size-4" />
                {t("discover.ask.findMore")}
              </Button>
            ) : null}
            {canUndo && !running ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={undo.isPending}
                onClick={() => undo.mutate()}
              >
                <Undo2 className="size-4" />
                {t("settings.collections.undo")}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("discover.ask.deleteAria", { name: discovery.name })}
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </div>
      </div>

      {activeRun ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/40 bg-primary/10 px-4 py-3"
        >
          <div className="flex items-center gap-3 text-sm">
            <Loader2 className="size-4 shrink-0 animate-spin text-primary" />
            <span className="font-medium">{runStatusLabel(activeRun, t)}</span>
            <span className="text-muted-foreground">
              {t("discover.ask.progressCounts", {
                found: activeRun.confirmed,
                checked: activeRun.checked,
              })}
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
          >
            <Square className="size-3.5 fill-current" />
            {t("discover.ask.stop")}
          </Button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        {discovery.prompts.length < 12 ? (
          <form
            className="flex min-w-0 flex-1 max-w-2xl gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              const next = change.trim()
              if (!next || running || refine.isPending) return
              refine.mutate(next)
            }}
          >
            <Input
              value={change}
              onChange={(event) => setChange(event.target.value)}
              placeholder={t("discover.ask.changePlaceholder")}
              aria-label={t("discover.ask.changeAria")}
              maxLength={500}
              disabled={running}
              className="border-edge bg-field"
            />
            <Button
              type="submit"
              variant="secondary"
              disabled={!change.trim() || running || refine.isPending}
            >
              <Sparkles className="size-4" />
              {t("discover.ask.change")}
            </Button>
          </form>
        ) : null}

        {discovery.sources.length > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShowSources((value) => !value)}
          >
            <Globe className="size-4" />
            {t("discover.ask.sourcesCount", { count: discovery.sources.length })}
          </Button>
        ) : null}

        {discovery.webSearchNote ? (
          <span className="rounded-full border border-hairline bg-card px-2.5 py-1 text-xs text-muted-foreground">
            {discovery.webSearchNote}
          </span>
        ) : null}
      </div>

      {showSources && discovery.sources.length > 0 ? (
        <div className="flex flex-wrap gap-2 rounded-xl border border-hairline bg-card/60 p-3">
          {discovery.sources.map((source) => (
            <a
              key={source.url}
              href={source.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex max-w-xs items-center gap-1.5 rounded-full border border-edge bg-field px-3 py-1 text-xs text-foreground/85 transition hover:border-primary/50 hover:text-primary"
            >
              <span className="truncate">{source.title}</span>
              <ExternalLink className="size-3 shrink-0" />
            </a>
          ))}
        </div>
      ) : null}

      {actionError ? (
        <p role="alert" className="text-sm text-destructive">
          {actionError.message}
        </p>
      ) : null}

      <div className="flex flex-wrap items-end justify-between gap-3 border-y border-hairline bg-card/40 px-4 py-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="mr-1 flex h-10 items-center gap-2 text-sm font-medium text-foreground/80">
            <Filter className="size-4 text-primary" />
            {t("discover.refine")}
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="data-label text-muted-foreground">{t("discover.sort")}</span>
            <Select value={sort} onValueChange={(value) => setSort(value as SortMode)}>
              <SelectTrigger className="h-10 min-w-36 border-edge bg-field">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="rating">{t("discover.sort.rating")}</SelectItem>
                <SelectItem value="match">{t("discover.ask.sortMatch")}</SelectItem>
                <SelectItem value="newest">{t("discover.sort.newest")}</SelectItem>
                <SelectItem value="oldest">{t("discover.ask.sortOldest")}</SelectItem>
              </SelectContent>
            </Select>
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="data-label text-muted-foreground">{t("discover.format")}</span>
            <Select value={format} onValueChange={(value) => setFormat(value as MediaFilter)}>
              <SelectTrigger className="h-10 min-w-32 border-edge bg-field">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("discover.format.all")}</SelectItem>
                <SelectItem value="movie">{t("browse.movies")}</SelectItem>
                <SelectItem value="tv">{t("browse.series")}</SelectItem>
              </SelectContent>
            </Select>
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="data-label text-muted-foreground">{t("browse.library")}</span>
            <Select value={library} onValueChange={(value) => setLibrary(value as LibraryFilter)}>
              <SelectTrigger className="h-10 min-w-40 border-edge bg-field">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("libraryFilters.allTitles")}</SelectItem>
                <SelectItem value="outside">{t("discover.availability.outside")}</SelectItem>
                <SelectItem value="library">{t("discover.availability.library")}</SelectItem>
              </SelectContent>
            </Select>
          </label>

          {decades.length > 1 ? (
            <label className="flex flex-col gap-1.5">
              <span className="data-label text-muted-foreground">{t("libraryFilters.releaseDecade")}</span>
              <Select value={decade} onValueChange={setDecade}>
                <SelectTrigger className="h-10 min-w-36 border-edge bg-field">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("libraryFilters.anyDecade")}</SelectItem>
                  {decades.map((value) => (
                    <SelectItem key={value} value={String(value)}>
                      {t("libraryFilters.decade", { decade: value })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          ) : null}

          <label className="flex flex-col gap-1.5">
            <span className="data-label text-muted-foreground">{t("discover.minimumScore")}</span>
            <Select value={String(minRating)} onValueChange={(value) => setMinRating(Number(value))}>
              <SelectTrigger className="h-10 min-w-28 border-edge bg-field">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="0">{t("discover.score.any")}</SelectItem>
                <SelectItem value="6">{t("discover.score.60")}</SelectItem>
                <SelectItem value="7">{t("discover.score.70")}</SelectItem>
                <SelectItem value="8">{t("discover.score.80")}</SelectItem>
              </SelectContent>
            </Select>
          </label>

          <Pressable
            aria-pressed={!hideWatched}
            onClick={() => setHideWatched((value) => !value)}
            className={cn(
              "inline-flex h-10 items-center gap-1.5 rounded-media border px-3 text-sm transition",
              !hideWatched
                ? "border-primary/50 bg-primary/15 text-foreground"
                : "border-edge bg-field text-muted-foreground hover:text-foreground",
            )}
          >
            {hideWatched ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            {hideWatched ? t("discover.ask.watchedHidden") : t("discover.ask.watchedShown")}
          </Pressable>
        </div>

        <span className="data-label text-muted-foreground">
          {filtered.length === totalCount
            ? t("discover.ask.totalCount", { count: totalCount })
            : t("discover.ask.filteredCount", { shown: filtered.length, total: totalCount })}
        </span>
      </div>

      {filtered.length === 0 && running ? (
        <div aria-hidden className="flex flex-wrap gap-[var(--card-gap)]">
          {Array.from({ length: 12 }, (_, index) => (
            <Skeleton key={index} className="h-poster-h w-poster-w shrink-0 rounded-lg" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <PageEmptyState icon={<SearchX className="size-6" />} title={t("common.nothingFound")} />
      ) : (
        <div className="flex flex-wrap gap-x-[var(--card-gap)] gap-y-6">
          {filtered.map((title) => (
            <SeerrCard
              key={`${title.mediaType}-${title.tmdbId}`}
              result={title}
              note={title.reason}
              capabilities={seerrStatus.data?.capabilities}
              onDismiss={dismiss}
            />
          ))}
        </div>
      )}
    </div>
  )
}
