import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import SaveBar from "@/components/SettingsSaveBar"
import SettingsNumberField from "@/components/SettingsNumberField"
import { Switch } from "@/components/ui/switch"
import { useSourceDraft } from "@/hooks/use-source-draft"
import { api, qualityLabel, STREAMING_QUALITIES, type ClientSettings } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import { invalidateEpisodeOrderSurfaces, queryKeys } from "@/lib/query-client"
import { DEFAULT_VIEWING } from "@/lib/viewing"
import { same } from "./helpers"
import {
  patchScopedPlayer,
  patchScopedViewing,
  pickPlaybackViewing,
  useScopedSettingsContext,
  type PlaybackViewingSlice,
} from "./scoped-save"
import {
  AccountSectionContent,
  PageTitle,
  Section,
  SelectField,
  SettingsError,
  SettingsLoading,
  SettingsRow,
} from "./shared"
import { validatePlaybackViewingDraft } from "./viewing-validation"

type PlaybackDraft = ClientSettings["client"]["playback"]
type FullscreenDraft = ClientSettings["client"]["player"]["defaultFullscreen"]

const SKIP_CHOICES = [
  { value: "hidden", labelKey: "settings.playback.skipChoice.hidden" },
  { value: "disabled", labelKey: "settings.playback.skipChoice.disabled" },
  { value: "prompt", labelKey: "settings.playback.skipChoice.prompt" },
  { value: "always", labelKey: "settings.playback.skipChoice.always" },
] as const satisfies ReadonlyArray<{ value: PlaybackDraft["skipIntro"]; labelKey: TranslationKey }>

const SEGMENTS = [
  {
    key: "skipIntro",
    id: "settings-introductions",
    titleKey: "settings.playback.segments.intro.title",
    labelKey: "settings.playback.segments.intro.label",
    descriptionKey: "settings.playback.segments.intro.description",
  },
  {
    key: "skipCredits",
    id: "settings-credits",
    titleKey: "settings.playback.segments.credits.title",
    labelKey: "settings.playback.segments.credits.label",
    descriptionKey: "settings.playback.segments.credits.description",
  },
  {
    key: "skipRecap",
    id: "settings-recaps",
    titleKey: "settings.playback.segments.recaps.title",
    labelKey: "settings.playback.segments.recaps.label",
    descriptionKey: "settings.playback.segments.recaps.description",
  },
  {
    key: "skipCommercial",
    id: "settings-commercials",
    titleKey: "settings.playback.segments.commercials.title",
    labelKey: "settings.playback.segments.commercials.label",
    descriptionKey: "settings.playback.segments.commercials.description",
  },
] as const satisfies ReadonlyArray<{
  key: "skipIntro" | "skipCredits" | "skipRecap" | "skipCommercial"
  id: string
  titleKey: TranslationKey
  labelKey: TranslationKey
  descriptionKey: TranslationKey
}>

type SubmittedPlayback = {
  playback: PlaybackDraft
  defaultFullscreen: FullscreenDraft
  viewing: PlaybackViewingSlice | undefined
  viewingBaseline: PlaybackViewingSlice | undefined
  playbackChanged: boolean
  fullscreenChanged: boolean
  viewingChanged: boolean
  episodeOrderChanged: boolean
}

