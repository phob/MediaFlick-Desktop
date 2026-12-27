import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import SaveBar from "@/components/SettingsSaveBar"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { api } from "@/lib/api"
import { useClaudeStatus } from "@/lib/discovery-queries"
import { useI18n } from "@/lib/i18n"
import { queryKeys } from "@/lib/query-client"
import { useStatus } from "@/lib/session-queries"
import { PageTitle, PendingRow, Section, SettingsError, SettingsLoading, SignInRequired } from "./shared"

export default function ClaudeSettings() {
  const { t } = useI18n()
  const cache = useQueryClient()
  const statusQuery = useStatus()
  const claude = useClaudeStatus(Boolean(statusQuery.data?.authenticated))
  const [entry, setEntry] = useState("")
  const [removing, setRemoving] = useState(false)
  const clear = () => {
    setEntry("")
    setRemoving(false)
  }
  const save = useMutation({
    mutationFn: () => (entry.trim() ? api.discovery.saveClaudeKey(entry.trim()) : api.discovery.removeClaudeKey()),
    onSuccess: (saved) => {
      cache.setQueryData(queryKeys.discoveryClaude, saved)
      clear()
      toast.success(t("settings.common.saved"))
    },
  })
  if (statusQuery.error && !statusQuery.data) return <SettingsError query={statusQuery} />
  if (statusQuery.isPending) return <SettingsLoading />
  if (!statusQuery.data?.authenticated) return <SignInRequired name={t("settings.nav.item.claude")} />
  if (claude.error && !claude.data) return <SettingsError query={claude} />
  if (!claude.data) return <SettingsLoading />
  const { configured } = claude.data

  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.claude")} />
      <fieldset disabled={save.isPending} className="min-w-0 space-y-5">
        <legend className="sr-only">{t("settings.nav.item.claude")}</legend>
        <Section title={t("settings.claude.title")} description={t("settings.claude.description")}>
          {removing ? (
            <PendingRow
              title={t("settings.claude.keyLabel")}
              note={t("settings.letterboxd.profile.pendingRemovalNote")}
              action={<Button variant="outline" onClick={() => setRemoving(false)}>{t("settings.collections.undo")}</Button>}
            />
          ) : (
            <div className="max-w-xl space-y-2">
              <Label htmlFor="claude-key">{t("settings.claude.keyLabel")}</Label>
              <div className="flex gap-2">
                <Input
                  id="claude-key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={entry}
                  placeholder={configured ? t("settings.claude.keySaved") : undefined}
                  onChange={(event) => {
                    setEntry(event.target.value)
                    save.reset()
                  }}
                />
                {configured ? (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setEntry("")
                      setRemoving(true)
                    }}
                  >
                    {t("settings.claude.remove")}
                  </Button>
                ) : null}
              </div>
            </div>
          )}
        </Section>
      </fieldset>
      {save.error ? <p role="alert" className="text-sm text-destructive">{save.error.message}</p> : null}
      <SaveBar
        dirty={removing || Boolean(entry.trim())}
        saving={save.isPending}
        onSave={() => save.mutate()}
        onDiscard={() => {
          clear()
          save.reset()
        }}
        onReset={() => {
          setEntry("")
          setRemoving(configured)
        }}
      />
    </div>
  )
}
