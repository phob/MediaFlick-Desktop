import { ArrowDown, ArrowUp, ImagePlus, Layers, Pencil, Search, Trash2 } from "lucide-react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo, useRef, useState } from "react"
import { useLocation, useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import collectionTemplateArt from "@/assets/collection-template.svg"
import CollectionTemplatePictogram from "@/components/CollectionTemplatePictogram"
import SaveBar from "@/components/SettingsSaveBar"
import SettingsNumberField from "@/components/SettingsNumberField"
import PublicListCombobox from "@/components/PublicListCombobox"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useSourceDraft } from "@/hooks/use-source-draft"
import {
  ApiError,
  api,
  type CollectionCategory,
  type CollectionProfile,
  type CollectionProfileDraft,
  type CollectionProfilesIndex,
  type CollectionTemplate,
  type CollectionTemplates,
  type Status,
} from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n, type TranslationKey, type Translator } from "@/lib/i18n"
import { jsonString, sameJson } from "@/lib/json"
import { queryKeys } from "@/lib/query-client"
import {
  useCollectionProfiles,
  useCollectionSettings,
  useCollectionTemplates,
} from "@/lib/collection-queries"
import { accountKey, useStatus } from "@/lib/session-queries"
import {
  applyPreviewSourceIdentity,
  executeCollectionSave,
  reconcileCollectionDraft,
  savedCollectionDraft,
  upsertProfileInIndex,
  type CollectionSettingsDraft,
} from "./collection-draft"
import {
  PageTitle,
  PendingRow,
  RecoveryNotice,
  Section,
  SelectField,
  SettingsError,
  SettingsLoading,
  SettingsRow,
  SignInRequired,
} from "./shared"

const CATEGORY_LABEL_KEYS = {
  trending: "settings.collections.category.trending",
  popular: "settings.collections.category.popular",
  streamingServices: "settings.collections.category.streamingServices",
  topRated: "settings.collections.category.topRated",
  inTheaters: "settings.collections.category.inTheaters",
  upcoming: "settings.collections.category.upcoming",
  onAir: "settings.collections.category.onAir",
  editorial: "settings.collections.category.editorial",
  custom: "settings.collections.category.custom",
} satisfies Record<CollectionCategory, TranslationKey>

function providerLabel(profile: Pick<CollectionProfileDraft, "source">, i18n: Translator) {
  if (profile.source.kind === "mdbListPublicList") return i18n.t("settings.collections.provider.mdblist")
  if (profile.source.kind === "tmdbCollection" || profile.source.kind === "tmdbDiscover") return i18n.t("settings.collections.provider.tmdb")
  return i18n.t("settings.collections.provider.unavailable")
}

function sourceLabel(profile: Pick<CollectionProfileDraft, "source">, i18n: Translator) {
  if (profile.source.kind === "tmdbCollection") return i18n.t("settings.collections.source.exactCollection")
  if (profile.source.kind === "mdbListPublicList") return i18n.t("settings.collections.source.publicList")
  if (profile.source.kind === "tmdbDiscover") return i18n.t("settings.collections.source.discover")
  return i18n.t("settings.collections.source.unsupported")
}

function draftFromTemplate(template: CollectionTemplate): CollectionProfileDraft {
  const { category: _, pictogram: __, id, ...draft } = template
  return structuredClone({
    ...draft,
    template: { id },
    customPosterId: null,
    availableOnHome: false,
  })
}

function draftFromProfile(profile: CollectionProfile): CollectionProfileDraft {
  const { id: _, revision: __, ...draft } = profile
  return structuredClone(draft)
}

function resultSignature(profile: CollectionProfileDraft) {
  return JSON.stringify({
    source: profile.source,
    mediaType: profile.mediaType,
    limit: profile.limit,
  })
}

