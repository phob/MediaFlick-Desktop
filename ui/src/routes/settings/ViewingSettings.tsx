import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import SaveBar from "@/components/SettingsSaveBar"
import SettingsNumberField from "@/components/SettingsNumberField"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { useSourceDraft } from "@/hooks/use-source-draft"
import { api, viewingSettingsWrite, type Library, type StartupDestination, type ViewingSettings as ViewingDraft } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n, type TranslationKey, type Translator } from "@/lib/i18n"
import { useLibraries } from "@/lib/library-queries"
import { accountKey, useStatus } from "@/lib/session-queries"
import { invalidateEpisodeOrderSurfaces, queryKeys } from "@/lib/query-client"
import { DEFAULT_VIEWING, useViewing } from "@/lib/viewing"
import { same } from "./helpers"
import { parseLanguageList, validateViewingDraft } from "./viewing-validation"
import {
  PageTitle,
  Section,
  SelectField,
  SettingsError,
  SettingsLoading,
  SettingsRow,
  SignInRequired,
  type SelectOption,
} from "./shared"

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

type StartupOption = Exclude<StartupDestination, { library: string }> | `library:${string}`

function startupOption(destination: StartupDestination): StartupOption {
  return typeof destination === "object" ? `library:${destination.library}` : destination
}

function startupDestination(option: StartupOption): StartupDestination {
  if (option === "home" || option === "calendar" || option === "last") return option
  return { library: option.slice("library:".length) }
}

function startupOptions(
  destination: StartupDestination,
  libraries: readonly Library[],
  i18n: Translator,
): SelectOption<StartupOption>[] {
  const unlisted = typeof destination === "object" && !libraries.some((library) => library.id === destination.library)
  return [
    { value: "home", label: i18n.t("sidebar.nav.home") },
    ...(unlisted ? [{ value: startupOption(destination), label: i18n.t("settings.viewing.startup.savedLibrary") }] : []),
    ...libraries.map((library) => ({ value: startupOption({ library: library.id }), label: library.name })),
    { value: "calendar", label: i18n.t("home.release.heading") },
    { value: "last", label: i18n.t("settings.viewing.startup.lastPage") },
  ]
}

