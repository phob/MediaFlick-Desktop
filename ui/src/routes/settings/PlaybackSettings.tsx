import { useMutation, useQueryClient } from "@tanstack/react-query"
import SaveBar from "@/components/SettingsSaveBar"
import { useSourceDraft } from "@/hooks/use-source-draft"
import { api, qualityLabel, STREAMING_QUALITIES, type ClientSettings } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import { useSettings } from "@/lib/settings-queries"
import { same, saveSettings } from "./helpers"
import { PageTitle, Section, SelectField, SettingsError, SettingsLoading, SettingsRow } from "./shared"

type PlaybackDraft = ClientSettings["client"]["playback"]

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

export default function PlaybackSettings() {
  const i18n = useI18n()
  const { t } = i18n
  const cache = useQueryClient()
  const settingsQuery = useSettings()
  const { data: settings } = settingsQuery
  const [draft, setDraft, , acceptSaved] = useSourceDraft(settings?.client.playback)
  const mutation = useMutation({
    mutationFn: (value: PlaybackDraft) => api.settingsPatch.playback(value),
    onSuccess: (saved, submitted) => {
      acceptSaved(saved.client.playback, submitted)
      saveSettings(cache, saved, t("settings.common.saved"))
    },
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
  if (!settings || !draft) return <SettingsLoading />
  const update = <Key extends keyof PlaybackDraft>(key: Key, value: PlaybackDraft[Key]) =>
    setDraft({ ...draft, [key]: value })
  const skipOptions = SKIP_CHOICES.map(({ value, labelKey }) => ({ value, label: t(labelKey) }))
  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.playback")} />
      <Section
        title={t("settings.playback.streamingQuality.title")}
        description={t("settings.playback.streamingQuality.description")}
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
            value={draft.streamingQuality}
            onValueChange={(value) => update("streamingQuality", value)}
            options={STREAMING_QUALITIES.map(({ id, label }) => ({
              value: id,
              label: qualityLabel(id, i18n) ?? label,
            }))}
          />
        </SettingsRow>
      </Section>
      <Section title={t("settings.playback.segments.title")} description={t("settings.playback.segments.description")}>
        {SEGMENTS.map((segment) => (
          <SettingsRow key={segment.key} controlId={segment.id} title={t(segment.titleKey)} description={t(segment.descriptionKey)}>
            <SelectField
              id={segment.id}
              aria-describedby={`${segment.id}-help`}
              label={t(segment.labelKey)}
              value={draft[segment.key]}
              onValueChange={(value) => update(segment.key, value)}
              options={skipOptions}
            />
          </SettingsRow>
        ))}
      </Section>
      <SaveBar
        dirty={!same(draft, settings.client.playback)}
        saving={mutation.isPending}
        onSave={() => mutation.mutate(draft)}
        onDiscard={() => setDraft(settings.client.playback)}
        onReset={() => setDraft(settings.defaults.client.playback)}
      />
    </div>
  )
}