function GeneralSettings({ draft, onChange }: {
  draft: CollectionSettingsDraft | null
  onChange: (draft: CollectionSettingsDraft) => void
}) {
  const { t } = useI18n()
  const query = useCollectionSettings()
  const settings = query.data
  const description = t("settings.collections.general.description")
  if (query.isError && !settings) {
    return (
      <Section title={t("settings.collections.general.title")} description={description}>
        <p className="text-sm text-destructive" role="alert">{t("settings.collections.general.loadError")}</p>
        <Button variant="outline" onClick={() => void query.refetch()}>{t("common.tryAgain")}</Button>
      </Section>
    )
  }
  const loading = !settings || !draft
  return (
    <Section title={t("settings.collections.general.title")} description={description}>
      {settings?.recovery && (
        <RecoveryNotice>
          {settings.recovery.restoredBackup
            ? t("settings.collections.general.recoveredRestored")
            : t("settings.collections.general.recoveredDefaults")}
        </RecoveryNotice>
      )}
      <SettingsRow
        controlId="collection-mode"
        title={t("settings.collections.general.modeTitle")}
        description={t("settings.collections.general.modeDescription")}
      >
        <SelectField
          id="collection-mode"
          aria-describedby="collection-mode-help"
          label={t("settings.collections.general.modeLabel")}
          placeholder={t("settings.collections.general.loading")}
          disabled={loading}
          value={draft?.modeSelection ?? ""}
          onValueChange={(modeSelection) => { if (draft) onChange({ ...draft, modeSelection }) }}
          options={[
            { value: "mediaFlick", label: t("settings.collections.general.modeMediaFlick"), disabled: !settings?.mediaFlickAvailable },
            { value: "jellyfin", label: t("settings.collections.general.modeJellyfin") },
          ]}
        />
      </SettingsRow>
      <SettingsRow
        controlId="collection-general-unreleased"
        title={t("settings.collections.general.includeUnreleasedTitle")}
        description={t("settings.collections.general.includeUnreleasedDescription")}
      >
        <Switch
          id="collection-general-unreleased"
          aria-describedby="collection-general-unreleased-help"
          aria-label={t("settings.collections.general.includeUnreleasedTitle")}
          checked={draft?.includeUnreleased ?? false}
          disabled={loading}
          onCheckedChange={(includeUnreleased) => { if (draft) onChange({ ...draft, includeUnreleased }) }}
        />
      </SettingsRow>
    </Section>
  )
}

function ConfiguredProfiles({ profileIds, deletedProfileIds, onProfileIdsChange, onDeletedProfileIdsChange, onEdit }: {
  profileIds: string[]
  deletedProfileIds: string[]
  onProfileIdsChange: (profileIds: string[]) => void
  onDeletedProfileIdsChange: (deletedProfileIds: string[]) => void
  onEdit: (profile: CollectionProfile) => void
}) {
  const i18n = useI18n()
  const { t } = i18n
  const query = useCollectionProfiles()
  const settings = useCollectionSettings()
  const byId = new Map(query.data?.profiles.map((profile) => [profile.id, profile]))
  const profiles = profileIds.map((id) => byId.get(id)).filter((profile): profile is CollectionProfile => Boolean(profile))
  const kept = profiles.filter((profile) => !deletedProfileIds.includes(profile.id))
  const disabled = !settings.data
  const reorder = (from: number, to: number) => {
    if (to < 0 || to >= kept.length) return
    const next = [...profileIds]
    const a = next.indexOf(kept[from].id)
    const b = next.indexOf(kept[to].id)
    ;[next[a], next[b]] = [next[b], next[a]]
    onProfileIdsChange(next)
  }
  return (
    <Section title={t("settings.collections.configured.title")} description={t("settings.collections.configured.description")}>
      {query.isError ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-destructive" role="alert">{t("settings.collections.configured.loadError")}</p>
          <Button variant="outline" onClick={() => void query.refetch()}>{t("common.tryAgain")}</Button>
        </div>
      ) : !profiles.length ? (
        <p className="text-sm text-muted-foreground">{t("settings.collections.configured.empty")}</p>
      ) : profiles.map((profile) => deletedProfileIds.includes(profile.id) ? (
        <PendingRow
          key={profile.id}
          title={profile.title}
          note={t("settings.collections.configured.pendingDeleteNote")}
          action={(
            <Button
              variant="outline"
              aria-label={t("settings.collections.configured.undoDeleteAria", { title: profile.title })}
              onClick={() => onDeletedProfileIdsChange(deletedProfileIds.filter((id) => id !== profile.id))}
            >
              {t("settings.collections.undo")}
            </Button>
          )}
        />
      ) : (
        <div key={profile.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{profile.title}</div>
            <div className="mt-1 flex flex-wrap gap-1">
              <Badge variant="outline">{providerLabel(profile, i18n)}</Badge>
              <Badge variant="outline">{sourceLabel(profile, i18n)}</Badge>
              <span className="text-xs text-muted-foreground">{t("settings.collections.configured.templateId", { id: profile.template.id })}</span>
            </div>
            {query.data?.errors?.[profile.id] && <p className="mt-1 text-xs text-destructive">{query.data.errors[profile.id]}</p>}
          </div>
          <div className="flex gap-1">
            <Button size="icon" variant="ghost" disabled={disabled || kept.indexOf(profile) === 0} aria-label={t("settings.collections.configured.moveUpAria", { title: profile.title })} onClick={() => reorder(kept.indexOf(profile), kept.indexOf(profile) - 1)}><ArrowUp /></Button>
            <Button size="icon" variant="ghost" disabled={disabled || kept.indexOf(profile) === kept.length - 1} aria-label={t("settings.collections.configured.moveDownAria", { title: profile.title })} onClick={() => reorder(kept.indexOf(profile), kept.indexOf(profile) + 1)}><ArrowDown /></Button>
            <Button size="icon" variant="ghost" disabled={disabled || Boolean(query.data?.errors?.[profile.id])} aria-label={t("settings.collections.configured.editAria", { title: profile.title })} onClick={() => onEdit(profile)}><Pencil /></Button>
            <Button size="icon" variant="ghost" disabled={disabled} aria-label={t("settings.collections.configured.deleteAria", { title: profile.title })} onClick={() => onDeletedProfileIdsChange([...deletedProfileIds, profile.id])}><Trash2 /></Button>
          </div>
        </div>
      ))}
    </Section>
  )
}

