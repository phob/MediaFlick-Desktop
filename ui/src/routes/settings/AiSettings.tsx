import { Globe, RefreshCw } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import SaveBar from "@/components/SettingsSaveBar"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Pressable } from "@/components/ui/pressable"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { api, type AiModel, type AiProviderStatus, type ProviderKind } from "@/lib/api"
import { useSourceDraft } from "@/hooks/use-source-draft"
import { useNeedsCompanion } from "@/lib/companion"
import { useAiSettings } from "@/lib/discovery-queries"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import { queryKeys } from "@/lib/query-client"
import { accountKey, useStatus } from "@/lib/session-queries"
import { cn } from "@/lib/utils"
import { PageTitle, PendingRow, RecoveryNotice, Section, SettingsError, SettingsLoading, SignInRequired } from "./shared"

const PROVIDER_LABELS: Record<ProviderKind, TranslationKey> = {
  anthropic: "settings.ai.provider.anthropic",
  openai: "settings.ai.provider.openai",
  openrouter: "settings.ai.provider.openrouter",
  gemini: "settings.ai.provider.gemini",
  custom: "settings.ai.provider.custom",
}

const PROVIDERS: readonly ProviderKind[] = ["anthropic", "openai", "openrouter", "gemini", "custom"]
const EMPTY_MODELS: AiModel[] = []

interface DraftState {
  provider: ProviderKind
  apiKey: string
  baseUrl: string
  model: string
  webSearch: boolean
  removing: boolean
}

function draftFromProvider(status: AiProviderStatus): DraftState {
  return {
    provider: status.kind,
    apiKey: "",
    baseUrl: status.baseUrl ?? "http://localhost:11434/v1",
    model: status.model,
    webSearch: status.webSearch,
    removing: false,
  }
}