export default function PlaybackSettings() {
  const i18n = useI18n()
  const { t } = i18n
  const cache = useQueryClient()
  const {
    signedIn,
    account,
    settingsQuery,
    settings,
    viewingQuery,
    viewingSource,
    viewingDraft,
    setViewingDraft,
    acceptViewing,
  } = useScopedSettingsContext(pickPlaybackViewing)
  const [playbackDraft, setPlaybackDraft, , acceptPlayback] = useSourceDraft(settings?.client.playback)
  const [fullscreenDraft, setFullscreenDraft, , acceptFullscreen] = useSourceDraft(
    settings?.client.player.defaultFullscreen,
  )

  const mutation = useMutation({
    mutationFn: async (submitted: SubmittedPlayback) => {
      if (!settings) return
      let currentSettings = settings
      if (submitted.playbackChanged) {
        currentSettings = await api.settingsPatch.playback(submitted.playback)
        cache.setQueryData(queryKeys.settings, currentSettings)
        acceptPlayback(currentSettings.client.playback, submitted.playback)
      }
      if (submitted.fullscreenChanged) {
        currentSettings = await patchScopedPlayer(cache, currentSettings, {
          defaultFullscreen: submitted.defaultFullscreen,
        })
        acceptFullscreen(currentSettings.client.player.defaultFullscreen, submitted.defaultFullscreen)
      }
      if (submitted.viewingChanged && submitted.viewing) {
        const savedViewing = await patchScopedViewing(
          cache,
          account,
          t("settings.accountChanged"),
          submitted.viewing,
          submitted.viewingBaseline,
        )
        if (submitted.episodeOrderChanged) invalidateEpisodeOrderSurfaces(cache)
        acceptViewing(pickPlaybackViewing(savedViewing), submitted.viewing)
      }
    },
    onSuccess: () => toast.success(t("settings.common.saved")),
    onError: (error: Error) => toastFailure(error),
  })

  if (settingsQuery.error && !settings) {
    return (
      <SettingsError
        title={t("settings.playback.unavailable")}
        error={settingsQuery.error}
        onRetry={() => void settingsQuery.refetch()}
      />
    )
  }
  if (!settings || !playbackDraft || !fullscreenDraft) return <SettingsLoading />

  const updatePlayback = <Key extends keyof PlaybackDraft>(key: Key, value: PlaybackDraft[Key]) =>
    setPlaybackDraft({ ...playbackDraft, [key]: value })
  const updateViewing = <Key extends keyof PlaybackViewingSlice>(
    key: Key,
    value: PlaybackViewingSlice[Key],
  ) => {
    if (!viewingDraft) return
    setViewingDraft({ ...viewingDraft, [key]: value })
  }

  const playbackDirty = !same(playbackDraft, settings.client.playback)
  const fullscreenDirty = fullscreenDraft !== settings.client.player.defaultFullscreen
  const viewingDirty = Boolean(signedIn && viewingSource && viewingDraft && !same(viewingDraft, viewingSource))
  const dirty = playbackDirty || fullscreenDirty || viewingDirty
  const viewingValid = !signedIn || !viewingDraft || validatePlaybackViewingDraft(viewingDraft)
  const skipOptions = SKIP_CHOICES.map(({ value, labelKey }) => ({ value, label: t(labelKey) }))

  const handleSave = () => {
    if (!viewingValid) return
    const episodeOrderChanged = Boolean(
      viewingSource &&
      viewingDraft &&
      (viewingDraft.playbackEpisodeOrder !== viewingSource.playbackEpisodeOrder ||
        viewingDraft.seriesNextUpOrder !== viewingSource.seriesNextUpOrder),
    )
    mutation.mutate({
      playback: playbackDraft,
      defaultFullscreen: fullscreenDraft,
      viewing: signedIn ? viewingDraft : undefined,
      viewingBaseline: signedIn ? viewingSource : undefined,
      playbackChanged: playbackDirty,
      fullscreenChanged: fullscreenDirty,
      viewingChanged: viewingDirty,
      episodeOrderChanged,
    })
  }

  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.playback")} />
      <Section
        title={t("settings.playback.qualityVideo.title")}
        description={t("settings.playback.qualityVideo.description")}
      >
        <SettingsRow
          controlId="settings-default-quality"
          title={t("settings.playback.defaultQuality.title")}
          description={t("settings.playback.defaultQuality.description")}
        >
          <SelectField
            id="settings-default-quality"
            aria-describedby="settings-default-quality-help"
            label={t("settings.playback.defaultQuality.ariaLabel")}
            value={playbackDraft.streamingQuality}
            onValueChange={(value) => updatePlayback("streamingQuality", value)}
            options={STREAMING_QUALITIES.map(({ id, label }) => ({
              value: id,
              label: qualityLabel(id, i18n) ?? label,
            }))}
          />
        </SettingsRow>
        <SettingsRow
          controlId="settings-start-fullscreen"
          title={t("settings.player.fullscreen.title")}
          description={t("settings.player.fullscreen.description")}
        >
          <SelectField
            id="settings-start-fullscreen"
            aria-describedby="settings-start-fullscreen-help"
            label={t("settings.player.fullscreen.label")}
            value={fullscreenDraft}
            onValueChange={setFullscreenDraft}
            options={[
              { value: "fullscreen", label: t("settings.player.fullscreen.fullscreen") },
              { value: "windowed", label: t("settings.player.fullscreen.windowed") },
            ]}
          />
        </SettingsRow>
        {signedIn && viewingDraft && (
          <SettingsRow controlId="settings-resume-rewind" title={t("settings.viewing.resumeRewind.title")}>
            <SelectField
              id="settings-resume-rewind"
              label={t("settings.viewing.resumeRewind.title")}
              value={String(viewingDraft.resumeRewindSeconds)}
              onValueChange={(value) => updateViewing("resumeRewindSeconds", Number(value))}
              options={[0, 5, 10, 30].map((value) => ({
                value: String(value),
                label: t("settings.viewing.resumeRewind.seconds", { seconds: value }),
              }))}
            />
          </SettingsRow>
        )}
      </Section>
      <Section
        title={t("settings.playback.episodes.title")}
        description={t("settings.playback.episodes.description")}
      >
        <AccountSectionContent
          signedIn={signedIn}
          signInNote={t("settings.playback.episodes.signInNote")}
          error={viewingQuery.error}
          onRetry={() => void viewingQuery.refetch()}
          ready={Boolean(viewingDraft)}
        >
          {viewingDraft && (
            <>
              <SettingsRow controlId="settings-next-episode" title={t("settings.viewing.nextEpisode.title")}>
                <SelectField
                  id="settings-next-episode"
                  label={t("settings.viewing.nextEpisode.title")}
                  value={viewingDraft.nextEpisode}
                  onValueChange={(value) => updateViewing("nextEpisode", value)}
                  options={[
                    { value: "off", label: t("settings.viewing.nextEpisode.off") },
                    { value: "ask", label: t("settings.viewing.nextEpisode.ask") },
                    { value: "auto", label: t("settings.viewing.nextEpisode.auto") },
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
                  disabled={viewingDraft.nextEpisode !== "ask"}
                  min={3}
                  max={60}
                  value={viewingDraft.countdownSeconds}
                  onValueChange={(value) => updateViewing("countdownSeconds", value)}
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
                  value={viewingDraft.episodeLimit}
                  onValueChange={(value) => updateViewing("episodeLimit", value)}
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
                  value={viewingDraft.playbackEpisodeOrder}
                  onValueChange={(value) => updateViewing("playbackEpisodeOrder", value)}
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
                  value={viewingDraft.seriesNextUpOrder}
                  onValueChange={(value) => updateViewing("seriesNextUpOrder", value)}
                  options={[
                    { value: "unwatched", label: t("settings.viewing.seriesNextUpOrder.unwatched") },
                    { value: "sequential", label: t("settings.viewing.seriesNextUpOrder.sequential") },
                  ]}
                />
              </SettingsRow>
              <SettingsRow
                controlId="settings-spoiler-protection"
                title={t("settings.viewing.spoilerProtection.title")}
                description={t("settings.viewing.spoilerProtection.description")}
              >
                <Switch
                  id="settings-spoiler-protection"
                  aria-describedby="settings-spoiler-protection-help"
                  aria-label={t("settings.viewing.spoilerProtection.title")}
                  checked={viewingDraft.spoilerProtection}
                  onCheckedChange={(value) => updateViewing("spoilerProtection", value)}
                />
              </SettingsRow>
            </>
          )}
        </AccountSectionContent>
      </Section>
      <Section title={t("settings.playback.segments.title")} description={t("settings.playback.segments.description")}>
        {SEGMENTS.map((segment) => (
          <SettingsRow key={segment.key} controlId={segment.id} title={t(segment.titleKey)} description={t(segment.descriptionKey)}>
            <SelectField
              id={segment.id}
              aria-describedby={`${segment.id}-help`}
              label={t(segment.labelKey)}
              value={playbackDraft[segment.key]}
              onValueChange={(value) => updatePlayback(segment.key, value)}
              options={skipOptions}
            />
          </SettingsRow>
        ))}
      </Section>
      <SaveBar
        saveDisabled={!viewingValid}
        dirty={dirty}
        saving={mutation.isPending}
        onSave={handleSave}
        onDiscard={() => {
          setPlaybackDraft(settings.client.playback)
          setFullscreenDraft(settings.client.player.defaultFullscreen)
          if (viewingSource) setViewingDraft(viewingSource)
        }}
        onReset={() => {
          setPlaybackDraft(settings.defaults.client.playback)
          setFullscreenDraft(settings.defaults.client.player.defaultFullscreen)
          if (signedIn && viewingSource) setViewingDraft(pickPlaybackViewing(DEFAULT_VIEWING))
        }}
      />
    </div>
  )
}
