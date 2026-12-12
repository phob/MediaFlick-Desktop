import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ChevronRight, Download, FolderOpen } from "lucide-react"
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import SaveBar from "@/components/SettingsSaveBar"
import { ShortcutRecorder } from "@/components/ShortcutRecorder"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useSourceDraft } from "@/hooks/use-source-draft"
import { api, type PlayerComfort } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n, type TranslationKey, type Translator } from "@/lib/i18n"
import { PLAYER_SHORTCUTS, shortcutError } from "@/lib/player-shortcuts"
import { queryKeys } from "@/lib/query-client"
import { isSettingsNumberValid } from "@/lib/settings-numbers"
import { useSettings } from "@/lib/settings-queries"
import { consumeStartupSettingsProbeNeeded } from "@/lib/startup-queries"
import type { ShellEvent } from "@/lib/shell-events"
import { cn } from "@/lib/utils"
import { requestId, same, useShellEvents } from "./helpers"
import {
  patchScopedPlayer,
  pickPlayerControls,
  type PlayerControlComfortSlice,
  type PlayerControlsSlice,
} from "./scoped-save"
import { ComfortNumberRows, PageTitle, Section, SelectField, SettingsError, SettingsLoading, SettingsRow } from "./shared"

const SEEK_NUMBERS = [
  ["seekBackSeconds", "settings.player.comfort.seekBackSeconds", 1, 120],
  ["seekForwardSeconds", "settings.player.comfort.seekForwardSeconds", 1, 120],
] as const satisfies ReadonlyArray<readonly ["seekBackSeconds" | "seekForwardSeconds", TranslationKey, number, number]>

type InstallState = { state: string; message?: string; downloaded?: number; total?: number | null }

function installDetail(install: InstallState, i18n: Translator) {
  if (install.state === "downloading" && install.total) {
    return i18n.t("settings.player.install.downloading", {
      percent: Math.round((install.downloaded ?? 0) / install.total * 100),
    })
  }
  if (install.state === "extracting") return i18n.t("settings.player.install.extracting")
  if (install.state === "completed") return i18n.t("settings.player.install.completed")
  if (install.state === "failed") return install.message
  return undefined
}

function openMpvHelp() {
  void api.shell.mpvHelp().catch((error: Error) => toastFailure(error))
}

