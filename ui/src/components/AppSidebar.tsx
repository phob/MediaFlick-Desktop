import {
  AlertTriangle,
  ChevronsUpDown,
  CalendarDays,
  Compass,
  Film,
  Heart,
  House,
  Inbox,
  Layers,
  LogOut,
  RefreshCw,
  Search,
  Settings,
} from "lucide-react"
import { useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, type ComponentProps } from "react"
import { Link, useLocation, useNavigate } from "react-router-dom"
import { toast } from "sonner"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
} from "@/components/ui/sidebar"
import { useSidebar } from "@/components/ui/sidebar-context"
import { ArrivalsIndicator } from "@/components/living/ArrivalsIndicator"
import { useLiveSearch } from "@/hooks/use-live-search"
import { useCompanionCapabilities } from "@/lib/companion"
import { api } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n, useT, type TranslationKey } from "@/lib/i18n"
import { browsingKey, libraryIcon, libraryIdFromPath, libraryPath, rememberedLibraryPath } from "@/lib/libraries"
import { useLocalDate } from "@/lib/local-date"
import { isSidebarRouteActive, librarySearchFromLocation, readDetailNavigationState } from "@/lib/navigation"
import {
  franchisesQueryOptions,
  myCollectionsQueryOptions,
  useCollectionSettings,
} from "@/lib/collection-queries"
import { useItem } from "@/lib/item-queries"
import { useLibraries } from "@/lib/library-queries"
import { accountKey, useLogout, useStatus, useSyncProgress } from "@/lib/session-queries"
import { useGuardedAction, type GuardedActionCopy } from "@/lib/settings-drafts"
import { useBrowsing } from "@/lib/settings-queries"
import { syncFailureCopy } from "@/lib/sync-failure"
import { useViewing } from "@/lib/viewing"

const NAV: ReadonlyArray<{ key: "home" | "favorites"; titleKey: TranslationKey; to: string; icon: typeof House }> = [
  { key: "home", titleKey: "sidebar.nav.home", to: "/", icon: House },
  { key: "favorites", titleKey: "sidebar.nav.favorites", to: "/library?favorite=true", icon: Heart },
]

const SEERR_NAV: ReadonlyArray<{ titleKey: TranslationKey; to: string; icon: typeof Compass }> = [
  { titleKey: "sidebar.nav.discover", to: "/discover", icon: Compass },
  { titleKey: "sidebar.nav.requests", to: "/requests", icon: Inbox },
]

function serverLabel(url: string | null | undefined, notConnected: string) {
  if (!url) return notConnected
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export function SearchBox() {
  const { state } = useSidebar()
  const t = useT()
  const location = useLocation()
  const navigate = useNavigate()
  const locationSearch = librarySearchFromLocation(location.pathname, location.search)
  const commitSearch = useCallback(
    (term: string) => {
      if (term) navigate(`/library?search=${encodeURIComponent(term)}`, { replace: true })
      else if (locationSearch) navigate("/library", { replace: true })
    },
    [locationSearch, navigate],
  )
  const [search, setSearch, flushSearch] = useLiveSearch(locationSearch, commitSearch)

  if (state === "collapsed") {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton asChild tooltip={t("sidebar.search.label")}>
            <Link to="/library">
              <Search />
              <span>{t("sidebar.search.label")}</span>
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    )
  }

  return (
    <form
      className="relative"
      onSubmit={(event) => {
        event.preventDefault()
        flushSearch()
      }}
    >
      <Search className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground" />
      <SidebarInput
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder={t("sidebar.search.placeholder")}
        aria-label={t("sidebar.search.ariaLabel")}
        minLength={2}
        className="pl-8"
      />
    </form>
  )
}

export function LibrarySyncProgress() {
  const { data: progress } = useSyncProgress()
  const i18n = useI18n()
  if (!progress) return null

  const catalog = progress.catalog
  const retry = progress.retry
  const isRetrying = retry !== null
  const phase = isRetrying
    ? i18n.t("sidebar.sync.paused")
    : progress.phase === "catalog"
      ? i18n.t("sidebar.sync.loading")
      : i18n.t("sidebar.sync.refreshing")
  const current = catalog.processed
  const total = catalog.total
  const determinate = !isRetrying && progress.phase === "catalog"
  const error = retry ? syncFailureCopy(retry.reason, i18n).title : null
  const detail = retry
    ? i18n.t("sidebar.sync.retryScheduled", {
        time: new Date(retry.retryAt * 1_000).toLocaleTimeString(i18n.locale, { hour: "2-digit", minute: "2-digit" }),
      })
    : determinate && total != null && total > 0
      ? i18n.t("sidebar.sync.progressCount", {
          current: Math.min(current, total).toLocaleString(i18n.locale),
          total: total.toLocaleString(i18n.locale),
        })
      : i18n.t("sidebar.sync.background")

  return (
    <div
      className="sidebar-sync-progress"
      data-error={isRetrying || undefined}
      role="status"
      tabIndex={0}
      aria-live="polite"
      aria-atomic="true"
      aria-label={[phase, detail, error].filter(Boolean).join(". ")}
      title={error ?? `${phase}: ${detail}`}
    >
      {isRetrying ? <AlertTriangle aria-hidden /> : <RefreshCw aria-hidden />}
      <div className="sidebar-sync-copy">
        <strong>{phase}</strong>
        <span>{detail}</span>
        <div
          className="sidebar-sync-track"
          role="progressbar"
          aria-label={phase}
          aria-valuemin={determinate ? 0 : undefined}
          aria-valuemax={determinate && total != null ? total : undefined}
          aria-valuenow={determinate && total != null ? Math.min(current, total) : undefined}
          aria-valuetext={detail}
        >
          <span
            style={
              determinate && total != null && total > 0
                ? { width: `${Math.min(100, (current / total) * 100)}%` }
                : undefined
            }
          />
        </div>
        {error && <span className="sr-only">{error}</span>}
      </div>
    </div>
  )
}

