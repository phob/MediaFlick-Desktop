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
import { api, type AppearanceSettings, type RatingSourceDefinition } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n, type TranslationKey, type Translator } from "@/lib/i18n"
import { useHome } from "@/lib/home-queries"
import { useRatingsStatus } from "@/lib/integration-queries"
import { useItem, useNextUp } from "@/lib/item-queries"
import { queryKeys } from "@/lib/query-client"
import {
  createStaticRatingsContext,
  RatingsContext,
  type RatingsContextValue,
} from "@/lib/rating-context"
import { usePrefersReducedMotion } from "@/lib/reduced-motion"
import { accountKey, useStatus } from "@/lib/session-queries"
import { isSettingsNumberValid } from "@/lib/settings-numbers"
import { useSettings } from "@/lib/settings-queries"
import type { CSSVariableProperties } from "@/lib/style"
import { DEFAULT_VIEWING, useViewing } from "@/lib/viewing"
import { same } from "./helpers"
import {
  ensureAccountUnchanged,
  patchScopedApplication,
  patchScopedViewing,
  pickAppearanceViewing,
  type AppearanceViewingSlice,
} from "./scoped-save"
import {
  AccountSectionSignInNote,
  PageTitle,
  Section,
  SelectField,
  SettingsError,
  SettingsLoading,
  SettingsRow,
} from "./shared"
import { validateAppearanceViewingDraft } from "./viewing-validation"

const PREVIEW_DELAY_RANGE = [200, 2000] as const

const POSTER_WIDTHS = [
  [120, "settings.viewing.posterWidth.small"],
  [144, "settings.viewing.posterWidth.medium"],
  [168, "settings.viewing.posterWidth.default"],
  [200, "settings.viewing.posterWidth.large"],
  [240, "settings.viewing.posterWidth.extraLarge"],
] as const satisfies ReadonlyArray<readonly [number, TranslationKey]>

function posterWidthOptions(current: number, i18n: Translator) {
  const known = POSTER_WIDTHS.some(([width]) => width === current)
  return [
    ...(known ? [] : [{ value: String(current), label: i18n.t("settings.viewing.posterWidth.currentPx", { width: current }), disabled: true }]),
    ...POSTER_WIDTHS.map(([width, key]) => ({
      value: String(width),
      label: i18n.t("settings.viewing.posterWidth.namedPx", { name: i18n.t(key), width }),
    })),
  ]
}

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

const NO_RATINGS: RatingsContextValue = createStaticRatingsContext(
  new Map(),
  [],
  new Map(),
)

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

type SubmittedAppearance = {
  appearance: AppearanceSettings | undefined
  viewing: AppearanceViewingSlice | undefined
  viewingBaseline: AppearanceViewingSlice | undefined
  showScrollbars: boolean
  appearanceChanged: boolean
  viewingChanged: boolean
  scrollbarsChanged: boolean
}