export default function PlayerSettings() {
  const i18n = useI18n()
  const { t } = i18n
  const cache = useQueryClient()
  const settingsQuery = useSettings()
  const { data: settings } = settingsQuery
  const source = useMemo(
    () => (settings ? pickPlayerControls(settings.client.player) : undefined),
    [settings],
  )
  const [draft, setDraft, updateDraft, acceptSaved] = useSourceDraft(source)
  const [install, setInstall] = useState<InstallState>({ state: "idle" })
  const pendingPicker = useRef<string | null>(null)
  const pendingInstall = useRef<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [showBuildFlags, setShowBuildFlags] = useState(false)

  useEffect(() => {
    if (consumeStartupSettingsProbeNeeded()) {
      void cache.invalidateQueries({ queryKey: queryKeys.settings })
    }
  }, [cache])

  const mutation = useMutation({
    mutationFn: async (value: PlayerControlsSlice) => {
      if (!settings) throw new Error(t("settings.player.unavailable"))
      return patchScopedPlayer(cache, settings, {
        playerBackend: value.playerBackend,
        mpvPath: value.mpvPath,
        markWatchedNext: value.markWatchedNext,
        ...(value.playerBackend === "libmpv" ? { comfort: value.comfort } : {}),
      })
    },
    onSuccess: (saved, submitted) => {
      acceptSaved(pickPlayerControls(saved.client.player), submitted)
      const previousBackend = settings?.client.player.playerBackend
      const needsRestart = saved.restartRequired.playerBackend && submitted.playerBackend !== previousBackend
      toast.success(
        needsRestart
          ? t("settings.player.savedRestartBuiltIn")
          : t("settings.player.saved"),
      )
    },
    onError: (error: Error) => toastFailure(error),
  })

  const onShellEvent = useCallback((event: ShellEvent) => {
    if (event.type === "file-picker-completed") {
      const { requestId, error: pickerError, path } = event.payload
      if (pendingPicker.current !== requestId) return
      pendingPicker.current = null
      setPicking(false)

      if (pickerError) {
        toast.error(pickerError)
        return
      }
      if (path === null) return
      updateDraft((current) => current ? { ...current, mpvPath: path } : current)
    }
    if (event.type === "mpv-install-progress") {
      const progress = event.payload
      if (pendingInstall.current !== progress.requestId) return
      const message = progress.state === "failed" ? progress.message : undefined
      const { downloaded, total } = progress.state === "downloading" ? progress : { downloaded: 0, total: null }
      setInstall({ state: progress.state, message, downloaded, total })
      if (progress.state === "completed") {
        const installedPath = progress.path
        pendingInstall.current = null
        updateDraft((current) => current ? { ...current, mpvPath: installedPath } : current)
        void cache.invalidateQueries({ queryKey: queryKeys.settings })
      }
      if (progress.state === "failed") {
        pendingInstall.current = null
        if (message) toast.error(message)
      }
    }
  }, [cache, updateDraft])
  useShellEvents(onShellEvent)

  if (settingsQuery.error && !settings) {
    return (
      <SettingsError
        title={t("settings.player.unavailable")}
        error={settingsQuery.error}
        onRetry={() => void settingsQuery.refetch()}
      />
    )
  }
  if (!settings || !draft || !source) return <SettingsLoading />

  const saved = settings.client.player
  const playerDefaults = settings.defaults.client.player
  const dirty = !same(draft, source)
  const comfort = draft.comfort
  const mergedComfort: PlayerComfort = { ...saved.comfort, ...comfort }
  const keysError = draft.playerBackend === "libmpv" ? shortcutError(mergedComfort, draft.markWatchedNext, i18n) : null
  const validNumbers = draft.playerBackend !== "libmpv"
    || SEEK_NUMBERS.every(([key, , min, max]) => isSettingsNumberValid(comfort[key], min, max))
  const backendChanged = draft.playerBackend !== saved.playerBackend
  const backendChangeNeedsRestart = backendChanged &&
    (draft.playerBackend === "libmpv" || saved.playerBackend === "libmpv")
  const restartMessage = settings.restartRequired.playerBackend || backendChangeNeedsRestart
    ? draft.playerBackend === "libmpv"
      ? t("settings.player.restartEnableBuiltIn")
      : t("settings.player.restartSwitchBackend")
    : undefined
  const installing = ["queued", "downloading", "extracting"].includes(install.state)
  const update = <Key extends keyof PlayerControlsSlice>(key: Key, value: PlayerControlsSlice[Key]) =>
    setDraft({ ...draft, [key]: value })
  const updateComfort = <Key extends keyof PlayerControlComfortSlice>(
    key: Key,
    value: PlayerControlComfortSlice[Key],
  ) => setDraft({ ...draft, comfort: { ...comfort, [key]: value } })

  const pickMpv = () => {
    if (pendingPicker.current) return
    const id = requestId()
    pendingPicker.current = id
    setPicking(true)
    const settle = () => {
      if (pendingPicker.current !== id) return
      pendingPicker.current = null
      setPicking(false)
    }
    void api.shell.filePicker(id).then((response) => {
      if (response.requestId === id) return
      settle()
      toast.error(t("settings.player.filePickerUnexpectedId"))
    }).catch((error: Error) => {
      settle()
      toastFailure(error)
    })
  }
  const installMpv = () => {
    if (pendingInstall.current) return
    const id = requestId()
    pendingInstall.current = id
    setInstall({ state: "queued" })
    void api.shell.installMpv(id).then((response) => {
      if (response.requestId === id) return
      if (pendingInstall.current === id) pendingInstall.current = null
      const message = t("settings.player.install.unexpectedId")
      setInstall({ state: "failed", message })
      toast.error(message)
    }).catch((error: Error) => {
      if (pendingInstall.current === id) pendingInstall.current = null
      setInstall({ state: "failed", message: error.message })
      toastFailure(error)
    })
  }

  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.player")} />
      <Section
        title={t("settings.player.backend.title")}
        description={t("settings.player.backend.description")}
      >
        <SettingsRow
          controlId="settings-player"
          title={t("settings.player.backend.label")}
          description={t("settings.player.backend.rowDescription")}
        >
          <SelectField
            id="settings-player"
            aria-describedby="settings-player-help"
            label={t("settings.player.backend.label")}
            value={draft.playerBackend}
            onValueChange={(playerBackend) => update("playerBackend", playerBackend)}
            options={[
              { value: "libmpv", label: t("settings.player.backend.builtIn"), disabled: !settings.capabilities.libmpv },
              { value: "mpv", label: t("settings.player.backend.external") },
            ]}
          />
        </SettingsRow>
        {draft.playerBackend === "libmpv"
          && settings.capabilities.libmpv
          && (settings.capabilities.libmpvVersion || settings.capabilities.libmpvBuildFlags) && (
            <div className="space-y-2.5">
              {settings.capabilities.libmpvVersion && (
                <SettingsRow
                  title={t("settings.player.version.libmpvTitle")}
                  description={t("settings.player.version.libmpvDescription")}
                >
                  <Badge variant="secondary" className="font-mono">
                    {settings.capabilities.libmpvVersion}
                  </Badge>
                </SettingsRow>
              )}
              {settings.capabilities.libmpvBuildFlags && (
                <div className="space-y-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="-ml-2.5 h-8 px-2.5 text-muted-foreground hover:text-foreground"
                    aria-expanded={showBuildFlags}
                    aria-controls="libmpv-build-flags"
                    onClick={() => setShowBuildFlags((open) => !open)}
                  >
                    <ChevronRight
                      className={cn(
                        "size-4 transition-transform duration-150",
                        showBuildFlags && "rotate-90",
                      )}
                    />
                    {t("settings.player.version.buildFlags")}
                  </Button>
                  {showBuildFlags && (
                    <div
                      id="libmpv-build-flags"
                      className="rounded-md border border-border bg-muted/40 px-3 py-2.5 font-mono text-xs leading-relaxed text-muted-foreground select-text"
                    >
                      {settings.capabilities.libmpvBuildFlags.split(" ").map((token, index) => (
                        <Fragment key={`${index}:${token}`}>
                          {index > 0 ? " " : null}
                          <span className="inline-block max-w-full wrap-anywhere">{token}</span>
                        </Fragment>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        {draft.playerBackend === "mpv" && (
          <>
            <SettingsRow
              controlId="mpv-path"
              title={t("settings.player.executables.mpvTitle")}
              description={t("settings.player.executables.mpvDescription")}
            >
              <div className="flex w-full max-w-md gap-2">
                <Input
                  id="mpv-path"
                  aria-describedby="mpv-path-help"
                  value={draft.mpvPath ?? ""}
                  onChange={(event) => update("mpvPath", event.target.value || null)}
                  placeholder={t("settings.player.executables.mpvPlaceholder")}
                />
                <Button
                  variant="outline"
                  size="icon"
                  aria-label={t("settings.player.executables.chooseAria")}
                  aria-busy={picking}
                  disabled={picking}
                  onClick={pickMpv}
                >
                  <FolderOpen />
                </Button>
              </div>
            </SettingsRow>
            {saved.mpvVersion && (draft.mpvPath ?? null) === (saved.mpvPath ?? null) && (
              <SettingsRow
                title={t("settings.player.version.mpvTitle")}
                description={t("settings.player.version.mpvDescription")}
              >
                <Badge variant="secondary" className="font-mono">
                  {saved.mpvVersion}
                </Badge>
              </SettingsRow>
            )}
            {settings.capabilities.mpvInstaller ? (
              <SettingsRow
                title={t("settings.player.install.button")}
                description={installDetail(install, i18n) ?? t("settings.player.install.defaultDescription")}
              >
                <div className="flex gap-2">
                  <Button variant="outline" onClick={installMpv} disabled={installing}>
                    <Download /> {install.state === "idle" || install.state === "failed" ? t("settings.player.install.button") : t("settings.player.install.installing")}
                  </Button>
                  <Button variant="ghost" onClick={openMpvHelp}>{t("settings.player.install.help")}</Button>
                </div>
              </SettingsRow>
            ) : (
              <SettingsRow title={t("settings.player.install.button")} description={t("settings.player.install.guideDescription")}>
                <Button variant="ghost" onClick={openMpvHelp}>{t("settings.player.install.help")}</Button>
              </SettingsRow>
            )}
          </>
        )}
      </Section>
      {draft.playerBackend === "libmpv" && (
        <Section
          title={t("settings.player.seeking.title")}
          description={t("settings.player.seeking.description")}
        >
          <ComfortNumberRows
            fields={SEEK_NUMBERS}
            values={comfort}
            onChange={updateComfort}
          />
        </Section>
      )}
      <Section
        title={t("settings.player.shortcuts.title")}
        description={draft.playerBackend === "libmpv"
          ? t("settings.player.shortcuts.descriptionBuiltIn")
          : t("settings.player.shortcuts.descriptionExternal")}
      >
        <SettingsRow
          controlId="mark-watched-key"
          title={t("settings.player.shortcuts.markWatchedTitle")}
          description={t("settings.player.shortcuts.markWatchedDescription")}
        >
          <ShortcutRecorder
            id="mark-watched-key"
            label={t("settings.player.shortcuts.markWatchedTitle")}
            value={draft.markWatchedNext ?? ""}
            onChange={(value) => update("markWatchedNext", value || null)}
          />
        </SettingsRow>
        {draft.playerBackend === "libmpv" && PLAYER_SHORTCUTS.map(([key, labelKey]) => {
          const label = t(labelKey)
          return (
            <SettingsRow key={key} controlId={`shortcut-${key}`} title={label}>
              <ShortcutRecorder
                id={`shortcut-${key}`}
                label={label}
                value={comfort[key]}
                onChange={(value) => updateComfort(key, value)}
              />
            </SettingsRow>
          )
        })}
      </Section>
      {keysError && <p role="alert" className="text-sm text-destructive">{keysError}</p>}
      <SaveBar
        saveDisabled={!validNumbers || Boolean(keysError)}
        dirty={dirty}
        saving={mutation.isPending}
        onSave={() => mutation.mutate(draft)}
        onDiscard={() => setDraft(source)}
        onReset={() => setDraft(pickPlayerControls(playerDefaults))}
        restartMessage={restartMessage}
      />
    </div>
  )
}
