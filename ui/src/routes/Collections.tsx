import { Layers, MoreHorizontal, Pencil, RefreshCw } from "lucide-react"
import { useQueryClient } from "@tanstack/react-query"
import { Link, Navigate, Outlet } from "react-router-dom"
import { toast } from "sonner"
import { PageEmptyState, PageErrorState, PageHeader } from "@/components/PageHeader"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import {
  api,
  imageUrl,
  type CollectionProfile,
  type FranchiseCollectionSummary,
  type JellyfinCollectionSummary,
} from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n } from "@/lib/i18n"
import { useLocalDate } from "@/lib/local-date"
import { queryKeys } from "@/lib/query-client"
import {
  franchiseQueryOptions,
  myCollectionQueryOptions,
  useCollectionSettings,
  useFranchises,
  useJellyfinCollections,
  useMyCollections,
} from "@/lib/collection-queries"
import { accountKey, useStatus } from "@/lib/session-queries"

function titleCardPalette(name: string) {
  let hash = 0
  for (const character of name) hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  const hue = hash % 360
  return {
    backgroundImage: `linear-gradient(155deg, hsl(${hue} 45% 22%), hsl(${(hue + 40) % 360} 40% 14%) 70%)`,
  }
}

function CollectionArtwork({ name, poster }: { name: string; poster: string | null }) {
  return (
    <div
      className="relative flex h-poster-h w-poster-w flex-col justify-end overflow-hidden rounded-lg bg-card shadow-lg ring-1 ring-edge transition group-hover:ring-white/25"
      style={poster ? undefined : titleCardPalette(name)}
    >
      {poster ? (
        <img
          src={poster}
          alt=""
          loading="lazy"
          decoding="async"
          className="media-artwork-image h-full w-full object-cover transition group-hover:scale-[1.03]"
        />
      ) : (
        <>
          <Layers aria-hidden className="absolute -right-2 -top-2 size-20 opacity-10" />
          <span className="p-3 text-sm font-semibold leading-snug text-white/90">{name}</span>
        </>
      )}
    </div>
  )
}

function CardFrame({
  to,
  name,
  poster,
  detail,
  menu,
  onPrefetch,
}: {
  to: string
  name: string
  poster: string | null
  detail: string | null
  menu?: React.ReactNode
  onPrefetch?: () => void
}) {
  const { t } = useI18n()
  return (
    <article className="catalog-card group relative flex w-poster-w flex-col rounded-lg">
      <Link
        to={to}
        aria-label={t("home.release.openAria", { name })}
        onPointerEnter={onPrefetch}
        onFocus={onPrefetch}
      >
        <CollectionArtwork name={name} poster={poster} />
        <div className="min-w-0 pt-2">
          <div className="truncate text-sm font-medium">{name}</div>
          {detail && <div className="data-value truncate text-muted-foreground">{detail}</div>}
        </div>
      </Link>
      {menu && <div className="absolute right-1 top-1">{menu}</div>}
    </article>
  )
}

function LoadingGrid() {
  return (
    <div className="flex flex-wrap gap-[var(--card-gap)] px-6 sm:px-10 lg:px-14">
      {Array.from({ length: 8 }, (_, index) => (
        <Skeleton key={index} className="h-poster-h w-poster-w shrink-0 rounded-lg" />
      ))}
    </div>
  )
}

export function CollectionModeRoute({ mode }: { mode: "mediaFlick" | "jellyfin" }) {
  const settings = useCollectionSettings()
  if (!settings.data) return <LoadingGrid />
  if (settings.data.effectiveMode !== mode) return <Navigate to="/collections" replace />
  return <Outlet />
}

function CollectionPage({
  eyebrow,
  title,
  children,
}: {
  eyebrow: string
  title: string
  children: React.ReactNode
}) {
  return (
    <div className="flex min-w-0 flex-col gap-6 pb-16">
      <PageHeader eyebrow={eyebrow} title={title} />
      {children}
    </div>
  )
}

export default function Collections() {
  const { t } = useI18n()
  const settings = useCollectionSettings()
  if (settings.error) {
    return (
      <div className="p-6 sm:p-10 lg:p-14">
        <PageErrorState title={t("collections.openErrorTitle")} description={settings.error.message} />
      </div>
    )
  }
  if (!settings.data) return <LoadingGrid />
  return (
    <Navigate
      to={settings.data.effectiveMode === "mediaFlick" ? "/collections/franchises" : "/collections/jellyfin"}
      replace
    />
  )
}

