import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Film } from "lucide-react"
import { useContext, useEffect, useId, useMemo } from "react"
import { toast } from "sonner"
import { MediaCard } from "@/components/MediaCard"
import { PreviewProvider, type PreviewDependencies } from "@/components/PreviewCard"
import SaveBar from "@/components/SettingsSaveBar"
import SettingsNumberField from "@/components/SettingsNumberField"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { useSourceDraft } from "@/hooks/use-source-draft"
import { api, viewingSettingsWrite, type AppearanceSettings, type RatingSourceDefinition, type Status } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n } from "@/lib/i18n"
import { useHome } from "@/lib/home-queries"
import { useRatingsStatus } from "@/lib/integration-queries"
import { useItem, useNextUp } from "@/lib/item-queries"
import { accountKey, useStatus } from "@/lib/session-queries"
import { useSettings } from "@/lib/settings-queries"
import { queryKeys } from "@/lib/query-client"
import { RatingsContext, type RatingsContextValue } from "@/lib/rating-context"
import { usePrefersReducedMotion } from "@/lib/reduced-motion"
import { isSettingsNumberValid } from "@/lib/settings-numbers"
import type { CSSVariableProperties } from "@/lib/style"
import { DEFAULT_VIEWING, useViewing } from "@/lib/viewing"
import { same } from "./helpers"
import {
  PageTitle,
  Section,
  SelectField,
  SettingsError,
  SettingsLoading,
  SettingsRow,
  SignInRequired,
} from "./shared"

const PREVIEW_DELAY_RANGE = [200, 2000] as const

export function RatingSourceSelector({
  sources,
  selected,
  enabled,
  onChange,
  legend,
}: {
  sources: RatingSourceDefinition[]
  selected: string[]
  enabled: boolean
  onChange: (sources: string[]) => void
  legend?: string
}) {
  const { t } = useI18n()
  const chosen = new Set(selected)
  const helpId = useId()
  return (
    <fieldset className="rating-source-selector" disabled={!enabled} aria-describedby={helpId}>
      <legend className="sr-only">{legend ?? t("settings.appearance.ratingSources.title")}</legend>
      <div className="rating-source-options">
        {sources.map((source) => {
          const range = source.format === "percent" ? "0–100%" : `0–${source.scaleMax}`
          return (
            <Label key={source.id} data-selected={chosen.has(source.id)} className="leading-normal">
              <Checkbox
                aria-label={source.label}
                disabled={!enabled}
                checked={chosen.has(source.id)}
                onCheckedChange={(checked) => {
                  const next = checked === true
                    ? [...selected, source.id]
                    : selected.filter((id) => id !== source.id)
                  onChange([...new Set(next)])
                }}
              />
              <span>
                <strong>{source.label}</strong>
                <small>
                  {source.known
                    ? range
                    : t("settings.appearance.ratingSources.newlyObserved", { range })}
                </small>
              </span>
            </Label>
          )
        })}
      </div>
      <p id={helpId} className="mt-3 text-xs text-muted-foreground">
        {enabled
          ? t("settings.appearance.ratingSources.enabledHelp")
          : t("settings.appearance.ratingSources.unavailableHelp")}
      </p>
    </fieldset>
  )
}

const NO_RATINGS: RatingsContextValue = {
  items: new Map(),
  selected: [],
  definitions: new Map(),
  register: () => () => {},
}

const PREVIEW_DEPENDENCIES: PreviewDependencies = {
  item: useItem,
  nextUp: useNextUp,
  play: () => ({ isPending: false, mutate: () => {} }),
  favorite: () => ({ isPending: false, mutate: () => {} }),
  played: () => ({ isPending: false, mutate: () => {} }),
}

const PANEL_HOST = document.createElement("div")

