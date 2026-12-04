import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useMemo } from "react"
import { toast } from "sonner"
import SaveBar from "@/components/SettingsSaveBar"
import { SubtitlePreview } from "@/components/SubtitlePreview"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { useSourceDraft } from "@/hooks/use-source-draft"
import type { PlayerComfort } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import { isSettingsNumberValid } from "@/lib/settings-numbers"
import { DEFAULT_VIEWING } from "@/lib/viewing"
import { same } from "./helpers"
import {
  patchScopedPlayer,
  patchScopedViewing,
  pickAudioSubtitleViewing,
  pickSubtitleComfort,
  useScopedSettingsContext,
  type AudioSubtitleViewingSlice,
  type SubtitleComfortSlice,
} from "./scoped-save"
import {
  AccountSectionContent,
  ComfortNumberRows,
  PageTitle,
  Section,
  SelectField,
  SettingsError,
  SettingsLoading,
  SettingsRow,
} from "./shared"
import { parseLanguageList, validateAudioSubtitleDraft } from "./viewing-validation"

const SUBTITLE_COMFORT_NUMBERS = [
  ["subtitleSize", "settings.player.comfort.subtitleSize", 50, 200],
  ["subtitleOutline", "settings.player.comfort.subtitleOutline", 0, 8],
  ["subtitleBackground", "settings.player.comfort.subtitleBackground", 0, 100],
  ["subtitlePosition", "settings.player.comfort.subtitlePosition", 0, 100],
] as const satisfies ReadonlyArray<readonly [keyof SubtitleComfortSlice, TranslationKey, number, number]>

function previewSubtitleComfort(
  draft: SubtitleComfortSlice,
  base: PlayerComfort,
  defaults: PlayerComfort,
): PlayerComfort {
  return {
    ...base,
    subtitleSize: isSettingsNumberValid(draft.subtitleSize, 50, 200) ? draft.subtitleSize : defaults.subtitleSize,
    subtitleOutline: isSettingsNumberValid(draft.subtitleOutline, 0, 8) ? draft.subtitleOutline : defaults.subtitleOutline,
    subtitleBackground: isSettingsNumberValid(draft.subtitleBackground, 0, 100) ? draft.subtitleBackground : defaults.subtitleBackground,
    subtitlePosition: isSettingsNumberValid(draft.subtitlePosition, 0, 100) ? draft.subtitlePosition : defaults.subtitlePosition,
  }
}

type SubmittedAudioSubtitles = {
  audioPassthrough: boolean
  subtitleComfort: SubtitleComfortSlice
  viewing: AudioSubtitleViewingSlice | undefined
  viewingBaseline: AudioSubtitleViewingSlice | undefined
  passthroughChanged: boolean
  comfortChanged: boolean
  viewingChanged: boolean
}

