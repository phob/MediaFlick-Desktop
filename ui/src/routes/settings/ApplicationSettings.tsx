import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Trash2 } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import SaveBar from "@/components/SettingsSaveBar"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { useSourceDraft } from "@/hooks/use-source-draft"
import { api, type ClientSettings } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { SUPPORTED_LOCALES, useI18n } from "@/lib/i18n"
import { useStatus } from "@/lib/session-queries"
import { useSettings } from "@/lib/settings-queries"
import { queryKeys, removeAccountQueryData } from "@/lib/query-client"
import { same, saveSettings } from "./helpers"
import {
  PageTitle,
  RecoveryNotice,
  Section,
  SelectField,
  SettingsError,
  SettingsLoading,
  SettingsRow,
} from "./shared"

type ApplicationDraft = ClientSettings["client"]["application"]

const DELETE_CONFIRMATION = "DELETE"
const SYSTEM_LANGUAGE = "__system__"

export default function ApplicationSettings() {
  const { t } = useI18n()
  const cache = useQueryClient()
  const settingsQuery = useSettings()
  const { data: settings } = settingsQuery
  const { data: status } = useStatus()
  const [draft, setDraft, , acceptSaved] = useSourceDraft(settings?.client.application)
  const [deleteConfirmation, setDeleteConfirmation] = useState("")
  const mutation = useMutation({
    mutationFn: (value: ApplicationDraft) => api.settingsPatch.application(value),
    onSuccess: (saved, submitted) => {
      acceptSaved(saved.client.application, submitted)
      saveSettings(cache, saved, t("settings.common.saved"))
    },
    onError: (error: Error) => toastFailure(error),
  })
  const deleteAccount = useMutation({
    mutationFn: api.collections.deleteLocalAccount,
    onSuccess: (anonymousStatus) => {
      cache.setQueryData(queryKeys.status, anonymousStatus)
      removeAccountQueryData(cache)
      void cache.resetQueries({ queryKey: queryKeys.settings })
      toast.success(t("settings.application.deleteAccount.deletedToast"))
    },
    onError: (error: Error) => {
      void cache.invalidateQueries({ queryKey: queryKeys.status })
      toastFailure(error)
    },
  })
  if (settingsQuery.error && !settings) {
    return (
      <SettingsError
        title={t("settings.application.unavailable")}
        error={settingsQuery.error}
        onRetry={() => void settingsQuery.refetch()}
      />
    )
  }
  if (!settings || !draft) return <SettingsLoading />
  const update = <Key extends keyof ApplicationDraft>(key: Key, value: ApplicationDraft[Key]) =>
    setDraft({ ...draft, [key]: value })
  const dirty = !same(draft, settings.client.application)
  const saving = mutation.isPending
  const userName = status?.userName ?? t("settings.application.deleteAccount.thisAccount")
  const serverUrl = status?.serverUrl ?? t("settings.application.deleteAccount.thisServer")
  const localDataScope = t("settings.application.deleteAccount.scope")
  const canDelete = deleteConfirmation === DELETE_CONFIRMATION && !deleteAccount.isPending
  const languageOptions = [
    { value: SYSTEM_LANGUAGE, label: t("settings.application.language.systemDefault") },
    ...SUPPORTED_LOCALES.map((entry) => ({ value: entry.code, label: entry.nativeName })),
  ]
  const deleteExtra = saving
    ? t("settings.application.deleteAccount.dialogSavingNote")
    : dirty
      ? t("settings.application.deleteAccount.dialogDirtyNote")
      : ""
  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.application")} />
      {(settings.recoveries?.length ?? 0) > 0 && (
        <Section
          title={t("settings.application.recovered.title")}
          description={t("settings.application.recovered.description")}
        >
          {settings.recoveries?.map((recovery) => (
            <RecoveryNotice key={recovery.area}>
              {recovery.restoredBackup
                ? t("settings.application.recovered.restored", { area: recovery.area })
                : t("settings.application.recovered.defaults", { area: recovery.area })}
            </RecoveryNotice>
          ))}
        </Section>
      )}
      <Section
        title={t("settings.application.window.title")}
        description={t("settings.application.window.description")}
      >
        <SettingsRow
          controlId="settings-when-the-window-closes"
          title={t("settings.application.closeBehavior.title")}
          description={t("settings.application.closeBehavior.description")}
        >
          <SelectField
            id="settings-when-the-window-closes"
            aria-describedby="settings-when-the-window-closes-help"
            label={t("settings.application.closeBehavior.label")}
            value={draft.closeBehavior}
            onValueChange={(closeBehavior) => update("closeBehavior", closeBehavior)}
            options={[
              { value: "exit_app", label: t("settings.application.closeBehavior.exit") },
              { value: "minimize_window", label: t("settings.application.closeBehavior.minimize") },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          controlId="settings-show-scrollbars"
          title={t("settings.application.scrollbars.title")}
          description={t("settings.application.scrollbars.description")}
        >
          <Switch
            id="settings-show-scrollbars"
            aria-describedby="settings-show-scrollbars-help"
            aria-label={t("settings.application.scrollbars.title")}
            checked={draft.showScrollbars}
            onCheckedChange={(showScrollbars) => update("showScrollbars", showScrollbars)}
          />
        </SettingsRow>
      </Section>
      <Section
        title={t("settings.application.language.title")}
        description={t("settings.application.language.description")}
      >
        <SettingsRow
          controlId="settings-language"
          title={t("settings.application.language.rowTitle")}
          description={t("settings.application.language.rowDescription")}
        >
          <SelectField
            id="settings-language"
            aria-describedby="settings-language-help"
            label={t("settings.application.language.rowTitle")}
            value={draft.language ?? SYSTEM_LANGUAGE}
            onValueChange={(value) => update("language", value === SYSTEM_LANGUAGE ? null : value)}
            options={languageOptions}
          />
        </SettingsRow>
      </Section>
      <Section
        title={t("settings.application.diagnostics.title")}
        description={t("settings.application.diagnostics.description")}
      >
        <SettingsRow
          controlId="settings-log-level"
          title={t("settings.application.logLevel.title")}
          description={t("settings.application.logLevel.description")}
        >
          <SelectField
            id="settings-log-level"
            aria-describedby="settings-log-level-help"
            label={t("settings.application.logLevel.title")}
            value={draft.logLevel}
            onValueChange={(logLevel) => update("logLevel", logLevel)}
            options={[
              { value: "trace", label: t("settings.application.logLevel.trace") },
              { value: "debug", label: t("settings.application.logLevel.debug") },
              { value: "info", label: t("settings.application.logLevel.info") },
              { value: "warn", label: t("settings.application.logLevel.warn") },
              { value: "error", label: t("settings.application.logLevel.error") },
            ]}
          />
        </SettingsRow>
      </Section>
      {status?.authenticated && (
        <Section
          title={t("settings.application.deleteAccount.sectionTitle")}
          description={t("settings.application.deleteAccount.sectionDescription", { user: userName, server: serverUrl })}
        >
          <SettingsRow title={t("settings.application.deleteAccount.button")} description={localDataScope}>
            <div className="flex w-full max-w-md flex-col gap-2">
              <Input
                value={deleteConfirmation}
                onChange={(event) => setDeleteConfirmation(event.target.value)}
                placeholder={t("settings.application.deleteAccount.confirmPlaceholder", { token: DELETE_CONFIRMATION })}
                aria-label={t("settings.application.deleteAccount.confirmAria", { token: DELETE_CONFIRMATION })}
              />
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="destructive" disabled={!canDelete}>
                    <Trash2 />
                    {deleteAccount.isPending
                      ? t("settings.application.deleteAccount.deleting")
                      : t("settings.application.deleteAccount.button")}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t("settings.application.deleteAccount.dialogTitle")}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t("settings.application.deleteAccount.dialogBody", {
                        user: userName,
                        server: serverUrl,
                        scope: localDataScope,
                        extra: deleteExtra,
                      })}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>
                      {dirty || saving ? t("settings.application.deleteAccount.keepEditing") : t("common.cancel")}
                    </AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      disabled={!canDelete || saving}
                      onClick={() => {
                        if (dirty) setDraft(settings.client.application)
                        deleteAccount.mutate()
                      }}
                    >
                      {dirty
                        ? t("settings.application.deleteAccount.discardAndDelete")
                        : t("settings.application.deleteAccount.button")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          </SettingsRow>
        </Section>
      )}
      <SaveBar
        dirty={dirty}
        saving={saving}
        onSave={() => mutation.mutate(draft)}
        onDiscard={() => setDraft(settings.client.application)}
        onReset={() => setDraft(settings.defaults.client.application)}
        restartMessage={(settings.restartRequired.logLevel || draft.logLevel !== settings.client.application.logLevel)
          ? t("settings.application.logLevel.restartMessage")
          : undefined}
      />
    </div>
  )
}