function AppearancePreview({ appearance, previewDelay }: { appearance: AppearanceSettings; previewDelay?: number }) {
  const { t } = useI18n()
  const systemReducedMotion = usePrefersReducedMotion()
  const reducedMotion = systemReducedMotion || appearance.reducedMotion
  const home = useHome()
  const savedRatings = useContext(RatingsContext)
  const draftRatings = useMemo<RatingsContextValue | null>(
    () => savedRatings && { ...savedRatings, selected: appearance.ratingSources },
    [savedRatings, appearance.ratingSources],
  )
  useEffect(() => {
    document.body.appendChild(PANEL_HOST)
    return () => PANEL_HOST.remove()
  }, [])
  useEffect(() => {
    PANEL_HOST.dataset.accent = appearance.accent
    PANEL_HOST.dataset.density = appearance.density
    PANEL_HOST.dataset.reducedMotion = String(reducedMotion)
    PANEL_HOST.style.setProperty("--artwork-intensity", String(appearance.artworkIntensity / 100))
    PANEL_HOST.style.setProperty("--backdrop-intensity", String(appearance.backdropIntensity / 100))
  }, [appearance.accent, appearance.density, appearance.artworkIntensity, appearance.backdropIntensity, reducedMotion])
  const style: CSSVariableProperties = {
    "--artwork-intensity": String(appearance.artworkIntensity / 100),
    "--backdrop-intensity": String(appearance.backdropIntensity / 100),
  }
  const resume = home.data?.continueWatching[0]
  const recent = home.data?.rows.find((row) => row.id === "recentlyAdded")?.items.slice(0, 4) ?? []

  return (
    <figure
      className="appearance-preview"
      data-accent={appearance.accent}
      data-density={appearance.density}
      data-reduced-motion={reducedMotion}
      data-card-previews={appearance.cardPreviews}
      data-media-info={appearance.showMediaInfo}
      style={style}
      aria-labelledby="appearance-preview-title"
      aria-describedby="appearance-preview-description appearance-preview-motion-status"
    >
      <figcaption className="sr-only">
        <span id="appearance-preview-title">{t("settings.appearance.preview.title")}</span>
        <span id="appearance-preview-description">
          {t("settings.appearance.preview.description")}
        </span>
      </figcaption>
      <PreviewProvider
        enabled={appearance.cardPreviews}
        delay={previewDelay}
        container={PANEL_HOST}
        dependencies={PREVIEW_DEPENDENCIES}
      >
        <div className="appearance-preview-stage" aria-hidden>
          <div className="appearance-preview-backdrop" />
          <header className="appearance-preview-chrome">
            <span className="appearance-preview-brand"><Film /></span>
            <span className="appearance-preview-wordmark">Media<span>Flick</span></span>
            <span>{t("sidebar.nav.home")}</span>
            <span>{t("browse.movies")}</span>
            <span>{t("browse.series")}</span>
            <span className="appearance-preview-online">{t("settings.appearance.preview.online")}</span>
          </header>
          <div className="appearance-preview-shelf">
            <RatingsContext.Provider value={draftRatings ?? NO_RATINGS}>
              <div className="flex items-center gap-3">
                <span className="rail-marker" />
                <h3 className="text-base font-semibold tracking-tight">{t("settings.appearance.preview.recentlyAdded")}</h3>
                <span className="rail-rule min-w-6 flex-1" />
              </div>
              {home.isPending ? (
                <div className="flex gap-[var(--card-gap)] overflow-hidden pt-1">
                  {Array.from({ length: 4 }, (_, index) => (
                    <Skeleton key={index} className="h-poster-h w-poster-w shrink-0 rounded-lg" />
                  ))}
                </div>
              ) : recent.length === 0 ? (
                <p className="appearance-preview-empty">
                  {t("settings.appearance.preview.empty")}
                </p>
              ) : (
                <div className="flex gap-[var(--card-gap)] overflow-hidden pt-1 pb-1">
                  {resume && <MediaCard item={resume} landscape interactive={false} className="home-media-card shrink-0" />}
                  {recent.map((item) => (
                    <MediaCard key={item.id} item={item} interactive={false} className="home-media-card shrink-0" />
                  ))}
                </div>
              )}
            </RatingsContext.Provider>
          </div>
        </div>
      </PreviewProvider>
      <div className="appearance-preview-motion">
        <span className="appearance-preview-motion-label">{t("settings.appearance.preview.motionLabel")}</span>
        <span
          key={String(reducedMotion)}
          className="appearance-preview-motion-track"
          aria-hidden
        >
          <span />
        </span>
        <span id="appearance-preview-motion-status">
          {reducedMotion
            ? systemReducedMotion
              ? t("settings.appearance.preview.motionReducedSystem")
              : t("settings.appearance.preview.motionReduced")
            : t("settings.appearance.preview.motionGentle")}
        </span>
      </div>
    </figure>
  )
}

