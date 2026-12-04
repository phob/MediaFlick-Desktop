import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Trash2 } from "lucide-react"
import { useMemo, useState } from "react"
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
import { api, type Library, type StartupDestination } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { SUPPORTED_LOCALES, useI18n, type Translator } from "@/lib/i18n"
import { useLibraries } from "@/lib/library-queries"
import { queryKeys, removeAccountQueryData } from "@/lib/query-client"
import { DEFAULT_VIEWING } from "@/lib/viewing"
import { same } from "./helpers"
import {
  patchScopedApplication,
  patchScopedViewing,
  pickGeneralApplication,
  pickGeneralViewing,
  useScopedSettingsContext,
  type GeneralApplicationSlice,
  type GeneralViewingSlice,
} from "./scoped-save"
import {
  AccountSectionContent,
  PageTitle,
  RecoveryNotice,
  Section,
  SelectField,
  SettingsError,
  SettingsLoading,
  SettingsRow,
  type SelectOption,
} from "./shared"

const DELETE_CONFIRMATION = "DELETE"
const SYSTEM_LANGUAGE = "__system__"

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

type SubmittedGeneral = {
  application: GeneralApplicationSlice
  viewing: GeneralViewingSlice | undefined
  viewingBaseline: GeneralViewingSlice | undefined
  applicationChanged: boolean
  viewingChanged: boolean
}

export default function GeneralSettings() {
  const i18n = useI18n()
  const { t } = i18n
  const cache = useQueryClient()
  const {
    status,
    signedIn,
    account,
    settingsQuery,
    settings,
    viewingQuery,
    viewingSource,
    viewingDraft,
    setViewingDraft,
    acceptViewing,
  } = useScopedSettingsContext(pickGeneralViewing)
  const libraries = useLibraries()

  const appSource = useMemo(
    () => (settings ? pickGeneralApplication(settings.client.application) : undefined),
    [settings],
  )

  const [appDraft, setAppDraft, , acceptApp] = useSourceDraft(appSource)
  const [deleteConfirmation, setDeleteConfirmation] = useState("")

  const mutation = useMutation({
    mutationFn: async (submitted: SubmittedGeneral) => {
      if (!settings) return
      if (submitted.applicationChanged) {
        const saved = await patchScopedApplication(cache, settings, submitted.application)
        acceptApp(pickGeneralApplication(saved.client.application), submitted.application)
      }
      if (submitted.viewingChanged && submitted.viewing) {
        const savedViewing = await patchScopedViewing(
          cache,
          account,
          t("settings.accountChanged"),
          submitted.viewing,
          submitted.viewingBaseline,
        )
        acceptViewing(pickGeneralViewing(savedViewing), submitted.viewing)
      }
    },
    onSuccess: () => toast.success(t("settings.common.saved")),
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
        title={t("settings.general.unavailable")}
        error={settingsQuery.error}
        onRetry={() => void settingsQuery.refetch()}
      />
    )
  }
  if (!settings || !appDraft || !appSource) return <SettingsLoading />

  const updateApp = <Key extends keyof GeneralApplicationSlice>(
    key: Key,
    value: GeneralApplicationSlice[Key],
  ) => setAppDraft({ ...appDraft, [key]: value })
  const updateViewing = <Key extends keyof GeneralViewingSlice>(
    key: Key,
    value: GeneralViewingSlice[Key],
  ) => {
    if (!viewingDraft) return
    setViewingDraft({ ...viewingDraft, [key]: value })
  }

  const appDirty = !same(appDraft, appSource)
  const viewingDirty = Boolean(signedIn && viewingSource && viewingDraft && !same(viewingDraft, viewingSource))
  const dirty = appDirty || viewingDirty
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

  const discardAll = () => {
    setAppDraft(appSource)
    if (viewingSource) setViewingDraft(viewingSource)
  }

  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.general")} />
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
            value={appDraft.language ?? SYSTEM_LANGUAGE}
            onValueChange={(value) => updateApp("language", value === SYSTEM_LANGUAGE ? null : value)}
            options={languageOptions}
          />
        </SettingsRow>
      </Section>
      <Section
        title={t("settings.general.windowStartup.title")}
        description={t("settings.general.windowStartup.description")}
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
            value={appDraft.closeBehavior}
            onValueChange={(closeBehavior) => updateApp("closeBehavior", closeBehavior)}
            options={[
              { value: "exit_app", label: t("settings.application.closeBehavior.exit") },
              { value: "minimize_window", label: t("settings.application.closeBehavior.minimize") },
            ]}
          />
        </SettingsRow>
        {signedIn && viewingDraft && (
          <SettingsRow controlId="settings-startup-destination" title={t("settings.viewing.startup.title")}>
            <SelectField
              id="settings-startup-destination"
              label={t("settings.viewing.startup.title")}
              value={startupOption(viewingDraft.startupDestination)}
              onValueChange={(value) => updateViewing("startupDestination", startupDestination(value))}
              options={startupOptions(viewingDraft.startupDestination, libraries.data?.libraries ?? [], i18n)}
            />
          </SettingsRow>
        )}
      </Section>
      <Section
        title={t("settings.general.browsing.title")}
        description={t("settings.general.browsing.description")}
      >
        <AccountSectionContent
          signedIn={signedIn}
          signInNote={t("settings.general.browsing.signInNote")}
          error={viewingQuery.error}
          onRetry={() => void viewingQuery.refetch()}
          ready={Boolean(viewingDraft)}
        >
          {viewingDraft && (
            <>
              <SettingsRow
                controlId="settings-remember-library-filters"
                title={t("settings.viewing.rememberFilters.title")}
                description={t("settings.viewing.rememberFilters.description")}
              >
                <Switch
                  id="settings-remember-library-filters"
                  aria-describedby="settings-remember-library-filters-help"
                  aria-label={t("settings.viewing.rememberFilters.title")}
                  checked={viewingDraft.rememberFilters}
                  onCheckedChange={(value) => updateViewing("rememberFilters", value)}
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
                  checked={viewingDraft.hideWatched}
                  onCheckedChange={(value) => updateViewing("hideWatched", value)}
                />
              </SettingsRow>
            </>
          )}
        </AccountSectionContent>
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
            value={appDraft.logLevel}
            onValueChange={(logLevel) => updateApp("logLevel", logLevel)}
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
      {signedIn && (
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
                        if (dirty) discardAll()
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
        onSave={() =>
          mutation.mutate({
            application: appDraft,
            viewing: signedIn ? viewingDraft : undefined,
            viewingBaseline: signedIn ? viewingSource : undefined,
            applicationChanged: appDirty,
            viewingChanged: viewingDirty,
          })}
        onDiscard={discardAll}
        onReset={() => {
          setAppDraft(pickGeneralApplication(settings.defaults.client.application))
          if (signedIn && viewingSource) setViewingDraft(pickGeneralViewing(DEFAULT_VIEWING))
        }}
        restartMessage={(settings.restartRequired.logLevel || appDraft.logLevel !== appSource.logLevel)
          ? t("settings.application.logLevel.restartMessage")
          : undefined}
      />
    </div>
  )
}
