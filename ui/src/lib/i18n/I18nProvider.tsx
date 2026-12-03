import { useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertTriangle, Languages, RefreshCw } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { api, type LocaleOverride } from "@/lib/api"
import { queryKeys } from "@/lib/query-client"
import { useSettings } from "@/lib/settings-queries"
import { I18nContext, type I18nContextValue } from "./context"
import { resolveLocale } from "./locales"
import { createTranslator, validateOverrideEntries, type OverrideValidation, type Translator } from "./translate"

function validationSignature(override: LocaleOverride | null, validation: OverrideValidation): string {
  if (!override?.active) return ""
  return JSON.stringify({
    source: override.sourceLabel,
    error: override.parseError,
    malformed: validation.malformed,
    mismatches: validation.mismatches.map((item) => item.key),
  })
}

function reportOverrideStatus(
  override: LocaleOverride,
  validation: OverrideValidation,
  translator: Translator,
  manual: boolean,
) {
  if (override.parseError) {
    toast.warning(translator.t("i18n.preview.parseErrorTitle"), {
      description: override.parseError,
    })
    return
  }
  const issueKeys = [...new Set([...validation.malformed, ...validation.mismatches.map((item) => item.key)])]
  if (issueKeys.length > 0) {
    toast.warning(translator.t("i18n.preview.placeholderWarningTitle"), {
      description: translator.tPlural("i18n.preview.placeholderWarningDetail", issueKeys.length, {
        first: issueKeys[0],
      }),
    })
    return
  }
  if (manual) {
    toast.success(
      translator.t("i18n.preview.reloaded", {
        source: override.sourceLabel ?? translator.t("i18n.preview.label"),
      }),
    )
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const settings = useSettings()
  const overrideQuery = useQuery({
    queryKey: queryKeys.i18nOverride,
    queryFn: api.i18n.override,
    staleTime: Infinity,
    retry: false,
  })
  const [reloading, setReloading] = useState(false)
  const lastReportedSignature = useRef("")

  const activeOverride = overrideQuery.data?.active ? overrideQuery.data : null
  const savedLanguage = settings.data?.client.application.language ?? null
  const locale = resolveLocale({
    overrideActive: Boolean(activeOverride && !activeOverride.parseError),
    overrideLocale: activeOverride?.locale,
    savedLanguage,
  })

  const validation = useMemo(
    () => (activeOverride && !activeOverride.parseError ? validateOverrideEntries(activeOverride.entries) : { malformed: [], mismatches: [] }),
    [activeOverride],
  )

  const translator = useMemo(
    () => createTranslator(locale, activeOverride && !activeOverride.parseError ? activeOverride.entries : null),
    [activeOverride, locale],
  )

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  useEffect(() => {
    if (!activeOverride) {
      lastReportedSignature.current = ""
      return
    }
    const signature = validationSignature(activeOverride, validation)
    if (signature === lastReportedSignature.current) return
    lastReportedSignature.current = signature
    if (activeOverride.parseError || validation.malformed.length > 0 || validation.mismatches.length > 0) {
      reportOverrideStatus(activeOverride, validation, translator, false)
    }
  }, [activeOverride, translator, validation])

  const reloadOverride = useCallback(async () => {
    setReloading(true)
    try {
      const next = await queryClient.fetchQuery({
        queryKey: queryKeys.i18nOverride,
        queryFn: api.i18n.override,
        staleTime: 0,
      })
      if (!next.active) return
      const nextLocale = resolveLocale({
        overrideActive: !next.parseError,
        overrideLocale: next.locale,
        savedLanguage,
      })
      const nextValidation = next.parseError ? { malformed: [], mismatches: [] } : validateOverrideEntries(next.entries)
      const nextTranslator = createTranslator(nextLocale, next.parseError ? null : next.entries)
      lastReportedSignature.current = validationSignature(next, nextValidation)
      reportOverrideStatus(next, nextValidation, nextTranslator, true)
    } catch (error) {
      const description = error instanceof Error ? error.message : String(error)
      toast.warning(translator.t("i18n.preview.parseErrorTitle"), { description })
    } finally {
      setReloading(false)
    }
  }, [queryClient, savedLanguage, translator])

  useEffect(() => {
    if (!activeOverride) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return
      if (event.code !== "KeyR" && event.key.toLowerCase() !== "r") return
      event.preventDefault()
      void reloadOverride()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [activeOverride, reloadOverride])

  const value = useMemo<I18nContextValue>(
    () => ({
      locale: translator.locale,
      t: translator.t,
      tPlural: translator.tPlural,
      overrideActive: Boolean(activeOverride),
      overrideSource: activeOverride?.sourceLabel ?? null,
      overrideError: activeOverride?.parseError ?? null,
      reloadingOverride: reloading,
      reloadOverride,
    }),
    [activeOverride, reloadOverride, reloading, translator],
  )

  const hasIssues = Boolean(
    activeOverride?.parseError || validation.malformed.length > 0 || validation.mismatches.length > 0,
  )

  return (
    <I18nContext.Provider value={value}>
      {children}
      {activeOverride && (
        <div
          role="region"
          aria-label={translator.t("i18n.preview.regionLabel")}
          data-locale-preview-active="true"
          className="fixed top-3 right-3 z-50 flex items-center gap-2 rounded-full border border-edge bg-card/90 px-3 py-1 text-xs text-foreground shadow-lg backdrop-blur-md"
        >
          {hasIssues ? (
            <AlertTriangle className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
          ) : (
            <Languages className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          )}
          <span className="max-w-44 truncate font-medium">
            {activeOverride.sourceLabel ?? translator.t("i18n.preview.label")}
          </span>
          <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[0.65rem] text-muted-foreground">
            {locale}
          </span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={reloading}
            aria-label={translator.t("i18n.preview.reloadAria")}
            onClick={() => void reloadOverride()}
          >
            <RefreshCw className={reloading ? "size-3 animate-spin" : "size-3"} aria-hidden="true" />
            {translator.t("i18n.preview.reload")}
          </Button>
        </div>
      )}
    </I18nContext.Provider>
  )
}