export function Appearance() {
  const { t } = useI18n()
  const statusQuery = useStatus()
  const { data: status } = statusQuery
  const settingsQuery = useSettings()
  const viewing = useViewing()
  const cache = useQueryClient()
  const account = accountKey(status)
  const [previewDelay, setPreviewDelay, , acceptDelay] = useSourceDraft(viewing.data?.previewDelayMs, account)
  const ratingsQuery = useRatingsStatus(Boolean(status?.authenticated))
  const { data: settings } = settingsQuery
  const { data: ratings } = ratingsQuery
  const [draft, setDraft, , acceptSaved] = useSourceDraft(settings?.appearance, account)
  const mutation = useMutation({
    mutationFn: async (submitted: { appearance: AppearanceSettings; previewDelay: number | undefined }) => {
      const checkAccount = () => {
        if (accountKey(cache.getQueryData<Status>(queryKeys.status)) !== account) {
          throw new Error(t("settings.accountChanged"))
        }
      }
      checkAccount()
      if (!same(submitted.appearance, settings?.appearance)) {
        const saved = await api.settingsPatch.appearance(submitted.appearance)
        checkAccount()
        cache.setQueryData(queryKeys.settings, saved)
        acceptSaved(saved.appearance, submitted.appearance)
      }
      if (submitted.previewDelay !== undefined && submitted.previewDelay !== viewing.data?.previewDelayMs) {
        const current = await api.viewing()
        checkAccount()
        const saved = await api.saveViewing(viewingSettingsWrite({ ...current, previewDelayMs: submitted.previewDelay }, current))
        checkAccount()
        cache.setQueryData(queryKeys.viewing(account), saved)
        acceptDelay(saved.previewDelayMs, submitted.previewDelay)
      }
    },
    onSuccess: () => toast.success(t("settings.appearance.saved")),
    onError: (error: Error) => toastFailure(error),
  })
  if (statusQuery.error && !status) {
    return (
      <SettingsError
        title={t("settings.appearance.unavailable")}
        error={statusQuery.error}
        onRetry={() => void statusQuery.refetch()}
      />
    )
  }
  if (statusQuery.isPending) return <SettingsLoading />
  if (!status?.authenticated) return <SignInRequired name={t("settings.nav.item.appearance")} />
  if (settingsQuery.error && !settings) {
    return (
      <SettingsError
        title={t("settings.appearance.settingsUnavailable")}
        error={settingsQuery.error}
        onRetry={() => void settingsQuery.refetch()}
      />
    )
  }
  if (!settings || !draft) return <SettingsLoading />

  const update = <Key extends keyof AppearanceSettings>(key: Key, value: AppearanceSettings[Key]) =>
    setDraft({ ...draft, [key]: value })
  const validIntensity = (value: number) => isSettingsNumberValid(value, 0, 100)
  const validDelay = previewDelay === undefined || isSettingsNumberValid(previewDelay, ...PREVIEW_DELAY_RANGE)
  const previewAppearance = {
    ...draft,
    artworkIntensity: validIntensity(draft.artworkIntensity)
      ? draft.artworkIntensity
      : settings.appearance.artworkIntensity,
    backdropIntensity: validIntensity(draft.backdropIntensity)
      ? draft.backdropIntensity
      : settings.appearance.backdropIntensity,
  }
  const effectiveDelay = previewDelay !== undefined && validDelay ? previewDelay : viewing.data?.previewDelayMs

  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.appearance")} />
      <Section
        title={t("settings.appearance.preview.sectionTitle")}
        description={t("settings.appearance.preview.sectionDescription")}
      >
        <AppearancePreview appearance={previewAppearance} previewDelay={effectiveDelay} />
      </Section>
      <Section title={t("settings.appearance.style.title")} description={t("settings.appearance.style.description")}>
        <SettingsRow
          controlId="settings-accent"
          title={t("settings.appearance.accent.title")}
          description={t("settings.appearance.accent.description")}
        >
          <SelectField
            id="settings-accent"
            aria-describedby="settings-accent-help"
            label={t("settings.appearance.accent.title")}
            value={draft.accent}
            onValueChange={(accent) => update("accent", accent)}
            options={[
              { value: "signal", label: t("settings.appearance.accent.signal") },
              { value: "cobalt", label: t("settings.appearance.accent.cobalt") },
              { value: "amber", label: t("settings.appearance.accent.amber") },
              { value: "violet", label: t("settings.appearance.accent.violet") },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          controlId="settings-density"
          title={t("settings.appearance.density.title")}
          description={t("settings.appearance.density.description")}
        >
          <SelectField
            id="settings-density"
            aria-describedby="settings-density-help"
            label={t("settings.appearance.density.title")}
            value={draft.density}
            onValueChange={(density) => update("density", density)}
            options={[
              { value: "comfortable", label: t("settings.appearance.density.comfortable") },
              { value: "compact", label: t("settings.appearance.density.compact") },
            ]}
          />
        </SettingsRow>
      </Section>
      <Section title={t("settings.appearance.cards.title")} description={t("settings.appearance.cards.description")}>
        <SettingsRow
          controlId="settings-card-previews"
          title={t("settings.appearance.cardPreviews.title")}
          description={t("settings.appearance.cardPreviews.description")}
        >
          <Switch
            id="settings-card-previews"
            aria-describedby="settings-card-previews-help"
            aria-label={t("settings.appearance.cardPreviews.ariaLabel")}
            checked={draft.cardPreviews}
            onCheckedChange={(cardPreviews) => update("cardPreviews", cardPreviews)}
          />
        </SettingsRow>
        <SettingsRow
          controlId="card-preview-delay"
          title={t("settings.appearance.cardPreviewDelay.title")}
          description={t("settings.appearance.cardPreviewDelay.description")}
        >
          <SettingsNumberField
            id="card-preview-delay"
            aria-describedby="card-preview-delay-help"
            label={t("settings.appearance.cardPreviewDelay.title")}
            min={PREVIEW_DELAY_RANGE[0]}
            max={PREVIEW_DELAY_RANGE[1]}
            sliderStep={50}
            disabled={!draft.cardPreviews || previewDelay === undefined}
            validate={previewDelay !== undefined}
            value={previewDelay ?? NaN}
            onValueChange={setPreviewDelay}
          />
          {viewing.error && (
            <Button variant="ghost" onClick={() => void viewing.refetch()}>{t("settings.appearance.cardPreviewDelay.retry")}</Button>
          )}
        </SettingsRow>
        <SettingsRow
          controlId="settings-media-info"
          title={t("settings.appearance.mediaInfo.title")}
          description={t("settings.appearance.mediaInfo.description")}
        >
          <Switch
            id="settings-media-info"
            aria-describedby="settings-media-info-help"
            aria-label={t("settings.appearance.mediaInfo.ariaLabel")}
            checked={draft.showMediaInfo}
            onCheckedChange={(showMediaInfo) => update("showMediaInfo", showMediaInfo)}
          />
        </SettingsRow>
        <div className="border-t border-border pt-5">
          <h3 className="font-medium">{t("settings.appearance.ratingSources.title")}</h3>
          <p className="mt-1 mb-4 text-sm text-muted-foreground">
            {t("settings.appearance.ratingSources.description")}
          </p>
          {ratingsQuery.error && !ratings ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-sm">
              <span>{t("settings.appearance.ratingSources.loadFailed")}</span>
              <Button size="sm" variant="outline" onClick={() => void ratingsQuery.refetch()}>{t("common.tryAgain")}</Button>
            </div>
          ) : (
            <RatingSourceSelector
              sources={ratings?.sources ?? []}
              selected={draft.ratingSources}
              enabled={Boolean(ratings?.selectionEnabled)}
              onChange={(ratingSources) => update("ratingSources", ratingSources)}
            />
          )}
        </div>
      </Section>
      <Section title={t("settings.appearance.artworkMotion.title")} description={t("settings.appearance.artworkMotion.description")}>
        <SettingsRow
          controlId="artwork-intensity"
          title={t("settings.appearance.artworkIntensity.title")}
          description={t("settings.appearance.artworkIntensity.description")}
        >
          <SettingsNumberField
            id="artwork-intensity"
            label={t("settings.appearance.artworkIntensity.title")}
            unit="percent"
            aria-describedby="artwork-intensity-help"
            min={0}
            max={100}
            value={draft.artworkIntensity}
            onValueChange={(artworkIntensity) => update("artworkIntensity", artworkIntensity)}
          />
        </SettingsRow>
        <SettingsRow
          controlId="backdrop-intensity"
          title={t("settings.appearance.backdropIntensity.title")}
          description={t("settings.appearance.backdropIntensity.description")}
        >
          <SettingsNumberField
            id="backdrop-intensity"
            label={t("settings.appearance.backdropIntensity.title")}
            unit="percent"
            aria-describedby="backdrop-intensity-help"
            min={0}
            max={100}
            value={draft.backdropIntensity}
            onValueChange={(backdropIntensity) => update("backdropIntensity", backdropIntensity)}
          />
        </SettingsRow>
        <SettingsRow
          controlId="settings-reduce-motion"
          title={t("settings.appearance.reduceMotion.title")}
          description={t("settings.appearance.reduceMotion.description")}
        >
          <Switch
            id="settings-reduce-motion"
            aria-describedby="settings-reduce-motion-help"
            aria-label={t("settings.appearance.reduceMotion.title")}
            checked={draft.reducedMotion}
            onCheckedChange={(reducedMotion) => update("reducedMotion", reducedMotion)}
          />
        </SettingsRow>
      </Section>
      <SaveBar
        saveDisabled={!validIntensity(draft.artworkIntensity) || !validIntensity(draft.backdropIntensity) || !validDelay}
        dirty={!same(draft, settings.appearance) || previewDelay !== viewing.data?.previewDelayMs}
        saving={mutation.isPending}
        onSave={() => mutation.mutate({ appearance: draft, previewDelay })}
        onDiscard={() => {
          setDraft(settings.appearance)
          setPreviewDelay(viewing.data?.previewDelayMs)
        }}
        onReset={() => {
          if (previewDelay !== undefined) setPreviewDelay(DEFAULT_VIEWING.previewDelayMs)
          setDraft(settings.defaults.appearance)
        }}
      />
    </div>
  )
}
