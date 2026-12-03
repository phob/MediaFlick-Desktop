import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertTriangle, CheckCircle2, ExternalLink, RefreshCw, Trash2 } from "lucide-react"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import SaveBar from "@/components/SettingsSaveBar"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { useSourceDraft } from "@/hooks/use-source-draft"
import { api, ApiError, type LetterboxdProfile, type Status } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useI18n } from "@/lib/i18n"
import { letterboxdProfilesQueryOptions } from "@/lib/integration-queries"
import { accountKey, useStatus } from "@/lib/session-queries"
import { queryKeys } from "@/lib/query-client"
import { same } from "./helpers"
import { PageTitle, PendingRow, Section, SettingsError, SettingsLoading, SignInRequired } from "./shared"

type PendingChanges = { enabled: Record<string, boolean>; additions: string[]; removals: string[] }

function ProfileCard({
  profile,
  onEnabled,
  onRefresh,
  onOpen,
  onRemove,
}: {
  profile: LetterboxdProfile
  onEnabled: (enabled: boolean) => void
  onRefresh: () => void
  onOpen: () => void
  onRemove: () => void
}) {
  const { t } = useI18n()
  const switchId = `letterboxd-enabled-${profile.id}`
  return (
    <div className="settings-profile-card">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h3 className="font-medium"><Label htmlFor={switchId}>{profile.displayName}</Label></h3>
          <span className="settings-status" data-status={profile.verificationStatus}>
            {profile.verificationStatus === "verified" ? <CheckCircle2 /> : <AlertTriangle />}
            {profile.verificationStatus}
          </span>
        </div>
        <p className="mt-1 truncate text-sm text-muted-foreground">{profile.canonicalUrl}</p>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1">
        <Switch
          id={switchId}
          aria-label={t("settings.letterboxd.profile.enableAria", { name: profile.displayName })}
          checked={profile.enabled}
          onCheckedChange={onEnabled}
        />
        <Button size="icon-sm" variant="ghost" aria-label={t("settings.letterboxd.profile.refreshAria")} onClick={onRefresh}><RefreshCw /></Button>
        <Button size="icon-sm" variant="ghost" aria-label={t("settings.letterboxd.profile.openAria")} onClick={onOpen}><ExternalLink /></Button>
        <Button size="icon-sm" variant="ghost" aria-label={t("settings.letterboxd.profile.removeAria")} onClick={onRemove}><Trash2 /></Button>
      </div>
    </div>
  )
}