export function FranchiseCollections() {
  const { t } = useI18n()
  const date = useLocalDate()
  const query = useFranchises(date)
  const cache = useQueryClient()
  const { data: status } = useStatus()
  const account = accountKey(status)
  const rows = query.data?.franchises
  return (
    <CollectionPage
      eyebrow={t("settings.nav.item.collections")}
      title={t("sidebar.nav.movieFranchises")}
    >
      {query.error && !rows ? (
        <PageErrorState title={t("collections.franchises.errorTitle")} description={query.error.message} />
      ) : query.isPending || query.data?.status === "updating" ? (
        <>
          <p className="px-6 text-sm text-muted-foreground sm:px-10 lg:px-14">{t("collections.franchises.finding")}</p>
          <LoadingGrid />
        </>
      ) : query.data?.status === "resultsUnavailable" ? (
        <PageErrorState
          title={t("collections.franchises.resultsUnavailableTitle")}
          description={t("collections.franchises.resultsUnavailableDescription")}
        />
      ) : !rows?.length ? (
        <PageEmptyState
          icon={<Layers className="size-6" />}
          title={t("collections.franchises.emptyTitle")}
          description={t("collections.franchises.emptyDescription")}
        />
      ) : (
        <div className="flex flex-wrap gap-[var(--card-gap)] px-6 sm:px-10 lg:px-14">
          {rows.map((collection: FranchiseCollectionSummary) => (
            <CardFrame
              key={collection.collectionId}
              to={`/collections/franchises/${collection.collectionId}`}
              name={collection.name}
              poster={api.collections.providerArtworkUrl(collection.posterPath, "w342")}
              detail={collection.ownershipAvailable === false
                ? t("collections.ownershipUnavailable")
                : collection.missingCount
                  ? t("collections.ownedAndMissingCount", { owned: collection.ownedCount, missing: collection.missingCount })
                  : t("collections.ownedCount", { owned: collection.ownedCount })}
              onPrefetch={() => {
                if (!status?.authenticated) return
                void cache.prefetchQuery(
                  franchiseQueryOptions(account, collection.collectionId, date),
                )
              }}
            />
          ))}
        </div>
      )}
    </CollectionPage>
  )
}

function ProfileMenu({
  profile,
  error,
  providerAvailable,
}: {
  profile: CollectionProfile
  error?: string
  providerAvailable: boolean
}) {
  const { t } = useI18n()
  const cache = useQueryClient()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="secondary" aria-label={t("collections.profileMenu.ariaLabel", { title: profile.title })}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {error ? (
          <DropdownMenuItem disabled><Pencil /> {t("collections.profileMenu.edit")}</DropdownMenuItem>
        ) : (
          <DropdownMenuItem asChild>
            <Link to={`/settings/collections?edit=${encodeURIComponent(profile.id)}`}>
              <Pencil /> {t("collections.profileMenu.edit")}
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          disabled={Boolean(error) || !providerAvailable}
          onSelect={() => {
            void api.collections.refreshProfile(profile.id).then(
              () => {
                void cache.invalidateQueries({ queryKey: queryKeys.root("collections") })
                toast.success(t("collections.profileMenu.updatedToast", { title: profile.title }))
              },
              (error: Error) => toastFailure(error),
            )
          }}
        >
          <RefreshCw /> {t("collections.profileMenu.checkUpdates")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function MyCollections() {
  const { t } = useI18n()
  const query = useMyCollections()
  const settings = useCollectionSettings()
  const cache = useQueryClient()
  const { data: status } = useStatus()
  const account = accountKey(status)
  const profiles = query.data?.profiles
  return (
    <CollectionPage
      eyebrow={t("settings.nav.item.collections")}
      title={t("sidebar.nav.myCollections")}
    >
      {query.error && !profiles ? (
        <PageErrorState title={t("collections.my.errorTitle")} description={query.error.message} />
      ) : query.isPending ? (
        <LoadingGrid />
      ) : !profiles?.length ? (
        <PageEmptyState
          icon={<Layers className="size-6" />}
          title={t("collections.my.emptyTitle")}
          description={t("collections.my.emptyDescription")}
          action={<Button asChild><Link to="/settings/collections">{t("collections.my.chooseTemplates")}</Link></Button>}
        />
      ) : (
        <div className="flex flex-wrap gap-[var(--card-gap)] px-6 sm:px-10 lg:px-14">
          {profiles.map((profile) => (
            <CardFrame
              key={profile.id}
              to={`/collections/mine/${profile.id}`}
              name={profile.title}
              poster={profile.customPosterId ? api.collections.artworkUrl(profile.customPosterId) : null}
              detail={profile.description || null}
              menu={<ProfileMenu
                profile={profile}
                error={query.data?.errors?.[profile.id]}
                providerAvailable={profile.source.kind === "mdbListPublicList"
                  ? Boolean(settings.data?.readiness.mdblist)
                  : Boolean(settings.data?.readiness.tmdb)}
              />}
              onPrefetch={() => {
                if (!status?.authenticated) return
                void cache.prefetchQuery(myCollectionQueryOptions(account, profile.id))
              }}
            />
          ))}
        </div>
      )}
    </CollectionPage>
  )
}

export function JellyfinCollections() {
  const { t, tPlural } = useI18n()
  const query = useJellyfinCollections()
  const rows = query.data?.collections
  return (
    <CollectionPage
      eyebrow={t("settings.nav.item.collections")}
      title={t("sidebar.nav.jellyfinCollections")}
    >
      {query.error && !rows ? (
        <PageErrorState title={t("collections.jellyfin.errorTitle")} description={query.error.message} />
      ) : query.isPending ? (
        <LoadingGrid />
      ) : !rows?.length ? (
        <PageEmptyState
          icon={<Layers className="size-6" />}
          title={t("collections.jellyfin.emptyTitle")}
          description={t("collections.jellyfin.emptyDescription")}
        />
      ) : (
        <div className="flex flex-wrap gap-[var(--card-gap)] px-6 sm:px-10 lg:px-14">
          {rows.map((collection: JellyfinCollectionSummary) => (
            <CardFrame
              key={collection.id}
              to={`/collections/jellyfin/${encodeURIComponent(collection.id)}`}
              name={collection.name}
              poster={collection.primaryImageTag ? imageUrl({ id: collection.id, primaryImageTag: collection.primaryImageTag }, "Primary", 342) : null}
              detail={collection.itemCount == null ? null : tPlural("common.itemCount", collection.itemCount)}
            />
          ))}
        </div>
      )}
    </CollectionPage>
  )
}
