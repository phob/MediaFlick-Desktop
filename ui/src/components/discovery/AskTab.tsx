import {
  ArrowRight,
  Bookmark,
  Globe,
  Heart,
  Library,
  Loader2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react"
import { useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Pressable } from "@/components/ui/pressable"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import {
  api,
  seerrImageUrl,
  type DiscoveryScope,
  type DiscoverySummary,
} from "@/lib/api"
import {
  installDiscoveryDetail,
  useAiSettings,
  useDiscoveries,
  useDiscoveryDraft,
  useTastePreview,
} from "@/lib/discovery-queries"
import { useI18n } from "@/lib/i18n"
import { queryKeys } from "@/lib/query-client"
import { cn } from "@/lib/utils"

const MAX_PROMPT_CHARS = 500

function DiscoveryCard({
  item,
  running,
  onToggleSave,
  onDelete,
}: {
  item: DiscoverySummary
  running: boolean
  onToggleSave: (item: DiscoverySummary) => void
  onDelete: (id: string) => void
}) {
  const { t } = useI18n()
  const artwork = item.artworkPaths
    .map((path) => seerrImageUrl(path, "w500"))
    .filter((url): url is string => Boolean(url))

  return (
    <div className="group relative flex flex-col overflow-hidden rounded-xl border border-edge bg-card transition hover:border-primary/50">
      <Link
        to={`/discover/d/${item.id}`}
        className="flex flex-1 flex-col outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="relative h-32 w-full overflow-hidden bg-field">
          {artwork.length >= 2 ? (
            <div className="grid h-full w-full grid-cols-2 gap-px bg-background/40">
              {artwork.slice(0, 2).map((src, index) => (
                <img
                  key={index}
                  src={src}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="media-backdrop-image h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                />
              ))}
            </div>
          ) : artwork[0] ? (
            <img
              src={artwork[0]}
              alt=""
              loading="lazy"
              decoding="async"
              className="media-backdrop-image h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
            />
          ) : (
            <div className="h-full w-full bg-[radial-gradient(circle_at_25%_20%,color-mix(in_srgb,var(--primary)_28%,transparent),transparent_60%),linear-gradient(135deg,var(--card),var(--background))]" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-scrim via-scrim/45 to-transparent" />
          <div className="absolute inset-x-3 bottom-2.5 flex items-end justify-between gap-2">
            <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-foreground">
              {item.name}
            </h3>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-background/80 px-2 py-0.5 text-xs font-medium text-foreground/90 backdrop-blur-sm">
              {running ? <Loader2 className="size-3 animate-spin text-primary" /> : null}
              {item.titleCount}
            </span>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground">
          <span className="truncate">{item.prompt}</span>
          {item.scope === "library" ? (
            <Library className="size-3.5 shrink-0 text-primary" aria-hidden />
          ) : null}
        </div>
      </Link>
      <div className="absolute top-2 right-2 flex items-center gap-1">
        <Pressable
          aria-label={item.saved ? t("discover.ask.unsaveAria", { name: item.name }) : t("discover.ask.saveAria", { name: item.name })}
          aria-pressed={item.saved}
          onClick={() => onToggleSave(item)}
          className={cn(
            "grid size-8 place-items-center rounded-media border border-edge bg-background/85 backdrop-blur-sm transition",
            item.saved
              ? "border-primary/50 text-primary opacity-100"
              : "text-foreground/80 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-primary",
          )}
        >
          <Bookmark className={cn("size-4", item.saved && "fill-current")} />
        </Pressable>
        <Pressable
          aria-label={t("discover.ask.deleteAria", { name: item.name })}
          onClick={() => onDelete(item.id)}
          className="grid size-8 place-items-center rounded-media border border-edge bg-background/85 text-foreground/80 opacity-0 backdrop-blur-sm transition hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
        >
          <Trash2 className="size-4" />
        </Pressable>
      </div>
    </div>
  )
}

export function AskTab() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const cache = useQueryClient()
  const ai = useAiSettings(true)
  const configured = ai.data?.configured === true
  const activeProvider = ai.data?.providers.find((entry) => entry.kind === ai.data?.activeProvider)
  const supportsWebSearch = activeProvider?.supportsWebSearch === true

  const [draft, setDraft] = useDiscoveryDraft()
  const [webSearchOverride, setWebSearchOverride] = useState<boolean | null>(null)
  const [useTaste, setUseTaste] = useState(false)
  const [showTasteList, setShowTasteList] = useState(false)
  const [shelfFilter, setShelfFilter] = useState<"all" | "saved">("all")
  const [composing, setComposing] = useState(false)

  const webSearch = supportsWebSearch ? (webSearchOverride ?? activeProvider?.webSearch ?? true) : false
  const tastePreview = useTastePreview(configured && (useTaste || showTasteList))
  const discoveries = useDiscoveries(true)

  const start = useMutation({
    mutationFn: (promptText: string) =>
      api.discovery.start({
        prompt: promptText,
        scope: draft.scope,
        webSearch: supportsWebSearch ? webSearch : false,
        useTaste: draft.scope === "all" && useTaste,
        seedTitle: draft.seedTitle,
      }),
    onSuccess: (detail) => {
      installDiscoveryDetail(cache, detail)
      void cache.invalidateQueries({ queryKey: queryKeys.discoveries, exact: true })
      setDraft({ prompt: "", seedTitle: null, scope: "all" })
      void navigate(`/discover/d/${detail.discovery.id}`)
    },
  })

  const toggleSave = useMutation({
    mutationFn: (item: DiscoverySummary) =>
      api.discovery.update(item.id, { saved: !item.saved }),
    onSuccess: (detail) => {
      cache.setQueryData(queryKeys.discoveryDetail(detail.discovery.id), detail)
      void cache.invalidateQueries({ queryKey: queryKeys.discoveries, exact: true })
    },
  })

  const remove = useMutation({
    mutationFn: (id: string) => api.discovery.remove(id),
    onSuccess: (_res, id) => {
      cache.removeQueries({ queryKey: queryKeys.discoveryDetail(id) })
      void cache.invalidateQueries({ queryKey: queryKeys.discoveries, exact: true })
    },
  })

  if (ai.isPending) {
    return <Skeleton className="h-44 w-full max-w-4xl rounded-2xl" />
  }

  const submit = (raw = draft.prompt) => {
    const promptText = raw.trim()
    if (!promptText || start.isPending) return
    start.mutate(promptText)
  }

  const allItems = discoveries.data?.items
  const savedCount = allItems ? allItems.filter((item) => item.saved).length : 0
  const visibleItems = allItems
    ? shelfFilter === "saved"
      ? allItems.filter((item) => item.saved)
      : allItems
    : null
  const activeRunId = discoveries.data?.activeRun?.discoveryId

  return (
    <div className="flex flex-col gap-8">
      {!configured ? (
        <div className="flex max-w-2xl flex-col items-start gap-4 rounded-2xl border border-edge bg-card/60 p-6">
          <div className="flex items-center gap-2 text-base font-semibold">
            <Sparkles className="size-5 text-primary" />
            <span>{t("discover.ask.setupTitle")}</span>
          </div>
          <Button asChild>
            <Link to="/settings/integrations/ai">{t("discover.ask.setupAction")}</Link>
          </Button>
        </div>
      ) : (
        <div className="max-w-4xl rounded-2xl border border-edge bg-field p-4 shadow-lg shadow-scrim/15 focus-within:border-primary/60">
        {draft.seedTitle ? (
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/15 py-1 pr-2 pl-3 text-xs font-medium">
              {t("discover.ask.likeSeed", { title: draft.seedTitle })}
              <Pressable
                aria-label={t("discover.clearSearchAria")}
                onClick={() => setDraft({ seedTitle: null })}
                className="rounded-full p-0.5 hover:bg-background/40"
              >
                <X className="size-3" />
              </Pressable>
            </span>
          </div>
        ) : null}

        <Textarea
          rows={3}
          value={draft.prompt}
          maxLength={MAX_PROMPT_CHARS}
          aria-label={t("discover.ask.composerAria")}
          placeholder={t("discover.ask.composerPlaceholder")}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onChange={(event) => {
            setDraft({ prompt: event.target.value })
            if (start.error) start.reset()
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !composing) {
              event.preventDefault()
              submit(event.currentTarget.value)
            }
          }}
          className="min-h-20 w-full resize-none border-0 bg-transparent p-0 text-base leading-relaxed text-foreground shadow-none focus-visible:ring-0 placeholder:text-muted-foreground/75"
        />

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3">
          <div className="flex flex-wrap items-center gap-2">
            {supportsWebSearch && draft.scope === "all" ? (
              <Pressable
                aria-pressed={webSearch}
                onClick={() => setWebSearchOverride(!webSearch)}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition",
                  webSearch
                    ? "border-primary/50 bg-primary/15 text-foreground"
                    : "border-edge text-muted-foreground hover:text-foreground",
                )}
              >
                <Globe className="size-3.5" />
                {t("discover.ask.webSearch")}
              </Pressable>
            ) : null}

            {draft.scope === "all" ? (
              <div className="inline-flex items-center">
                <Pressable
                  aria-pressed={useTaste}
                  onClick={() => setUseTaste((value) => !value)}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-l-full border px-3 text-xs font-medium transition",
                    useTaste
                      ? "border-primary/50 bg-primary/15 text-foreground"
                      : "border-edge text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Heart className={cn("size-3.5", useTaste && "fill-current text-primary")} />
                  {t("discover.ask.myTaste")}
                </Pressable>
                <Pressable
                  aria-expanded={showTasteList}
                  onClick={() => setShowTasteList((value) => !value)}
                  className="inline-flex h-8 items-center rounded-r-full border border-l-0 border-edge px-2 text-xs text-muted-foreground hover:text-foreground"
                >
                  {t("discover.ask.previewTaste")}
                </Pressable>
              </div>
            ) : null}

            <div className="inline-flex rounded-full border border-edge p-0.5 text-xs">
              {(["all", "library"] as const).map((scope: DiscoveryScope) => (
                <Pressable
                  key={scope}
                  aria-pressed={draft.scope === scope}
                  onClick={() => setDraft({ scope })}
                  className={cn(
                    "rounded-full px-2.5 py-1 font-medium transition",
                    draft.scope === scope
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {scope === "all" ? t("libraryFilters.allTitles") : t("discover.availability.library")}
                </Pressable>
              ))}
            </div>
          </div>

          <Button
            type="button"
            disabled={!draft.prompt.trim() || start.isPending}
            onClick={() => submit()}
            className="rounded-xl"
          >
            {start.isPending ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
            {t("discover.ask.submit")}
            <ArrowRight className="size-4" />
          </Button>
        </div>

        {showTasteList && draft.scope === "all" ? (
          <div className="mt-3 rounded-lg border border-hairline bg-background/60 p-3 text-xs text-muted-foreground">
            {tastePreview.isPending ? (
              <span>{t("common.loading")}</span>
            ) : tastePreview.data?.items.length ? (
              <div className="flex flex-wrap gap-1.5">
                {tastePreview.data.items.map((item, index) => (
                  <span key={index} className="rounded-md bg-card px-2 py-0.5 text-foreground/85">
                    {item.year ? `${item.title} (${item.year})` : item.title}
                  </span>
                ))}
              </div>
            ) : (
              <span>{t("discover.forYou.emptyTitle")}</span>
            )}
          </div>
        ) : null}

        {start.error ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {start.error.message}
          </p>
        ) : null}
        </div>
      )}

      {discoveries.error && !allItems ? (
        <p role="alert" className="text-sm text-destructive">
          {discoveries.error.message}
        </p>
      ) : allItems && visibleItems && allItems.length > 0 ? (
        <section className="flex flex-col gap-4" aria-labelledby="discoveries-heading">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="rail-marker" aria-hidden />
              <h2 id="discoveries-heading" className="text-base font-semibold tracking-tight sm:text-lg">
                {t("discover.ask.yourDiscoveries")}
              </h2>
            </div>
            {savedCount > 0 ? (
              <div className="inline-flex rounded-full border border-edge bg-field p-0.5 text-xs">
                <Pressable
                  aria-pressed={shelfFilter === "all"}
                  onClick={() => setShelfFilter("all")}
                  className={cn(
                    "rounded-full px-3 py-1 font-medium transition",
                    shelfFilter === "all" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t("discover.ask.recentTab")} ({allItems.length})
                </Pressable>
                <Pressable
                  aria-pressed={shelfFilter === "saved"}
                  onClick={() => setShelfFilter("saved")}
                  className={cn(
                    "rounded-full px-3 py-1 font-medium transition",
                    shelfFilter === "saved" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t("discover.ask.savedTab")} ({savedCount})
                </Pressable>
              </div>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {visibleItems.map((item) => (
              <DiscoveryCard
                key={item.id}
                item={item}
                running={activeRunId === item.id}
                onToggleSave={(entry) => toggleSave.mutate(entry)}
                onDelete={(id) => remove.mutate(id)}
              />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  )
}