export default function LetterboxdSettings() {
  const { t } = useI18n()
  const cache = useQueryClient()
  const statusQuery = useStatus()
  const { data: status } = statusQuery
  const profiles = useQuery({ ...letterboxdProfilesQueryOptions(), enabled: Boolean(status?.authenticated) })
  const [entry, setEntry] = useState("")
  const [additions, setAdditions] = useState<string[]>([])
  const [removals, setRemovals] = useState<string[]>([])
  const account = accountKey(status)
  const savedEnabled = useMemo<Record<string, boolean> | null>(() => profiles.data
    ? Object.fromEntries(profiles.data.profiles.map((profile) => [profile.id, profile.enabled]))
    : null, [profiles.data])
  const [enabledDraft, setEnabledDraft] = useSourceDraft(savedEnabled, account)
  const profilesKey = letterboxdProfilesQueryOptions().queryKey
  const isCurrentAccount = () => accountKey(cache.getQueryData<Status>(queryKeys.status)) === account
  const checkAccount = () => {
    if (!isCurrentAccount()) throw new Error(t("settings.letterboxd.accountChanged"))
  }
  const refresh = () => {
    if (isCurrentAccount()) void cache.invalidateQueries({ queryKey: queryKeys.root("letterboxd") })
  }
  const rememberProfile = (profile: LetterboxdProfile) => {
    checkAccount()
    cache.setQueryData(profilesKey, (current) => {
      const existing = current?.profiles ?? []
      return {
        profiles: existing.some((candidate) => candidate.id === profile.id)
          ? existing.map((candidate) => candidate.id === profile.id ? profile : candidate)
          : [...existing, profile],
      }
    })
  }
  const save = useMutation({
    mutationFn: async (submitted: PendingChanges) => {
      for (const profile of profiles.data?.profiles ?? []) {
        checkAccount()
        const enabled = submitted.enabled[profile.id] ?? profile.enabled
        if (enabled !== profile.enabled && !submitted.removals.includes(profile.id)) {
          const saved = await api.letterboxd.setEnabled(profile.id, enabled)
          rememberProfile(saved.profile)
        }
      }
      for (const id of submitted.removals) {
        checkAccount()
        await api.letterboxd.remove(id)
        checkAccount()
        cache.setQueryData(profilesKey, (current) => ({
          profiles: (current?.profiles ?? []).filter((profile) => profile.id !== id),
        }))
        setRemovals((current) => current.filter((removed) => removed !== id))
      }
      for (const input of submitted.additions) {
        checkAccount()
        const saved = await api.letterboxd.add(input)
        rememberProfile(saved.profile)
        setAdditions((current) => current.filter((added) => added !== input))
      }
    },
    onSuccess: () => toast.success(t("settings.letterboxd.saved")),
    onError: (error: Error) => toastFailure(error),
    onSettled: refresh,
  })
  const verify = useMutation({
    mutationFn: (id: string) => api.letterboxd.refresh(id),
    onSuccess: refresh,
    onError: (error: Error, id: string) => {
      if (!isCurrentAccount()) return
      if (error instanceof ApiError && error.status === 404) {
        const listed = cache.getQueryData(profilesKey)?.profiles.some((profile) => profile.id === id) ?? false
        if (!listed) return
        refresh()
      }
      toastFailure(error)
    },
  })
  const open = useMutation({ mutationFn: api.letterboxd.open, onError: (error: Error) => toastFailure(error) })
  const queuedAdditions = () => [...new Set([...additions, ...(entry.trim() ? [entry.trim()] : [])])]
  const clearPending = () => {
    setEntry("")
    setAdditions([])
    setRemovals([])
    save.reset()
  }
  if (statusQuery.error && !status) {
    return (
      <SettingsError
        title={t("settings.letterboxd.unavailable")}
        error={statusQuery.error}
        onRetry={() => void statusQuery.refetch()}
      />
    )
  }
  if (statusQuery.isPending) return <SettingsLoading />
  if (!status?.authenticated) return <SignInRequired name={t("settings.nav.item.letterboxd")} />
  const dirty = Boolean(
    entry.trim() || additions.length || removals.length ||
    enabledDraft && savedEnabled && !same(enabledDraft, savedEnabled),
  )

  let connected
  if (profiles.isPending) {
    connected = <p className="text-sm text-muted-foreground">{t("settings.letterboxd.connected.loading")}</p>
  } else if (profiles.error && !profiles.data) {
    connected = (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-sm">
        <span>{profiles.error.message}</span>
        <Button size="sm" variant="outline" onClick={() => void profiles.refetch()}>{t("common.tryAgain")}</Button>
      </div>
    )
  } else if (profiles.data?.profiles.length) {
    connected = (
      <div className="space-y-3">
        {profiles.data.profiles.map((profile) => removals.includes(profile.id) ? (
          <PendingRow
            key={profile.id}
            title={profile.displayName}
            note={t("settings.letterboxd.profile.pendingRemovalNote")}
            action={(
              <Button
                variant="outline"
                aria-label={t("settings.letterboxd.profile.undoRemovalAria", { name: profile.displayName })}
                onClick={() => setRemovals((current) => current.filter((id) => id !== profile.id))}
              >
                {t("settings.collections.undo")}
              </Button>
            )}
          />
        ) : (
          <ProfileCard
            key={profile.id}
            profile={{ ...profile, enabled: enabledDraft?.[profile.id] ?? profile.enabled }}
            onEnabled={(enabled) => {
              if (enabledDraft) setEnabledDraft({ ...enabledDraft, [profile.id]: enabled })
            }}
            onRefresh={() => verify.mutate(profile.id)}
            onOpen={() => open.mutate(profile.id)}
            onRemove={() => setRemovals((current) => [...current, profile.id])}
          />
        ))}
      </div>
    )
  } else {
    connected = <p className="text-sm text-muted-foreground">{t("settings.letterboxd.connected.empty")}</p>
  }

  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.letterboxd")} />
      <fieldset disabled={save.isPending} className="min-w-0 space-y-5">
        <legend className="sr-only">{t("settings.letterboxd.legend")}</legend>
        <Section title={t("settings.letterboxd.add.title")} description={t("settings.letterboxd.add.description")}>
          <form
            className="max-w-xl space-y-2"
            onSubmit={(event) => {
              event.preventDefault()
              setAdditions(queuedAdditions())
              setEntry("")
            }}
          >
            <Label htmlFor="letterboxd-profile">{t("settings.letterboxd.add.label")}</Label>
            <p id="letterboxd-profile-help" className="text-sm text-muted-foreground">
              {t("settings.letterboxd.add.help")}
            </p>
            <div className="flex gap-2">
              <Input
                id="letterboxd-profile"
                aria-describedby="letterboxd-profile-help"
                value={entry}
                onChange={(event) => setEntry(event.target.value)}
                placeholder={t("settings.letterboxd.add.placeholder")}
              />
              <Button disabled={!entry.trim() || !profiles.data}>{t("settings.letterboxd.add.button")}</Button>
            </div>
          </form>
          {additions.map((input) => (
            <PendingRow
              key={input}
              title={input}
              note={t("settings.letterboxd.add.pendingNote")}
              action={(
                <Button
                  variant="ghost"
                  onClick={() => setAdditions((current) => current.filter((added) => added !== input))}
                  aria-label={t("settings.letterboxd.add.cancelAria", { input })}
                >
                  {t("common.cancel")}
                </Button>
              )}
            />
          ))}
        </Section>
        <Section title={t("settings.letterboxd.connected.title")} description={t("settings.letterboxd.connected.description")}>
          {connected}
        </Section>
      </fieldset>
      {save.error && (
        <p role="alert" className="text-sm text-destructive">
          {t("settings.letterboxd.savePartialError", { message: save.error.message })}
        </p>
      )}
      <SaveBar
        dirty={dirty}
        saving={save.isPending}
        saveDisabled={!profiles.data}
        onSave={() => {
          if (!enabledDraft) return
          const pendingAdditions = queuedAdditions()
          setAdditions(pendingAdditions)
          setEntry("")
          save.mutate({ enabled: enabledDraft, additions: pendingAdditions, removals })
        }}
        onDiscard={() => {
          clearPending()
          setEnabledDraft(savedEnabled)
        }}
        onReset={() => {
          clearPending()
          if (savedEnabled) setEnabledDraft(Object.fromEntries(Object.keys(savedEnabled).map((id) => [id, true])))
        }}
      />
    </div>
  )
}