export default function AudioSubtitlesSettings() {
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
  } = useScopedSettingsContext(pickAudioSubtitleViewing)

  const subtitleComfortSource = useMemo(
    () => (settings ? pickSubtitleComfort(settings.client.player.comfort) : undefined),
    [settings],
  )

  const [passthroughDraft, setPassthroughDraft, , acceptPassthrough] = useSourceDraft(
    settings?.client.player.audioPassthrough,
  )
  const [comfortDraft, setComfortDraft, , acceptComfort] = useSourceDraft(subtitleComfortSource)
  const [audioText, setAudioText, , acceptAudio] = useSourceDraft(
    viewingSource?.audioLanguages.join(", "),
    account,
  )
  const [subtitleText, setSubtitleText, , acceptSubtitles] = useSourceDraft(
    viewingSource?.subtitleLanguages.join(", "),
    account,
  )

  const mutation = useMutation({
    mutationFn: async (submitted: SubmittedAudioSubtitles) => {
      if (!settings) return
      if (submitted.passthroughChanged || submitted.comfortChanged) {
        const saved = await patchScopedPlayer(cache, settings, {
          ...(submitted.passthroughChanged ? { audioPassthrough: submitted.audioPassthrough } : {}),
          ...(submitted.comfortChanged ? { comfort: submitted.subtitleComfort } : {}),
        })
        if (submitted.passthroughChanged) {
          acceptPassthrough(saved.client.player.audioPassthrough, submitted.audioPassthrough)
        }
        if (submitted.comfortChanged) {
          acceptComfort(pickSubtitleComfort(saved.client.player.comfort), submitted.subtitleComfort)
        }
      }
      if (submitted.viewingChanged && submitted.viewing) {
        const savedViewing = await patchScopedViewing(
          cache,
          account,
          t("settings.accountChanged"),
          submitted.viewing,
          submitted.viewingBaseline,
        )
        acceptViewing(pickAudioSubtitleViewing(savedViewing), submitted.viewing)
        acceptAudio(savedViewing.audioLanguages.join(", "), submitted.viewing.audioLanguages.join(", "))
        acceptSubtitles(savedViewing.subtitleLanguages.join(", "), submitted.viewing.subtitleLanguages.join(", "))
      }
    },
    onSuccess: () => toast.success(t("settings.common.saved")),
    onError: (error: Error) => toastFailure(error),
  })

  if (settingsQuery.error && !settings) {
    return (
      <SettingsError
        title={t("settings.audioSubtitles.unavailable")}
        error={settingsQuery.error}
        onRetry={() => void settingsQuery.refetch()}
      />
    )
  }
  if (!settings || passthroughDraft === undefined || !comfortDraft || !subtitleComfortSource) {
    return <SettingsLoading />
  }

  const isLibmpv = settings.client.player.playerBackend === "libmpv"
  const updateComfort = <Key extends keyof SubtitleComfortSlice>(
    key: Key,
    value: SubtitleComfortSlice[Key],
  ) => setComfortDraft({ ...comfortDraft, [key]: value })
  const updateViewing = <Key extends keyof AudioSubtitleViewingSlice>(
    key: Key,
    value: AudioSubtitleViewingSlice[Key],
  ) => {
    if (!viewingDraft) return
    setViewingDraft({ ...viewingDraft, [key]: value })
  }

  const languageValidation = signedIn && viewingDraft
    ? validateAudioSubtitleDraft(viewingDraft.subtitleMode, audioText, subtitleText, i18n)
    : { audioLanguagesError: null, subtitleLanguagesError: null, subtitleModeError: null, valid: true }
  const comfortValid = !isLibmpv ||
    SUBTITLE_COMFORT_NUMBERS.every(([key, , min, max]) => isSettingsNumberValid(comfortDraft[key], min, max))

  const passthroughDirty = passthroughDraft !== settings.client.player.audioPassthrough
  const comfortDirty = isLibmpv && !same(comfortDraft, subtitleComfortSource)
  const viewingDirty = Boolean(
    signedIn &&
    viewingSource &&
    viewingDraft &&
    (!same(viewingDraft, viewingSource) ||
      audioText !== viewingSource.audioLanguages.join(", ") ||
      subtitleText !== viewingSource.subtitleLanguages.join(", ")),
  )
  const dirty = passthroughDirty || comfortDirty || viewingDirty

  const handleSave = () => {
    if (!comfortValid || !languageValidation.valid) return
    let submittedViewing: AudioSubtitleViewingSlice | undefined
    if (signedIn && viewingDraft && viewingDirty) {
      submittedViewing = {
        ...viewingDraft,
        audioLanguages: parseLanguageList(audioText),
        subtitleLanguages: parseLanguageList(subtitleText),
      }
      setViewingDraft(submittedViewing)
      setAudioText(submittedViewing.audioLanguages.join(", "))
      setSubtitleText(submittedViewing.subtitleLanguages.join(", "))
    }
    mutation.mutate({
      audioPassthrough: passthroughDraft,
      subtitleComfort: comfortDraft,
      viewing: submittedViewing,
      viewingBaseline: signedIn ? viewingSource : undefined,
      passthroughChanged: passthroughDirty,
      comfortChanged: comfortDirty,
      viewingChanged: viewingDirty,
    })
  }

  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.audioSubtitles")} />
      <Section
        title={t("settings.audioSubtitles.audio.title")}
        description={t("settings.audioSubtitles.audio.description")}
      >
        <AccountSectionContent
          signedIn={signedIn}
          signInNote={t("settings.audioSubtitles.audio.signInNote")}
          error={viewingQuery.error}
          onRetry={() => void viewingQuery.refetch()}
          ready={Boolean(viewingDraft)}
        >
          {viewingDraft && (
            <>
              <SettingsRow
                controlId="settings-audio-languages"
                title={t("settings.viewing.audioLanguages")}
                description={t("settings.audioSubtitles.languageCodesHint")}
              >
                <div className="w-80 max-w-full space-y-2">
                  <Input
                    id="settings-audio-languages"
                    aria-label={t("settings.viewing.audioLanguages")}
                    aria-invalid={Boolean(languageValidation.audioLanguagesError)}
                    aria-describedby={languageValidation.audioLanguagesError
                      ? "settings-audio-languages-help settings-audio-languages-error"
                      : "settings-audio-languages-help"}
                    value={audioText ?? ""}
                    onChange={(event) => setAudioText(event.target.value)}
                  />
                  {languageValidation.audioLanguagesError && (
                    <p id="settings-audio-languages-error" className="text-sm text-destructive" role="alert">
                      {languageValidation.audioLanguagesError}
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
                  checked={viewingDraft.preferOriginalAudio}
                  onCheckedChange={(value) => updateViewing("preferOriginalAudio", value)}
                />
              </SettingsRow>
            </>
          )}
        </AccountSectionContent>
        <SettingsRow
          controlId="settings-audio-passthrough"
          title={t("settings.player.audioPassthrough.title")}
          description={t("settings.player.audioPassthrough.description")}
        >
          <Switch
            id="settings-audio-passthrough"
            aria-describedby="settings-audio-passthrough-help"
            aria-label={t("settings.player.audioPassthrough.title")}
            checked={passthroughDraft}
            onCheckedChange={setPassthroughDraft}
          />
        </SettingsRow>
      </Section>
      <Section
        title={t("settings.audioSubtitles.subtitles.title")}
        description={t("settings.audioSubtitles.subtitles.description")}
      >
        <AccountSectionContent
          signedIn={signedIn}
          signInNote={t("settings.audioSubtitles.subtitles.signInNote")}
          error={viewingQuery.error}
          onRetry={() => void viewingQuery.refetch()}
          ready={Boolean(viewingDraft)}
        >
          {viewingDraft && (
            <>
              <SettingsRow
                controlId="settings-subtitle-languages"
                title={t("settings.viewing.subtitleLanguages")}
                description={t("settings.audioSubtitles.languageCodesHint")}
              >
                <div className="w-80 max-w-full space-y-2">
                  <Input
                    id="settings-subtitle-languages"
                    aria-label={t("settings.viewing.subtitleLanguages")}
                    aria-invalid={Boolean(languageValidation.subtitleLanguagesError)}
                    aria-describedby={languageValidation.subtitleLanguagesError
                      ? "settings-subtitle-languages-help settings-subtitle-languages-error"
                      : "settings-subtitle-languages-help"}
                    value={subtitleText ?? ""}
                    onChange={(event) => setSubtitleText(event.target.value)}
                  />
                  {languageValidation.subtitleLanguagesError && (
                    <p id="settings-subtitle-languages-error" className="text-sm text-destructive" role="alert">
                      {languageValidation.subtitleLanguagesError}
                    </p>
                  )}
                </div>
              </SettingsRow>
              <SettingsRow controlId="settings-subtitles" title={t("player.subtitles")}>
                <div className="w-80 max-w-full space-y-2">
                  <SelectField
                    id="settings-subtitles"
                    label={t("player.subtitles")}
                    aria-invalid={Boolean(languageValidation.subtitleModeError)}
                    aria-describedby={languageValidation.subtitleModeError ? "settings-subtitles-error" : undefined}
                    value={viewingDraft.subtitleMode}
                    onValueChange={(value) => updateViewing("subtitleMode", value)}
                    options={[
                      { value: "server", label: t("settings.viewing.subtitleMode.server") },
                      { value: "off", label: t("settings.viewing.subtitleMode.off") },
                      { value: "forced", label: t("settings.viewing.subtitleMode.forced") },
                      { value: "always", label: t("settings.viewing.subtitleMode.always") },
                      { value: "foreignAudio", label: t("settings.viewing.subtitleMode.foreignAudio") },
                    ]}
                  />
                  {languageValidation.subtitleModeError && (
                    <p id="settings-subtitles-error" className="text-sm text-destructive" role="alert">
                      {languageValidation.subtitleModeError}
                    </p>
                  )}
                </div>
              </SettingsRow>
            </>
          )}
        </AccountSectionContent>
      </Section>
      {isLibmpv && (
        <Section
          title={t("settings.audioSubtitles.appearance.title")}
          description={t("settings.player.comfort.description")}
        >
          <SubtitlePreview
            comfort={previewSubtitleComfort(
              comfortDraft,
              settings.client.player.comfort,
              settings.defaults.client.player.comfort,
            )}
          />
          <ComfortNumberRows
            fields={SUBTITLE_COMFORT_NUMBERS}
            values={comfortDraft}
            onChange={updateComfort}
          />
        </Section>
      )}
      <SaveBar
        saveDisabled={!comfortValid || !languageValidation.valid}
        dirty={dirty}
        saving={mutation.isPending}
        onSave={handleSave}
        onDiscard={() => {
          setPassthroughDraft(settings.client.player.audioPassthrough)
          setComfortDraft(subtitleComfortSource)
          if (viewingSource) {
            setViewingDraft(viewingSource)
            setAudioText(viewingSource.audioLanguages.join(", "))
            setSubtitleText(viewingSource.subtitleLanguages.join(", "))
          }
        }}
        onReset={() => {
          setPassthroughDraft(settings.defaults.client.player.audioPassthrough)
          setComfortDraft(pickSubtitleComfort(settings.defaults.client.player.comfort))
          if (signedIn && viewingSource) {
            setViewingDraft(pickAudioSubtitleViewing(DEFAULT_VIEWING))
            setAudioText("")
            setSubtitleText("")
          }
        }}
      />
    </div>
  )
}