export function Appearance() {
  const i18n = useI18n()
  const { t } = i18n
  const statusQuery = useStatus()
  const { data: status } = statusQuery
  const signedIn = Boolean(status?.authenticated)
  const settingsQuery = useSettings()
  const viewing = useViewing()
  const cache = useQueryClient()
  const account = accountKey(status)
  const ratingsQuery = useRatingsStatus(signedIn)
  const { data: settings } = settingsQuery
  const { data: ratings } = ratingsQuery

  const viewingSource = useMemo(
    () => (viewing.data ? pickAppearanceViewing(viewing.data) : undefined),
    [viewing.data],
  )
  const [draft, setDraft, , acceptSaved] = useSourceDraft(settings?.appearance, account)
  const [viewingDraft, setViewingDraft, , acceptViewing] = useSourceDraft(viewingSource, account)
  const [scrollbarsDraft, setScrollbarsDraft, , acceptScrollbars] = useSourceDraft(
    settings?.client.application.showScrollbars,
  )

  const mutation = useMutation({
    mutationFn: async (submitted: SubmittedAppearance) => {
      if (!settings) return
      let currentSettings = settings
      if (submitted.appearanceChanged && submitted.appearance) {
        ensureAccountUnchanged(cache, account, t("settings.accountChanged"))
        currentSettings = await api.settingsPatch.appearance(submitted.appearance)
        ensureAccountUnchanged(cache, account, t("settings.accountChanged"))
        cache.setQueryData(queryKeys.settings, currentSettings)
        acceptSaved(currentSettings.appearance, submitted.appearance)
      }
      if (submitted.scrollbarsChanged) {
        currentSettings = await patchScopedApplication(cache, currentSettings, {
          showScrollbars: submitted.showScrollbars,
        })
        acceptScrollbars(currentSettings.client.application.showScrollbars, submitted.showScrollbars)
      }
      if (submitted.viewingChanged && submitted.viewing) {
        const savedViewing = await patchScopedViewing(
          cache,
          account,
          t("settings.accountChanged"),
          submitted.viewing,
          submitted.viewingBaseline,
        )
        acceptViewing(pickAppearanceViewing(savedViewing), submitted.viewing)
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
  if (settingsQuery.error && !settings) {
    return (
      <SettingsError
        title={t("settings.appearance.settingsUnavailable")}
        error={settingsQuery.error}
        onRetry={() => void settingsQuery.refetch()}
      />
    )
  }
  if (!settings || !draft || scrollbarsDraft === undefined) return <SettingsLoading />

  const update = <Key extends keyof AppearanceSettings>(key: Key, value: AppearanceSettings[Key]) =>
    setDraft({ ...draft, [key]: value })
  const updateViewing = <Key extends keyof AppearanceViewingSlice>(
    key: Key,
    value: AppearanceViewingSlice[Key],
  ) => {
    if (!viewingDraft) return
    setViewingDraft({ ...viewingDraft, [key]: value })
  }

  const validIntensity = (value: number) => isSettingsNumberValid(value, 0, 100)
  const validViewing = !signedIn || !viewingDraft || validateAppearanceViewingDraft(viewingDraft)
  const validAppearance = !signedIn ||
    (validIntensity(draft.artworkIntensity) && validIntensity(draft.backdropIntensity))
  const validDelay = viewingDraft === undefined ||
    isSettingsNumberValid(viewingDraft.previewDelayMs, ...PREVIEW_DELAY_RANGE)

  const previewAppearance = {
    ...draft,
    artworkIntensity: validIntensity(draft.artworkIntensity)
      ? draft.artworkIntensity
      : settings.appearance.artworkIntensity,
    backdropIntensity: validIntensity(draft.backdropIntensity)
      ? draft.backdropIntensity
      : settings.appearance.backdropIntensity,
  }
  const effectiveDelay = viewingDraft !== undefined && validDelay
    ? viewingDraft.previewDelayMs
    : viewing.data?.previewDelayMs

  const scrollbarsDirty = scrollbarsDraft !== settings.client.application.showScrollbars
  const appearanceDirty = signedIn && !same(draft, settings.appearance)
  const viewingDirty = Boolean(signedIn && viewingSource && viewingDraft && !same(viewingDraft, viewingSource))
  const dirty = scrollbarsDirty || appearanceDirty || viewingDirty

  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.appearance")} />
      {signedIn ? (
        <>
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
            {viewingDraft && (
              <>
                <SettingsRow controlId="settings-text-size" title={t("settings.viewing.textSize.title")}>
                  <SettingsNumberField
                    id="settings-text-size"
                    label={t("settings.viewing.textSize.ariaLabel")}
                    min={80}
                    max={150}
                    value={viewingDraft.textScale}
                    onValueChange={(value) => updateViewing("textScale", value)}
                  />
                </SettingsRow>
                <SettingsRow controlId="settings-poster-width" title={t("settings.viewing.posterWidth.title")}>
                  <SelectField
                    id="settings-poster-width"
                    label={t("settings.viewing.posterWidth.title")}
                    value={String(viewingDraft.posterSize)}
                    onValueChange={(value) => updateViewing("posterSize", Number(value))}
                    options={posterWidthOptions(viewingDraft.posterSize, i18n)}
                  />
                </SettingsRow>
              </>
            )}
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
                disabled={!draft.cardPreviews || viewingDraft === undefined}
                validate={viewingDraft !== undefined}
                value={viewingDraft?.previewDelayMs ?? NaN}
                onValueChange={(value) => updateViewing("previewDelayMs", value)}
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
        </>
      ) : (
        <Section
          title={t("settings.appearance.accountSection.title")}
          description={t("settings.appearance.accountSection.description")}
        >
          <AccountSectionSignInNote description={t("settings.appearance.accountSection.signInNote")} />
        </Section>
      )}
      <Section
        title={t("settings.appearance.artworkMotion.title")}
        description={signedIn
          ? t("settings.appearance.artworkMotion.description")
          : t("settings.appearance.artworkMotion.signedOutDescription")}
      >
        {signedIn && (
          <>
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
          </>
        )}
        <SettingsRow
          controlId="settings-show-scrollbars"
          title={t("settings.application.scrollbars.title")}
          description={t("settings.application.scrollbars.description")}
        >
          <Switch
            id="settings-show-scrollbars"
            aria-describedby="settings-show-scrollbars-help"
            aria-label={t("settings.application.scrollbars.title")}
            checked={scrollbarsDraft}
            onCheckedChange={setScrollbarsDraft}
          />
        </SettingsRow>
      </Section>
      <SaveBar
        saveDisabled={!validAppearance || !validViewing}
        dirty={dirty}
        saving={mutation.isPending}
        onSave={() =>
          mutation.mutate({
            appearance: signedIn ? draft : undefined,
            viewing: signedIn ? viewingDraft : undefined,
            viewingBaseline: signedIn ? viewingSource : undefined,
            showScrollbars: scrollbarsDraft,
            appearanceChanged: appearanceDirty,
            viewingChanged: viewingDirty,
            scrollbarsChanged: scrollbarsDirty,
          })}
        onDiscard={() => {
          setScrollbarsDraft(settings.client.application.showScrollbars)
          if (signedIn) {
            setDraft(settings.appearance)
            if (viewingSource) setViewingDraft(viewingSource)
          }
        }}
        onReset={() => {
          setScrollbarsDraft(settings.defaults.client.application.showScrollbars)
          if (signedIn) {
            setDraft(settings.defaults.appearance)
            if (viewingSource) setViewingDraft(pickAppearanceViewing(DEFAULT_VIEWING))
          }
        }}
      />
    </div>
  )
}
