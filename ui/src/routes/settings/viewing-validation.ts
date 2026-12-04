import type { ViewingSettings } from "../../lib/api/types/settings.ts"
import { defaultTranslator, type Translator } from "../../lib/i18n/translate.ts"
import { isSettingsNumberValid } from "../../lib/settings-numbers.ts"

const LANGUAGE_CODE_PATTERN = /^[a-z-]{2,12}$/
const RESUME_REWIND_VALUES = new Set([0, 5, 10, 30])

export const LANGUAGE_LIST_ERROR = defaultTranslator.t("settings.viewing.validation.languageList")
export const CONDITIONAL_SUBTITLES_ERROR = defaultTranslator.t("settings.viewing.validation.conditionalSubtitles")

export type ViewingValidation = {
  audioLanguagesError: string | null
  subtitleLanguagesError: string | null
  subtitleModeError: string | null
  numbersValid: boolean
  valid: boolean
}

export function parseLanguageList(text: string | undefined): string[] {
  return (text ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
}

export function validateLanguageList(
  languages: readonly string[],
  i18n: Translator = defaultTranslator,
): string | null {
  if (languages.length > 8 || languages.some((language) => !LANGUAGE_CODE_PATTERN.test(language))) {
    return i18n.t("settings.viewing.validation.languageList")
  }
  return null
}

export type AudioSubtitleValidation = {
  audioLanguagesError: string | null
  subtitleLanguagesError: string | null
  subtitleModeError: string | null
  valid: boolean
}

export function validateAudioSubtitleDraft(
  subtitleMode: ViewingSettings["subtitleMode"],
  audioText: string | undefined,
  subtitleText: string | undefined,
  i18n: Translator = defaultTranslator,
): AudioSubtitleValidation {
  const audioLanguages = parseLanguageList(audioText)
  const subtitleLanguages = parseLanguageList(subtitleText)
  const audioLanguagesError = validateLanguageList(audioLanguages, i18n)
  const subtitleLanguagesError = validateLanguageList(subtitleLanguages, i18n)
  const subtitleModeError = subtitleMode === "foreignAudio" && audioLanguages.length === 0
    ? i18n.t("settings.viewing.validation.conditionalSubtitles")
    : null
  return {
    audioLanguagesError,
    subtitleLanguagesError,
    subtitleModeError,
    valid: !audioLanguagesError && !subtitleLanguagesError && !subtitleModeError,
  }
}

export function validatePlaybackViewingDraft(
  draft: Pick<ViewingSettings, "countdownSeconds" | "episodeLimit" | "resumeRewindSeconds">,
): boolean {
  return isSettingsNumberValid(draft.countdownSeconds, 3, 60)
    && isSettingsNumberValid(draft.episodeLimit, 0, 20)
    && RESUME_REWIND_VALUES.has(draft.resumeRewindSeconds)
}

export function validateAppearanceViewingDraft(
  draft: Pick<ViewingSettings, "textScale" | "posterSize" | "previewDelayMs">,
): boolean {
  return isSettingsNumberValid(draft.textScale, 80, 150)
    && isSettingsNumberValid(draft.posterSize, 120, 240)
    && isSettingsNumberValid(draft.previewDelayMs, 200, 2000)
}

export function validateViewingDraft(
  draft: ViewingSettings,
  audioText: string | undefined,
  subtitleText: string | undefined,
  i18n: Translator = defaultTranslator,
): ViewingValidation {
  const languages = validateAudioSubtitleDraft(draft.subtitleMode, audioText, subtitleText, i18n)
  const numbersValid = validatePlaybackViewingDraft(draft) && validateAppearanceViewingDraft(draft)

  return {
    audioLanguagesError: languages.audioLanguagesError,
    subtitleLanguagesError: languages.subtitleLanguagesError,
    subtitleModeError: languages.subtitleModeError,
    numbersValid,
    valid: numbersValid && languages.valid,
  }
}