export default function AiSettings() {
  const { t } = useI18n()
  const cache = useQueryClient()
  const statusQuery = useStatus()
  const account = accountKey(statusQuery.data)
  const needsCompanion = useNeedsCompanion("seerr-discovery-v6")
  const aiQuery = useAiSettings(Boolean(statusQuery.data?.authenticated))
  const [selectedKind, setSelectedKind] = useState<ProviderKind | null>(null)
  const [modelQuery, setModelQuery] = useState("")
  const [modelsOpen, setModelsOpen] = useState(false)
  const [modelsByProvider, setModelsByProvider] = useState<Partial<Record<ProviderKind, AiModel[]>>>({})
  const modelPickerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!modelsOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node
        && !modelPickerRef.current?.contains(event.target)
      ) {
        setModelsOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setModelsOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [modelsOpen])

  const settings = aiQuery.data
  const activeKind: ProviderKind = selectedKind ?? settings?.activeProvider ?? "anthropic"
  const savedProvider = useMemo(
    () => settings?.providers.find((entry) => entry.kind === activeKind),
    [settings, activeKind],
  )
  const sourceDraft = useMemo(
    () => (savedProvider ? draftFromProvider(savedProvider) : null),
    [savedProvider],
  )
  const [draft, setDraft, updateDraftState] = useSourceDraft(sourceDraft, `${account}:${activeKind}`)

  const listedModels = modelsByProvider[activeKind] ?? EMPTY_MODELS
  const filteredModels = useMemo(() => {
    const needle = modelQuery.trim().toLowerCase()
    if (!needle) return listedModels.slice(0, 60)
    return listedModels
      .filter(
        (model) =>
          model.id.toLowerCase().includes(needle) || model.label.toLowerCase().includes(needle),
      )
      .slice(0, 60)
  }, [listedModels, modelQuery])

  const loadModels = useMutation({
    mutationFn: (current: DraftState) =>
      api.ai.models({
        provider: current.provider,
        apiKey: current.apiKey.trim() || null,
        baseUrl: current.provider === "custom" ? current.baseUrl.trim() || null : null,
      }),
    onSuccess: (response, current) => {
      setModelsByProvider((previous) => ({ ...previous, [current.provider]: response.models }))
      if (response.models.length > 0) setModelsOpen(true)
      const firstModel = response.models[0]?.id
      if (firstModel) {
        updateDraftState((latest) => {
          if (!latest || latest.provider !== current.provider || latest.model.trim()) return latest
          return { ...latest, model: firstModel }
        })
      }
    },
  })

  const save = useMutation({
    mutationFn: (current: DraftState) => {
      if (current.removing) return api.ai.remove(current.provider)
      return api.ai.save({
        provider: current.provider,
        apiKey: current.apiKey.trim() || null,
        clearKey: false,
        baseUrl: current.provider === "custom" ? current.baseUrl.trim() || null : null,
        model: current.model.trim(),
        webSearch: current.webSearch,
      })
    },
    onSuccess: (updated, current) => {
      cache.setQueryData(queryKeys.aiSettings, updated)
      const nextSaved =
        updated.providers.find((entry) => entry.kind === current.provider)
        ?? updated.providers[0]
      if (nextSaved) {
        setSelectedKind(nextSaved.kind)
        setDraft(draftFromProvider(nextSaved))
      }
      setModelsOpen(false)
      toast.success(t("settings.common.saved"))
    },
  })

  if (statusQuery.error && !statusQuery.data) return <SettingsError query={statusQuery} />
  if (statusQuery.isPending) return <SettingsLoading />
  if (!statusQuery.data?.authenticated) return <SignInRequired name={t("settings.nav.item.ai")} />
  if (aiQuery.error && !aiQuery.data) return <SettingsError query={aiQuery} />
  if (!settings || !draft || !savedProvider) return <SettingsLoading />

  const updateDraft = (patch: Partial<DraftState>) => {
    setDraft({ ...draft, ...patch })
    save.reset()
  }

  const switchProvider = (nextKind: ProviderKind) => {
    const nextSaved = settings.providers.find((entry) => entry.kind === nextKind)
    if (!nextSaved) return
    setSelectedKind(nextKind)
    setModelQuery("")
    setModelsOpen(false)
    save.reset()
    loadModels.reset()
  }

  const isDirty =
    draft.removing
    || Boolean(draft.apiKey.trim())
    || draft.model.trim() !== savedProvider.model
    || draft.webSearch !== savedProvider.webSearch
    || (draft.provider === "custom" && draft.baseUrl.trim() !== (savedProvider.baseUrl ?? ""))
    || (savedProvider.configured && settings.activeProvider !== draft.provider)

  const canFetchModels =
    draft.provider === "custom"
      ? Boolean(draft.baseUrl.trim())
      : Boolean(draft.apiKey.trim() || savedProvider.hasKey)

  const activeError = save.error ?? loadModels.error

  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.ai")} />
      {needsCompanion && <RecoveryNotice>{needsCompanion}</RecoveryNotice>}
      <fieldset disabled={save.isPending} className="min-w-0 space-y-5">
        <legend className="sr-only">{t("settings.nav.item.ai")}</legend>
        <Section title={t("settings.ai.title")} description={t("settings.ai.description")}>
          <div className="max-w-xl space-y-4">
            <div className="space-y-2">
              <Label htmlFor="ai-provider">{t("settings.ai.providerLabel")}</Label>
              <Select
                value={draft.provider}
                onValueChange={(value) => switchProvider(value as ProviderKind)}
              >
                <SelectTrigger id="ai-provider" className="border-edge bg-field">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROVIDERS.map((kind) => {
                    const entry = settings.providers.find((provider) => provider.kind === kind)
                    return (
                      <SelectItem key={kind} value={kind}>
                        {t(PROVIDER_LABELS[kind])}
                        {entry?.configured ? ` (${t("settings.ai.configuredBadge")})` : ""}
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
            </div>

            {draft.removing ? (
              <PendingRow
                title={t(PROVIDER_LABELS[draft.provider])}
                note={t("settings.letterboxd.profile.pendingRemovalNote")}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => updateDraft({ removing: false })}
                  >
                    {t("settings.collections.undo")}
                  </Button>
                }
              />
            ) : (
              <>
                {draft.provider === "custom" ? (
                  <div className="space-y-2">
                    <Label htmlFor="ai-base-url">{t("settings.ai.baseUrlLabel")}</Label>
                    <Input
                      id="ai-base-url"
                      type="url"
                      autoComplete="off"
                      spellCheck={false}
                      value={draft.baseUrl}
                      placeholder="http://localhost:11434/v1"
                      onChange={(event) => updateDraft({ baseUrl: event.target.value, apiKey: "" })}
                    />
                  </div>
                ) : null}

                <div className="space-y-2">
                  <Label htmlFor="ai-key">
                    {draft.provider === "custom"
                      ? t("settings.ai.keyOptionalLabel")
                      : t("settings.ai.keyLabel")}
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      id="ai-key"
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      value={draft.apiKey}
                      placeholder={savedProvider.hasKey ? t("settings.ai.keySaved") : undefined}
                      onChange={(event) => updateDraft({ apiKey: event.target.value })}
                    />
                    {savedProvider.configured ? (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => updateDraft({ apiKey: "", removing: true })}
                      >
                        {t("settings.ai.remove")}
                      </Button>
                    ) : null}
                  </div>
                </div>

                <div ref={modelPickerRef} className="space-y-2">
                  <Label htmlFor="ai-model">{t("settings.ai.modelLabel")}</Label>
                  <div className="flex gap-2">
                    <Input
                      id="ai-model"
                      autoComplete="off"
                      spellCheck={false}
                      value={draft.model}
                      placeholder={t("settings.ai.modelPlaceholder")}
                      onFocus={() => {
                        if (listedModels.length > 0) setModelsOpen(true)
                      }}
                      onChange={(event) => {
                        const value = event.target.value
                        updateDraft({ model: value })
                        setModelQuery(value)
                        if (listedModels.length > 0) setModelsOpen(true)
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!canFetchModels || loadModels.isPending}
                      onClick={() => loadModels.mutate(draft)}
                    >
                      <RefreshCw className={cn("size-4", loadModels.isPending && "animate-spin")} />
                      {t("settings.ai.loadModels")}
                    </Button>
                  </div>
                  {modelsOpen && listedModels.length > 0 ? (
                    <div className="space-y-2 rounded-lg border border-edge bg-field p-2">
                      <Input
                        value={modelQuery}
                        onChange={(event) => setModelQuery(event.target.value)}
                        placeholder={t("settings.ai.filterModelsPlaceholder")}
                        aria-label={t("settings.ai.filterModelsPlaceholder")}
                        className="h-8 border-hairline bg-background/60 text-xs"
                      />
                      <div
                        role="listbox"
                        aria-label={t("settings.ai.modelLabel")}
                        className="flex max-h-48 flex-col gap-0.5 overflow-y-auto"
                      >
                        {filteredModels.map((model) => {
                          const selected = model.id === draft.model
                          return (
                            <Pressable
                              key={model.id}
                              role="option"
                              aria-selected={selected}
                              onClick={() => updateDraft({ model: model.id })}
                              className={cn(
                                "flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition",
                                selected
                                  ? "bg-primary text-primary-foreground"
                                  : "text-foreground/90 hover:bg-card",
                              )}
                            >
                              <span className="truncate font-medium">{model.label}</span>
                              <span className="flex shrink-0 items-center gap-1.5 opacity-75">
                                {model.supportsWebSearch ? <Globe className="size-3" /> : null}
                                <span className="font-mono text-[11px]">{model.id}</span>
                              </span>
                            </Pressable>
                          )
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>

                {savedProvider.supportsWebSearch ? (
                  <div className="space-y-2">
                    <Label htmlFor="ai-web-search">{t("settings.ai.webSearchLabel")}</Label>
                    <Select
                      value={draft.webSearch ? "on" : "off"}
                      onValueChange={(value) => updateDraft({ webSearch: value === "on" })}
                    >
                      <SelectTrigger id="ai-web-search" className="w-44 border-edge bg-field">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="on">{t("settings.ai.webSearchOn")}</SelectItem>
                        <SelectItem value="off">{t("settings.ai.webSearchOff")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </Section>
      </fieldset>
      {activeError ? (
        <p role="alert" className="text-sm text-destructive">
          {activeError.message}
        </p>
      ) : null}
      <SaveBar
        dirty={isDirty}
        saving={save.isPending}
        onSave={() => save.mutate(draft)}
        onDiscard={() => {
          const defaultKind = settings.activeProvider ?? "anthropic"
          const defaultProvider =
            settings.providers.find((entry) => entry.kind === defaultKind) ?? savedProvider
          setSelectedKind(null)
          setDraft(draftFromProvider(defaultProvider))
          setModelQuery("")
          setModelsOpen(false)
          save.reset()
          loadModels.reset()
        }}
        onReset={() => {
          setDraft({
            ...draftFromProvider(savedProvider),
            removing: savedProvider.configured,
          })
          save.reset()
        }}
      />
    </div>
  )
}