export default function ViewingSettings() {
  const i18n = useI18n()
  const { t } = i18n
  const cache = useQueryClient()
  const query = useViewing()
  const libraries = useLibraries()
  const { data: status } = useStatus()
  const account = accountKey(status)
  const [draft, setDraft, , acceptSaved] = useSourceDraft(query.data, account)
  const [audioText, setAudioText, , acceptAudio] = useSourceDraft(query.data?.audioLanguages.join(", "), account)
  const [subtitleText, setSubtitleText, , acceptSubtitles] =
    useSourceDraft(query.data?.subtitleLanguages.join(", "), account)
  const save = useMutation({
    mutationFn: (submitted: ViewingDraft) => api.saveViewing(viewingSettingsWrite(submitted, query.data)),
    onSuccess: (saved, submitted) => {
      cache.setQueryData(queryKeys.viewing(account), saved)
      invalidateEpisodeOrderSurfaces(cache)
      acceptSaved(saved, submitted)
      acceptAudio(saved.audioLanguages.join(", "), submitted.audioLanguages.join(", "))
      acceptSubtitles(saved.subtitleLanguages.join(", "), submitted.subtitleLanguages.join(", "))
      toast.success(t("settings.viewing.saved"))
    },
    onError: (error: Error) => toastFailure(error),
  })
  if (!status?.authenticated) return <SignInRequired name={t("settings.nav.item.viewing")} />
  if (query.error && !draft) return <SettingsError error={query.error} onRetry={() => void query.refetch()} />
  if (!draft) return <SettingsLoading />
  const update = <Key extends keyof ViewingDraft>(key: Key, value: ViewingDraft[Key]) =>
    setDraft({ ...draft, [key]: value })
  const validation = validateViewingDraft(draft, audioText, subtitleText, i18n)
  const dirty = !same(draft, query.data) ||
    audioText !== query.data?.audioLanguages.join(", ") ||
    subtitleText !== query.data?.subtitleLanguages.join(", ")
  const saveDraft = () => {
    if (!validation.valid) return
    const submitted = {
      ...draft,
      audioLanguages: parseLanguageList(audioText),
      subtitleLanguages: parseLanguageList(subtitleText),
    }
    setDraft(submitted)
    setAudioText(submitted.audioLanguages.join(", "))
    setSubtitleText(submitted.subtitleLanguages.join(", "))
    save.mutate(submitted)
  }

  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.viewing")} />
      <Section title={t("settings.viewing.episodes.title")}>
        <SettingsRow
          controlId="settings-spoiler-protection"
          title={t("settings.viewing.spoilerProtection.title")}
          description={t("settings.viewing.spoilerProtection.description")}
        >
          <Switch
            id="settings-spoiler-protection"
            aria-describedby="settings-spoiler-protection-help"
            aria-label={t("settings.viewing.spoilerProtection.title")}
            checked={draft.spoilerProtection}
            onCheckedChange={(value) => update("spoilerProtection", value)}
          />
        </SettingsRow>
        <SettingsRow controlId="settings-next-episode" title={t("settings.viewing.nextEpisode.title")}>
          <SelectField
            id="settings-next-episode"
            label={t("settings.viewing.nextEpisode.title")}
            value={draft.nextEpisode}
            onValueChange={(value) => update("nextEpisode", value)}
            options={[
              { value: "off", label: t("settings.viewing.nextEpisode.off") },
              { value: "ask", label: t("settings.viewing.nextEpisode.ask") },
              { value: "auto", label: t("settings.viewing.nextEpisode.auto") },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          controlId="settings-playback-episode-order"
          title={t("settings.viewing.playbackEpisodeOrder.title")}
          description={t("settings.viewing.playbackEpisodeOrder.description")}
        >
          <SelectField
            id="settings-playback-episode-order"
            label={t("settings.viewing.playbackEpisodeOrder.title")}
            aria-describedby="settings-playback-episode-order-help"
            value={draft.playbackEpisodeOrder}
            onValueChange={(value) => update("playbackEpisodeOrder", value)}
            options={[
              { value: "sequential", label: t("settings.viewing.playbackEpisodeOrder.sequential") },
              { value: "unwatched", label: t("settings.viewing.playbackEpisodeOrder.unwatched") },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          controlId="settings-series-next-up-order"
          title={t("settings.viewing.seriesNextUpOrder.title")}
          description={t("settings.viewing.seriesNextUpOrder.description")}
        >
          <SelectField
            id="settings-series-next-up-order"
            label={t("settings.viewing.seriesNextUpOrder.title")}
            aria-describedby="settings-series-next-up-order-help"
            value={draft.seriesNextUpOrder}
            onValueChange={(value) => update("seriesNextUpOrder", value)}
            options={[
              { value: "unwatched", label: t("settings.viewing.seriesNextUpOrder.unwatched") },
              { value: "sequential", label: t("settings.viewing.seriesNextUpOrder.sequential") },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          controlId="settings-countdown-seconds"
          title={t("settings.viewing.countdownSeconds.title")}
          description={t("settings.viewing.countdownSeconds.description")}
        >
          <SettingsNumberField
            id="settings-countdown-seconds"
            aria-describedby="settings-countdown-seconds-help"
            label={t("settings.viewing.countdownSeconds.title")}
            disabled={draft.nextEpisode !== "ask"}
            min={3}
            max={60}
            value={draft.countdownSeconds}
            onValueChange={(value) => update("countdownSeconds", value)}
          />
        </SettingsRow>
        <SettingsRow
          controlId="settings-episode-limit"
          title={t("settings.viewing.episodeLimit.title")}
          description={t("settings.viewing.episodeLimit.description")}
        >
          <SettingsNumberField
            id="settings-episode-limit"
            aria-describedby="settings-episode-limit-help"
            label={t("settings.viewing.episodeLimit.title")}
            min={0}
            max={20}
            value={draft.episodeLimit}
            onValueChange={(value) => update("episodeLimit", value)}
          />
        </SettingsRow>
        <SettingsRow controlId="settings-resume-rewind" title={t("settings.viewing.resumeRewind.title")}>
          <SelectField
            id="settings-resume-rewind"
            label={t("settings.viewing.resumeRewind.title")}
            value={String(draft.resumeRewindSeconds)}
            onValueChange={(value) => update("resumeRewindSeconds", Number(value))}
            options={[0, 5, 10, 30].map((value) => ({
              value: String(value),
              label: t("settings.viewing.resumeRewind.seconds", { seconds: value }),
            }))}
          />
        </SettingsRow>
      </Section>
      <Section
        title={t("settings.viewing.languages.title")}
        description={t("settings.viewing.languages.description")}
      >
        <SettingsRow controlId="settings-audio-languages" title={t("settings.viewing.audioLanguages")}>
          <div className="w-80 max-w-full space-y-2">
            <Input
              id="settings-audio-languages"
              aria-label={t("settings.viewing.audioLanguages")}
              aria-invalid={Boolean(validation.audioLanguagesError)}
              aria-describedby={validation.audioLanguagesError ? "settings-audio-languages-error" : undefined}
              value={audioText ?? ""}
              onChange={(event) => setAudioText(event.target.value)}
            />
            {validation.audioLanguagesError && (
              <p id="settings-audio-languages-error" className="text-sm text-destructive" role="alert">
                {validation.audioLanguagesError}
              </p>
            )}
          </div>
        </SettingsRow>
        <SettingsRow
          controlId="settings-prefer-original-audio"
          title={t("settings.viewing.preferOriginalAudio.title")}
          description={t("settings.viewing.preferOriginalAudio.description")}
        >
          <Switch
            id="settings-prefer-original-audio"
            aria-describedby="settings-prefer-original-audio-help"
            aria-label={t("settings.viewing.preferOriginalAudio.title")}
            checked={draft.preferOriginalAudio}
            onCheckedChange={(value) => update("preferOriginalAudio", value)}
          />
        </SettingsRow>
        <SettingsRow controlId="settings-subtitle-languages" title={t("settings.viewing.subtitleLanguages")}>
          <div className="w-80 max-w-full space-y-2">
            <Input
              id="settings-subtitle-languages"
              aria-label={t("settings.viewing.subtitleLanguages")}
              aria-invalid={Boolean(validation.subtitleLanguagesError)}
              aria-describedby={validation.subtitleLanguagesError ? "settings-subtitle-languages-error" : undefined}
              value={subtitleText ?? ""}
              onChange={(event) => setSubtitleText(event.target.value)}
            />
            {validation.subtitleLanguagesError && (
              <p id="settings-subtitle-languages-error" className="text-sm text-destructive" role="alert">
                {validation.subtitleLanguagesError}
              </p>
            )}
          </div>
        </SettingsRow>
        <SettingsRow controlId="settings-subtitles" title={t("player.subtitles")}>
          <div className="w-80 max-w-full space-y-2">
            <SelectField
              id="settings-subtitles"
              label={t("player.subtitles")}
              aria-invalid={Boolean(validation.subtitleModeError)}
              aria-describedby={validation.subtitleModeError ? "settings-subtitles-error" : undefined}
              value={draft.subtitleMode}
              onValueChange={(value) => update("subtitleMode", value)}
              options={[
                { value: "server", label: t("settings.viewing.subtitleMode.server") },
                { value: "off", label: t("settings.viewing.subtitleMode.off") },
                { value: "forced", label: t("settings.viewing.subtitleMode.forced") },
                { value: "always", label: t("settings.viewing.subtitleMode.always") },
                { value: "foreignAudio", label: t("settings.viewing.subtitleMode.foreignAudio") },
              ]}
            />
            {validation.subtitleModeError && (
              <p id="settings-subtitles-error" className="text-sm text-destructive" role="alert">
                {validation.subtitleModeError}
              </p>
            )}
          </div>
        </SettingsRow>
      </Section>
      <Section title={t("settings.viewing.browsing.title")}>
        <SettingsRow controlId="settings-text-size" title={t("settings.viewing.textSize.title")}>
          <SettingsNumberField
            id="settings-text-size"
            label={t("settings.viewing.textSize.ariaLabel")}
            min={80}
            max={150}
            value={draft.textScale}
            onValueChange={(value) => update("textScale", value)}
          />
        </SettingsRow>
        <SettingsRow controlId="settings-poster-width" title={t("settings.viewing.posterWidth.title")}>
          <SelectField
            id="settings-poster-width"
            label={t("settings.viewing.posterWidth.title")}
            value={String(draft.posterSize)}
            onValueChange={(value) => update("posterSize", Number(value))}
            options={posterWidthOptions(draft.posterSize, i18n)}
          />
        </SettingsRow>
        <SettingsRow controlId="settings-startup-destination" title={t("settings.viewing.startup.title")}>
          <SelectField
            id="settings-startup-destination"
            label={t("settings.viewing.startup.title")}
            value={startupOption(draft.startupDestination)}
            onValueChange={(value) => update("startupDestination", startupDestination(value))}
            options={startupOptions(draft.startupDestination, libraries.data?.libraries ?? [], i18n)}
          />
        </SettingsRow>
        <SettingsRow
          controlId="settings-remember-library-filters"
          title={t("settings.viewing.rememberFilters.title")}
          description={t("settings.viewing.rememberFilters.description")}
        >
          <Switch
            id="settings-remember-library-filters"
            aria-describedby="settings-remember-library-filters-help"
            aria-label={t("settings.viewing.rememberFilters.title")}
            checked={draft.rememberFilters}
            onCheckedChange={(value) => update("rememberFilters", value)}
          />
        </SettingsRow>
        <SettingsRow
          controlId="settings-hide-watched-by-default"
          title={t("settings.viewing.hideWatched.title")}
          description={t("settings.viewing.hideWatched.description")}
        >
          <Switch
            id="settings-hide-watched-by-default"
            aria-describedby="settings-hide-watched-by-default-help"
            aria-label={t("settings.viewing.hideWatched.title")}
            checked={draft.hideWatched}
            onCheckedChange={(value) => update("hideWatched", value)}
          />
        </SettingsRow>
      </Section>
      <SaveBar
        saveDisabled={!validation.valid}
        dirty={dirty}
        saving={save.isPending}
        onSave={saveDraft}
        onDiscard={() => {
          setDraft(query.data)
          setAudioText(query.data?.audioLanguages.join(", "))
          setSubtitleText(query.data?.subtitleLanguages.join(", "))
        }}
        onReset={() => {
          setDraft({ ...DEFAULT_VIEWING, previewDelayMs: query.data?.previewDelayMs ?? DEFAULT_VIEWING.previewDelayMs })
          setAudioText("")
          setSubtitleText("")
        }}
      />
    </div>
  )
}