function TemplateCatalog({
  catalog,
  disabled,
  onAdd,
}: {
  catalog: CollectionTemplates
  disabled: boolean
  onAdd: (template: CollectionTemplate) => void
}) {
  const i18n = useI18n()
  const { locale, t } = i18n
  const [search, setSearch] = useState("")
  const normalized = search.trim().toLocaleLowerCase(locale)
  const matching = useMemo(
    () => catalog.templates.filter(({ template }) => !normalized || `${template.title} ${template.description}`.toLocaleLowerCase(locale).includes(normalized)),
    [catalog.templates, locale, normalized],
  )
  return (
    <Section title={t("settings.collections.templates.title")} description={t("settings.collections.templates.description")}>
      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input className="pl-9" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("settings.collections.templates.searchPlaceholder")} aria-label={t("settings.collections.templates.searchPlaceholder")} />
      </div>
      {catalog.categories.map((category) => {
        const rows = matching.filter(({ template }) => template.category === category)
        if (!rows.length) return null
        return (
          <section key={category} className="flex flex-col gap-2">
            <h3 className="font-medium">{t(CATEGORY_LABEL_KEYS[category])}</h3>
            <div className="grid gap-2 md:grid-cols-2">
              {rows.map(({ template, available }) => {
                const provider = providerLabel(template, i18n)
                return (
                  <Button
                    key={template.id}
                    type="button"
                    variant="outline"
                    disabled={disabled || !available}
                    onClick={() => onAdd(template)}
                    className="h-auto min-w-0 justify-start rounded-lg p-3 text-left font-normal whitespace-normal"
                  >
                    <div className="flex w-full min-w-0 gap-3">
                      <CollectionTemplatePictogram category={template.category} pictogram={template.pictogram} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-medium">{template.title}</span>
                          <Badge variant={available ? "outline" : "secondary"}>{available ? provider : t("settings.collections.providerUnavailableBadge", { provider })}</Badge>
                        </div>
                        {template.description && <p className="mt-1 text-sm text-muted-foreground">{template.description}</p>}
                      </div>
                    </div>
                  </Button>
                )
              })}
            </div>
          </section>
        )
      })}
    </Section>
  )
}