function UserMenu({ onOpenChange }: { onOpenChange?: (open: boolean) => void }) {
  const t = useT()
  const { data: status } = useStatus()
  const logout = useLogout()
  const guardAction = useGuardedAction()
  const name = status?.userName ?? t("sidebar.user.signedIn")
  const server = serverLabel(status?.serverUrl, t("sidebar.user.notConnected"))
  const signOutGuard: GuardedActionCopy = {
    dirtyTitle: t("sidebar.signOutGuard.dirtyTitle"),
    cleanTitle: t("sidebar.signOutGuard.cleanTitle"),
    savingDescription: t("sidebar.signOutGuard.savingDescription"),
    discardLabel: t("sidebar.signOutGuard.discardLabel"),
    proceedLabel: t("sidebar.signOutGuard.proceedLabel"),
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu onOpenChange={onOpenChange}>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              tooltip={name}
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <div className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-full bg-sidebar-accent text-sm font-medium uppercase">
                {name.slice(0, 1)}
              </div>
              <div className="grid flex-1 text-left leading-tight">
                <span className="truncate font-medium">{name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {server}
                </span>
              </div>
              <ChevronsUpDown className="ml-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="end" sideOffset={8} className="w-56">
            <DropdownMenuLabel className="font-normal">
              <div className="grid leading-tight">
                <span className="truncate font-medium">{name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {server}
                </span>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={status?.syncing}
              onSelect={() => {
                void api
                  .sync()
                  .then(() => toast.success(t("sidebar.sync.requested")))
                  .catch((error: Error) => toastFailure(error))
              }}
            >
              <RefreshCw />
              {status?.syncing ? t("sidebar.sync.syncing") : t("sidebar.sync.syncLibrary")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={logout.isPending}
              onSelect={() => guardAction(() => logout.mutate(), signOutGuard)}
            >
              <LogOut />
              {t("sidebar.user.signOut")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

type AppSidebarProps = Pick<ComponentProps<typeof Sidebar>, "onPointerEnter" | "onPointerLeave"> & {
  onUserMenuOpenChange?: (open: boolean) => void
}

export function AppSidebar({ onUserMenuOpenChange, ...props }: AppSidebarProps = {}) {
  const t = useT()
  const location = useLocation()
  const cache = useQueryClient()
  const { data: status } = useStatus()
  const account = accountKey(status)
  const localDate = useLocalDate()
  const libraryParams = new URLSearchParams(location.search)
  const detailMatch = location.pathname.match(/^\/item\/([^/]+)$/)
  let detailId: string | undefined
  try {
    detailId = detailMatch ? decodeURIComponent(detailMatch[1]) : undefined
  } catch {
    detailId = undefined
  }
  const detail = useItem(detailId)
  const libraries = useLibraries()
  const viewing = useViewing()
  const browsing = useBrowsing()
  const detailOrigin = readDetailNavigationState(location.state)
  const originUrl = detailOrigin?.from.startsWith("/library")
    ? new URL(detailOrigin.from, "https://mediaflick.invalid")
    : null
  const activeLibraryId = detailId === undefined
    ? libraryIdFromPath(location.pathname)
    : originUrl
      ? libraryIdFromPath(originUrl.pathname)
      : detail.data?.layout === "title"
        ? detail.data.libraryId
        : null
  const favoritesActive = location.pathname === "/library"
    ? libraryParams.get("favorite") === "true" && !libraryParams.has("kind")
    : detailId !== undefined
      && originUrl?.pathname === "/library"
      && originUrl.searchParams.get("favorite") === "true"
      && !originUrl.searchParams.has("kind")
  const companionSeerr = useCompanionCapabilities().has("seerr")
  const { data: collectionSettings } = useCollectionSettings()
  const collectionNavigation = collectionSettings?.effectiveMode === "mediaFlick"
    ? [
        { title: t("sidebar.nav.movieFranchises"), to: "/collections/franchises" },
        { title: t("sidebar.nav.myCollections"), to: "/collections/mine" },
      ]
    : [{ title: t("sidebar.nav.jellyfinCollections"), to: "/collections/jellyfin" }]
  const prefetchCollection = useCallback((path: string) => {
    if (!status?.authenticated) return
    if (path === "/collections/franchises") {
      void cache.prefetchQuery(franchisesQueryOptions(account, localDate))
    } else if (path === "/collections/mine") {
      void cache.prefetchQuery(myCollectionsQueryOptions(account))
    }
  }, [account, cache, localDate, status?.authenticated])

  useEffect(() => {
    if (!status?.authenticated || collectionSettings?.effectiveMode !== "mediaFlick") return
    const warm = () => {
      prefetchCollection("/collections/franchises")
      prefetchCollection("/collections/mine")
    }
    if (window.requestIdleCallback) {
      const idle = window.requestIdleCallback(warm, { timeout: 2_000 })
      return () => window.cancelIdleCallback(idle)
    }
    const timer = window.setTimeout(warm, 750)
    return () => window.clearTimeout(timer)
  }, [collectionSettings?.effectiveMode, prefetchCollection, status?.authenticated])

  return (
    <Sidebar className="app-sidebar-container" {...props}>
      <SidebarHeader>
        <div className="flex items-center gap-2">
          <Link
            to="/"
            className="flex min-w-0 items-center gap-2 font-medium"
          >
            <div className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-media bg-primary text-primary-foreground shadow-lg shadow-primary/25">
              <Film className="size-4" />
            </div>
            <span className="truncate text-[0.95rem] font-semibold tracking-tight group-data-[collapsible=icon]:hidden">
              Media<span className="text-primary">Flick</span>
            </span>
          </Link>
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup className="py-0">
          <SearchBox />
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel>{t("sidebar.group.library")}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {NAV.map((item) => {
                const title = t(item.titleKey)
                return (
                  <SidebarMenuItem key={item.to}>
                    <SidebarMenuButton
                      asChild
                      isActive={item.key === "home" ? location.pathname === "/" : favoritesActive}
                      tooltip={title}
                    >
                      <Link to={item.to}>
                        <item.icon />
                        <span>{title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )
              })}
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive={location.pathname === "/calendar"}
                  tooltip={t("sidebar.nav.releases")}
                >
                  <Link to="/calendar">
                    <CalendarDays />
                    <span>{t("sidebar.nav.releases")}</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              {collectionNavigation.map((item) => (
                <SidebarMenuItem key={item.to}>
                  <SidebarMenuButton
                    asChild
                    isActive={location.pathname.startsWith(item.to)}
                    tooltip={item.title}
                  >
                    <Link
                      to={item.to}
                      onPointerEnter={() => prefetchCollection(item.to)}
                      onFocus={() => prefetchCollection(item.to)}
                    >
                      <Layers />
                      <span>{item.title}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel>{t("sidebar.group.libraries")}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {libraries.data?.known
                ? libraries.data.libraries.map((library) => {
                    const Icon = libraryIcon(library.kind)
                    const destination = viewing.data?.rememberFilters
                      ? rememberedLibraryPath(library.id, browsing.data?.[browsingKey(library.id)])
                      : libraryPath(library.id)
                    return (
                      <SidebarMenuItem key={library.id}>
                        <SidebarMenuButton
                          asChild
                          isActive={activeLibraryId === library.id}
                          tooltip={library.name}
                        >
                          <Link to={destination}>
                            <Icon />
                            <span>{library.name}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    )
                  })
                : !libraries.isError && Array.from({ length: 2 }, (_, index) => (
                    <SidebarMenuItem key={index}>
                      <SidebarMenuSkeleton showIcon />
                    </SidebarMenuItem>
                  ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {companionSeerr && (
          <SidebarGroup>
            <SidebarGroupLabel>{t("sidebar.group.seerr")}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {SEERR_NAV.map((item) => {
                  const title = t(item.titleKey)
                  return (
                    <SidebarMenuItem key={item.to}>
                      <SidebarMenuButton
                        asChild
                        isActive={isSidebarRouteActive(item.to, location.pathname)}
                        tooltip={title}
                      >
                        <Link to={item.to}>
                          <item.icon />
                          <span>{title}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>

      <SidebarFooter>
        <ArrivalsIndicator />
        <LibrarySyncProgress />
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              asChild
              isActive={location.pathname.startsWith("/settings")}
              tooltip={t("sidebar.nav.settings")}
            >
              <Link to="/settings">
                <Settings />
                <span>{t("sidebar.nav.settings")}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <UserMenu onOpenChange={onUserMenuOpenChange} />
      </SidebarFooter>
    </Sidebar>
  )
}