function CollectionWizard({
  initial,
  profileId,
  open,
  onClose,
}: {
  initial: CollectionProfileDraft | null
  profileId: string | null
  open: boolean
  onClose: () => void
}) {
  const i18n = useI18n()
  const { t } = i18n
  const cache = useQueryClient()
  const { data: status } = useStatus()
  const account = accountKey(status)
  const [draft, setDraft] = useState<CollectionProfileDraft | null>(initial)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof api.collections.preview>> | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [posterError, setPosterError] = useState<string | null>(null)
  const [posterName, setPosterName] = useState("")
  const mounted = useRef(true)
  const posterInput = useRef<HTMLInputElement>(null)
  const posterRequest = useRef<AbortController | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const previewRequest = useRef<{ controller: AbortController | null; generation: number }>({
    controller: null,
    generation: 0,
  })
  const settings = useCollectionSettings()
  const saveProfile = useMutation({
    mutationFn: ({ value, account: submittedAccount }: { value: CollectionProfileDraft; account: string }) =>
      profileId
        ? api.collections.updateProfile(profileId, value, submittedAccount)
        : api.collections.createProfile(value, submittedAccount),
    onSuccess: (result, { account: submittedAccount }) => {
      const committedProfile = "profile" in result ? result.profile : result
      cache.setQueryData<CollectionProfilesIndex>(
        queryKeys.collectionProfiles(submittedAccount),
        (current) => current ? upsertProfileInIndex(current, committedProfile) : current,
      )
      void cache.invalidateQueries({ queryKey: queryKeys.collectionsOf(submittedAccount) })
      void cache.invalidateQueries({ queryKey: queryKeys.homeSettings })
      void cache.invalidateQueries({ queryKey: queryKeys.home })
      if (!mounted.current) return
      toast.success(profileId ? t("settings.collections.wizard.savedToast") : t("settings.collections.wizard.createdToast"))
      onClose()
    },
    onError: (error: Error) => {
      if (!mounted.current) return
      toastFailure(error)
    },
  })
  const saving = saveProfile.isPending
  const blockingClose = saving || uploading
  const busy = previewing || saving
  const hasUnsavedEdits = Boolean(draft) && (uploading || Boolean(posterError) || !sameJson(draft, initial))
  const dirty = hasUnsavedEdits || !profileId

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      previewRequest.current.generation += 1
      previewRequest.current.controller?.abort()
      posterRequest.current?.abort()
    }
  }, [])

  if (!draft) return null

  const mediaTypeChoices = draft.source.kind === "mdbListPublicList"
    ? [
        { value: "movie" as const, label: t("kind.movie") },
        { value: "series" as const, label: t("kind.series") },
        { value: "mixed" as const, label: t("settings.collections.wizard.mediaType.mixed") },
      ]
    : draft.source.kind === "tmdbDiscover"
      ? [
          { value: "movie" as const, label: t("kind.movie") },
          { value: "series" as const, label: t("kind.series") },
        ]
      : [{ value: "movie" as const, label: t("kind.movie") }]

  const refreshesResults = !profileId || resultSignature(draft) !== resultSignature(initial ?? draft)
  const readOnly = !settings.data
  const providerAvailable = draft.source.kind === "mdbListPublicList"
    ? Boolean(settings.data?.readiness.mdblist)
    : Boolean(settings.data?.readiness.tmdb)
  const validLimit = draft.limit.kind === "all"
    || Number.isInteger(draft.limit.count) && draft.limit.count >= 1 && draft.limit.count <= 500
  const validMediaType = mediaTypeChoices.some((choice) => choice.value === draft.mediaType)
  const validDraft = Boolean(draft.title.trim()) && validLimit && validMediaType

  const invalidatePreview = () => {
    previewRequest.current.generation += 1
    previewRequest.current.controller?.abort()
    previewRequest.current.controller = null
    setPreview(null)
    setPreviewError(null)
    setPreviewing(false)
  }

  const patch = (change: Partial<CollectionProfileDraft>, resultAffecting = false) => {
    setDraft((current) => current ? { ...current, ...change } : current)
    if (resultAffecting) invalidatePreview()
  }
  const patchSource = (source: CollectionProfileDraft["source"]) => {
    setDraft((current) => {
      if (!current) return current
      const supported = source.kind === "mdbListPublicList"
        || current.mediaType !== "mixed" && (source.kind !== "tmdbCollection" || current.mediaType === "movie")
      return {
        ...current,
        source,
        mediaType: supported ? current.mediaType : "movie",
      }
    })
    invalidatePreview()
  }
  const patchDiscoverParameter = (key: "language" | "region", value: string) => {
    if (draft.source.kind !== "tmdbDiscover") return
    const parameters = { ...draft.source.parameters }
    const normalized = value.trim()
    if (normalized) parameters[key] = normalized
    else delete parameters[key]
    patchSource({ ...draft.source, parameters })
  }
  const runPreview = async () => {
    if (uploading || readOnly || !providerAvailable || !validDraft) return
    const snapshot = structuredClone(draft)
    const generation = previewRequest.current.generation + 1
    const controller = new AbortController()
    previewRequest.current.controller?.abort()
    previewRequest.current = { controller, generation }
    setPreview(null)
    setPreviewError(null)
    setPreviewing(true)
    try {
      const result = await api.collections.preview(snapshot, controller.signal)
      if (!mounted.current || previewRequest.current.generation !== generation) return
      if (result.sourceIdentity) {
        setDraft((current) => applyPreviewSourceIdentity(current, snapshot.source, result.sourceIdentity))
      }
      setPreview(result)
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(t("settings.collections.wizard.previewFailed"))
      if (!mounted.current || previewRequest.current.generation !== generation || failure.name === "AbortError") return
      setPreviewError(failure.message)
      toastFailure(failure)
    } finally {
      if (mounted.current && previewRequest.current.generation === generation) {
        previewRequest.current.controller = null
        setPreviewing(false)
      }
    }
  }
  const cancelPoster = () => {
    posterRequest.current?.abort()
    posterRequest.current = null
    setUploading(false)
    setPosterError(null)
    setPosterName("")
    if (posterInput.current) posterInput.current.value = ""
  }
  const uploadPoster = async (file: File) => {
    cancelPoster()
    setPosterName(file.name)
    if (file.size === 0 || file.size > 10 * 1024 * 1024) {
      setPosterError(t("settings.collections.wizard.posterSizeError"))
      return
    }
    const controller = new AbortController()
    posterRequest.current = controller
    setUploading(true)
    try {
      const bytes = await file.arrayBuffer()
      if (controller.signal.aborted) return
      const result = await api.collections.uploadArtwork(bytes, controller.signal)
      if (!controller.signal.aborted) patch({ customPosterId: result.id })
    } catch (error) {
      if (!controller.signal.aborted) setPosterError(error instanceof Error ? error.message : t("settings.collections.wizard.posterUploadError"))
    } finally {
      if (posterRequest.current === controller) {
        posterRequest.current = null
        setUploading(false)
      }
    }
  }
  const reset = () => {
    cancelPoster()
    invalidatePreview()
    setDraft(structuredClone(initial))
    setPreview(null)
    setPreviewError(null)
  }
  const closeImmediately = () => {
    cancelPoster()
    invalidatePreview()
    setConfirmDiscard(false)
    onClose()
  }
  const requestClose = () => {
    if (blockingClose) return
    if (hasUnsavedEdits) {
      setConfirmDiscard(true)
      return
    }
    closeImmediately()
  }
  const save = () => {
    if (uploading || posterError || readOnly || !validDraft || refreshesResults && !providerAvailable) return
    if (!profileId && !preview) {
      void runPreview()
      return
    }
    saveProfile.mutate({ value: draft, account })
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) requestClose()
      }}
    >
      <DialogContent
        className="max-h-[90vh] overflow-y-auto sm:max-w-3xl"
        closeDisabled={blockingClose}
        onEscapeKeyDown={(event) => {
          if (blockingClose || hasUnsavedEdits) {
            event.preventDefault()
            requestClose()
          }
        }}
        onPointerDownOutside={(event) => {
          if (blockingClose || hasUnsavedEdits) {
            event.preventDefault()
            requestClose()
          }
        }}
        onInteractOutside={(event) => {
          if (blockingClose || hasUnsavedEdits) {
            event.preventDefault()
            requestClose()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{profileId ? t("settings.collections.wizard.editTitle") : t("settings.collections.wizard.addTitle")}</DialogTitle>
          <DialogDescription>{t("settings.collections.wizard.description")}</DialogDescription>
        </DialogHeader>
        {!providerAvailable && <p className="rounded-md border p-3 text-sm text-muted-foreground">{t("settings.collections.wizard.providerLocked", { provider: providerLabel(draft, i18n) })}</p>}
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="collection-title">{t("settings.collections.wizard.titleLabel")}</Label>
            <Input id="collection-title" disabled={readOnly} value={draft.title} maxLength={120} onChange={(event) => patch({ title: event.target.value })} />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="collection-media">{t("settings.collections.wizard.mediaType.label")}</Label>
            <Select
              value={draft.mediaType}
              disabled={readOnly || !providerAvailable || draft.source.kind === "tmdbCollection"}
              onValueChange={(mediaType) => {
                if (mediaType === "movie" || mediaType === "series" || mediaType === "mixed") {
                  patch({ mediaType }, true)
                }
              }}
            >
              <SelectTrigger id="collection-media"><SelectValue /></SelectTrigger>
              <SelectContent>
                {mediaTypeChoices.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>{choice.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2 md:col-span-2">
            <Label htmlFor="collection-description">{t("settings.collections.wizard.descriptionLabel")}</Label>
            <Textarea id="collection-description" disabled={readOnly} className="min-h-20" value={draft.description} maxLength={2000} onChange={(event) => patch({ description: event.target.value })} />
          </div>
          {settings.data?.effectiveMode === "mediaFlick" && <div className="flex items-center justify-between gap-4 md:col-span-2">
            <div><Label htmlFor="collection-home">{t("settings.collections.wizard.availableOnHome")}</Label><p id="collection-home-help" className="mt-1 text-sm text-muted-foreground">{t("settings.collections.wizard.availableOnHomeHelp")}</p></div>
            <Switch id="collection-home" aria-describedby="collection-home-help" checked={draft.availableOnHome} onCheckedChange={(availableOnHome) => patch({ availableOnHome })} disabled={readOnly} />
          </div>}
          {draft.source.kind === "tmdbDiscover" && draft.template.id.endsWith(".custom-discover") && (
            <>
              <div className="flex flex-col gap-2">
                <Label htmlFor="collection-language">{t("settings.collections.wizard.metadataLanguageLabel")}</Label>
                <Input
                  id="collection-language"
                  disabled={readOnly || !providerAvailable}
                  value={jsonString(draft.source.parameters.language) ?? ""}
                  onChange={(event) => patchDiscoverParameter("language", event.target.value)}
                  placeholder="en-US"
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="collection-region">{t("settings.collections.wizard.regionLabel")}</Label>
                <Input
                  id="collection-region"
                  disabled={readOnly || !providerAvailable}
                  value={jsonString(draft.source.parameters.region) ?? ""}
                  onChange={(event) => patchDiscoverParameter("region", event.target.value)}
                  placeholder="US"
                />
              </div>
            </>
          )}
          {draft.source.kind === "mdbListPublicList" && (
            <div className="flex flex-col gap-2 md:col-span-2">
              <Label htmlFor="collection-list">{t("settings.collections.wizard.listLabel")}</Label>
              <Input id="collection-list" disabled={readOnly || !providerAvailable} value={draft.source.listId} onChange={(event) => patchSource({ kind: "mdbListPublicList", listId: event.target.value })} />
              <PublicListCombobox account={account} value={draft.source.listId} disabled={readOnly || !providerAvailable} onValueChange={(listId) => patchSource({ kind: "mdbListPublicList", listId })} />
            </div>
          )}
          {draft.source.kind === "tmdbCollection" && (
            <div className="flex items-center justify-between gap-4 md:col-span-2">
              <div><Label htmlFor="collection-unreleased">{t("settings.collections.general.includeUnreleasedTitle")}</Label><p id="collection-unreleased-help" className="mt-1 text-sm text-muted-foreground">{t("settings.collections.wizard.includeUnreleasedHelp")}</p></div>
              <Switch id="collection-unreleased" aria-describedby="collection-unreleased-help" checked={draft.source.includeUnreleased} onCheckedChange={(includeUnreleased) => {
                if (draft.source.kind !== "tmdbCollection") return
                patchSource({ kind: "tmdbCollection", collectionId: draft.source.collectionId, includeUnreleased })
              }} disabled={readOnly || !providerAvailable} />
            </div>
          )}
          <div className="flex flex-col gap-2">
            <Label htmlFor="collection-limit">{t("settings.collections.wizard.limit.label")}</Label>
            <Select value={draft.limit.kind} disabled={readOnly || !providerAvailable} onValueChange={(kind) => patch({ limit: kind === "all" ? { kind: "all" } : { kind: "maximum", count: 100 } }, true)}>
              <SelectTrigger id="collection-limit"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">{t("settings.collections.wizard.limit.all")}</SelectItem><SelectItem value="maximum">{t("settings.collections.wizard.limit.maximum")}</SelectItem></SelectContent>
            </Select>
            {draft.limit.kind === "maximum" && <div className="space-y-2"><Label htmlFor="collection-maximum">{t("settings.collections.wizard.limit.maximumResults")}</Label><SettingsNumberField id="collection-maximum" label={t("settings.collections.wizard.limit.maximumResults")} disabled={readOnly || !providerAvailable} min={1} max={500} value={draft.limit.count} onValueChange={(count) => patch({ limit: { kind: "maximum", count } }, true)} /></div>}
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="collection-cadence">{t("settings.collections.wizard.cadence.label")}</Label>
            <Select value={draft.cadence} disabled={readOnly} onValueChange={(cadence) => {
              if (cadence === "manual" || cadence === "daily" || cadence === "weekly" || cadence === "monthly") {
                patch({ cadence })
              }
            }}>
              <SelectTrigger id="collection-cadence"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="manual">{t("settings.collections.wizard.cadence.manual")}</SelectItem>
                <SelectItem value="daily">{t("settings.collections.wizard.cadence.daily")}</SelectItem>
                <SelectItem value="weekly">{t("settings.collections.wizard.cadence.weekly")}</SelectItem>
                <SelectItem value="monthly">{t("settings.collections.wizard.cadence.monthly")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2 md:col-span-2">
            <Label htmlFor="collection-poster-button">{t("settings.collections.wizard.customPosterLabel")}</Label>
            <p id="collection-poster-help" className="text-sm text-muted-foreground">{t("settings.collections.wizard.customPosterHelp")}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Input ref={posterInput} id="collection-poster" className="hidden" disabled={readOnly || busy} type="file" accept="image/png,image/jpeg,image/webp" aria-label={t("settings.collections.wizard.customPosterFileAria")} onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) void uploadPoster(file)
              }} />
              <Button id="collection-poster-button" type="button" variant="outline" aria-describedby="collection-poster-help collection-poster-status" disabled={readOnly || busy} onClick={() => posterInput.current?.click()}><ImagePlus />{draft.customPosterId ? t("settings.collections.wizard.replacePoster") : t("settings.collections.wizard.choosePoster")}</Button>
              {(uploading || posterError) && <Button type="button" variant="outline" onClick={cancelPoster}>{uploading ? t("settings.collections.wizard.cancelUpload") : t("settings.collections.wizard.discardFailedUpload")}</Button>}
              {draft.customPosterId && <Button type="button" variant="outline" disabled={readOnly || busy} onClick={() => { cancelPoster(); patch({ customPosterId: null }) }}>{t("settings.collections.wizard.removePoster")}</Button>}
            </div>
            <p id="collection-poster-status" className="text-sm text-muted-foreground" role="status">{uploading ? t("settings.collections.wizard.uploading", { name: posterName }) : posterError ? t("settings.collections.wizard.posterFailed") : posterName || (draft.customPosterId ? t("settings.collections.wizard.posterSelected") : t("settings.collections.wizard.noPosterSelected"))}</p>
            {posterError && <p className="text-sm text-destructive" role="alert">{posterError}</p>}
            {draft.customPosterId && <img className="h-32 w-22 rounded object-cover" src={api.collections.artworkUrl(draft.customPosterId)} alt={t("settings.collections.wizard.posterSelectedAlt")} />}
          </div>
        </div>
        <div className="rounded-lg border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><strong>{t("settings.collections.wizard.preview")}</strong>{preview && <p className="text-sm text-muted-foreground">{t("settings.collections.wizard.previewStats", { total: preview.total, movies: preview.movies, series: preview.series })}</p>}</div>
            <Button variant="outline" disabled={readOnly || !providerAvailable || busy || uploading || !validDraft} onClick={() => void runPreview()}>{previewing ? t("settings.collections.wizard.previewing") : preview ? t("settings.collections.wizard.previewAgain") : t("settings.collections.wizard.preview")}</Button>
          </div>
          {previewError && <p className="mt-3 text-sm text-destructive" role="alert">{t("settings.collections.wizard.previewFailedDetail", { message: previewError })}</p>}
          {preview && (
            <ol className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
              {preview.items.slice(0, 24).map((item) => {
                const poster = api.collections.providerArtworkUrl(item.posterPath, "w342")
                return (
                  <li key={`${item.mediaType}:${item.tmdbId}`} className="flex min-w-0 items-center gap-3 rounded-md bg-muted/40 p-2">
                    <img
                      src={poster ?? collectionTemplateArt}
                      alt=""
                      loading="lazy"
                      className="h-16 w-11 shrink-0 rounded object-cover"
                      onError={(event) => {
                        if (!poster || event.currentTarget.dataset.fallback === "true") return
                        event.currentTarget.dataset.fallback = "true"
                        event.currentTarget.src = collectionTemplateArt
                      }}
                    />
                    <span className="min-w-0 truncate text-muted-foreground">{item.title}{item.year ? ` (${item.year})` : ""}</span>
                  </li>
                )
              })}
            </ol>
          )}
        </div>
        <SaveBar
          dirty={dirty}
          saving={busy}
          saveDisabled={uploading || Boolean(posterError) || readOnly || !validDraft || (refreshesResults && !providerAvailable)}
          onSave={save}
          onDiscard={closeImmediately}
          onReset={reset}
          resetLabel={t("settings.collections.wizard.undoChanges")}
        />
        <AlertDialog
          open={confirmDiscard}
          onOpenChange={(next) => {
            if (!next) setConfirmDiscard(false)
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("settings.collections.wizard.discardTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("settings.collections.wizard.discardDescription")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("settings.application.deleteAccount.keepEditing")}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={closeImmediately}>
                {t("settings.collections.wizard.discardAction")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}

export default function CollectionSettingsPage() {
  const i18n = useI18n()
  const { t } = i18n
  const cache = useQueryClient()
  const location = useLocation()
  const statusQuery = useStatus()
  const { data: status } = statusQuery
  const account = accountKey(status)
  const settings = useCollectionSettings(Boolean(status?.authenticated))
  const templates = useCollectionTemplates(Boolean(status?.authenticated))
  const profiles = useCollectionProfiles(Boolean(status?.authenticated))
  const [params, setParams] = useSearchParams()
  const wizardSessionSeq = useRef(0)
  const [selection, setSelection] = useState<{
    sessionId: string
    draft: CollectionProfileDraft
    profileId: string | null
  } | null>(null)
  const savedDraft = useMemo<CollectionSettingsDraft | null>(
    () => settings.data && profiles.data ? savedCollectionDraft(settings.data, profiles.data) : null,
    [profiles.data, settings.data],
  )
  const [draft, setDraft, , acceptSaved] = useSourceDraft(savedDraft, account, reconcileCollectionDraft)
  const save = useMutation({
    mutationFn: ({ value, baseline, account: submittedAccount }: {
      value: CollectionSettingsDraft
      baseline: CollectionSettingsDraft
      account: string
    }) => executeCollectionSave(value, baseline, settings.data, profiles.data, {
      reorderProfiles: (profileIds) => api.collections.reorderProfiles(profileIds, submittedAccount),
      deleteProfile: (id) => api.collections.deleteProfile(id, submittedAccount),
      patchSettings: (patch) => api.collections.patchSettings(patch, submittedAccount),
      fetchSettings: () => api.collections.settings(false, submittedAccount),
      fetchProfiles: () => api.collections.profiles(undefined, submittedAccount),
      isCurrentAccount: () => accountKey(cache.getQueryData<Status>(queryKeys.status)) === submittedAccount,
    }, i18n),
    onSuccess: (result, { value: submitted, account: submittedAccount }) => {
      if (!result.ok) {
        toastFailure(result.error)
        if (result.error instanceof ApiError && result.error.accountChanged) return
        if ((result.committedReorder || result.committedDeletions.length > 0) && result.profiles) {
          cache.setQueryData(queryKeys.collectionProfiles(submittedAccount), result.profiles)
        }
        if (result.committedSettings && result.settings) {
          cache.setQueryData(queryKeys.collectionSettings(submittedAccount), result.settings)
        }
        void cache.invalidateQueries({ queryKey: queryKeys.collectionsOf(submittedAccount) })
        if (result.committedDeletions.length > 0 || result.committedSettings) {
          void cache.invalidateQueries({ queryKey: queryKeys.homeSettings })
          void cache.invalidateQueries({ queryKey: queryKeys.home })
        }
        return
      }
      acceptSaved({
        modeSelection: result.settings
          ? result.settings.modeSelection ?? result.settings.effectiveMode
          : submitted.modeSelection,
        includeUnreleased: result.settings
          ? result.settings.franchises.includeUnreleased
          : submitted.includeUnreleased,
        profileIds: result.profiles?.profiles.map((profile) => profile.id)
          ?? submitted.profileIds.filter((id) => !submitted.deletedProfileIds.includes(id)),
        deletedProfileIds: [],
      }, submitted)
      if (result.settings) cache.setQueryData(queryKeys.collectionSettings(submittedAccount), result.settings)
      if (result.profiles) cache.setQueryData(queryKeys.collectionProfiles(submittedAccount), result.profiles)
      if (result.committedDeletions.length > 0) {
        void cache.invalidateQueries({ queryKey: queryKeys.collectionsOf(submittedAccount) })
      }
      void cache.invalidateQueries({ queryKey: queryKeys.homeSettings })
      void cache.invalidateQueries({ queryKey: queryKeys.home })
      toast.success(t("settings.collections.saved"))
    },
  })

  useEffect(() => {
    if (!status?.authenticated) return
    let cancelled = false
    void api.collections.settings(true).then(
      (next) => {
        if (cancelled) return
        cache.setQueryData(queryKeys.collectionSettings(account), next)
        void cache.invalidateQueries({ queryKey: queryKeys.companion })
        void cache.invalidateQueries({ queryKey: queryKeys.collectionTemplates(account) })
      },
      () => undefined,
    )
    return () => {
      cancelled = true
    }
  }, [account, cache, status?.authenticated])

  const requestedEdit = params.get("edit")
  const requestedProfile = requestedEdit
    ? profiles.data?.profiles.find((candidate) => candidate.id === requestedEdit)
    : null
  const active = selection ?? (requestedProfile ? {
    sessionId: `param:${location.key}:${requestedProfile.id}`,
    draft: draftFromProfile(requestedProfile),
    profileId: requestedProfile.id,
  } : null)

  if (statusQuery.error && !status) {
    return (
      <SettingsError
        title={t("settings.collections.unavailable")}
        error={statusQuery.error}
        onRetry={() => void statusQuery.refetch()}
      />
    )
  }
  if (statusQuery.isPending) return <SettingsLoading />
  if (!status?.authenticated) return <SignInRequired name={t("settings.nav.item.collections")} />
  const edit = (profile: CollectionProfile) => {
    wizardSessionSeq.current += 1
    setSelection({
      sessionId: `local:${wizardSessionSeq.current}`,
      draft: draftFromProfile(profile),
      profileId: profile.id,
    })
  }
  const add = (template: CollectionTemplate) => {
    wizardSessionSeq.current += 1
    setSelection({
      sessionId: `local:${wizardSessionSeq.current}`,
      draft: draftFromTemplate(template),
      profileId: null,
    })
  }
  const closeWizard = () => {
    setSelection(null)
    if (requestedEdit) setParams({}, { replace: true })
  }
  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.collections")} />
      <GeneralSettings draft={draft} onChange={setDraft} />
      <ConfiguredProfiles
        profileIds={draft?.profileIds ?? []}
        deletedProfileIds={draft?.deletedProfileIds ?? []}
        onProfileIdsChange={(profileIds) => { if (draft) setDraft({ ...draft, profileIds }) }}
        onDeletedProfileIdsChange={(deletedProfileIds) => { if (draft) setDraft({ ...draft, deletedProfileIds }) }}
        onEdit={edit}
      />
      {templates.data ? (
        <TemplateCatalog catalog={templates.data} disabled={!settings.data} onAdd={add} />
      ) : templates.isError ? (
        <Section title={t("settings.collections.templates.title")} description={t("settings.collections.templates.fallbackDescription")}>
          <p className="text-sm text-destructive" role="alert">{t("settings.collections.templates.loadError")}</p>
          <Button variant="outline" onClick={() => void templates.refetch()}>{t("common.tryAgain")}</Button>
        </Section>
      ) : (
        <Section title={t("settings.collections.templates.title")} description={t("settings.collections.templates.loadingDescription")}>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Layers className="size-4" /> {t("settings.collections.templates.loading")}
          </div>
        </Section>
      )}
      <SaveBar
        dirty={Boolean(draft && savedDraft && !sameJson(draft, savedDraft))}
        saving={save.isPending}
        onSave={() => { if (draft && savedDraft) save.mutate({ value: draft, baseline: savedDraft, account }) }}
        onDiscard={() => setDraft(savedDraft)}
        onReset={() => { if (draft && savedDraft && settings.data) setDraft({
          ...savedDraft,
          modeSelection: settings.data.mediaFlickAvailable ? "mediaFlick" : "jellyfin",
          includeUnreleased: false,
        }) }}
      />
      {active && (
        <CollectionWizard
          key={active.sessionId}
          initial={active.draft}
          profileId={active.profileId}
          open
          onClose={closeWizard}
        />
      )}
    </div>
  )
}
