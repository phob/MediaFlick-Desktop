import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Pressable } from "@/components/ui/pressable"
import { ReleaseHighlightsDialog } from "@/components/updates/ReleaseHighlightsDialog"
import type { UpdateStatus } from "@/lib/api"
import { usePlayerState } from "@/lib/playback-queries"
import { DOWNLOAD_PAGE_URL, useInstallUpdate, useMarkWhatsNewSeen, useRetryUpdate, useUpdate } from "@/lib/updates"
import { updateNoticeCopy } from "@/lib/update-notice"
import "./update-notice.css"

export function UpdateNotice() {
  const { data: update } = useUpdate()
  const { data: player } = usePlayerState()
  const [dismissed, setDismissed] = useState(false)
  if (!update || update.progress.state === "none" || dismissed || player?.active) return null
  return <Notice update={update} onDismiss={() => setDismissed(true)} />
}

function Notice({ update, onDismiss }: { update: UpdateStatus; onDismiss: () => void }) {
  const [open, setOpen] = useState(false)
  const install = useInstallUpdate()
  const retry = useRetryUpdate()
  const seen = useMarkWhatsNewSeen()
  const { state } = update.progress
  const copy = updateNoticeCopy(update)

  const waiting = state === "ready" || state === "failed"
  const act = () => {
    if (state === "failed") retry.mutate()
    else if (state === "ready") {
      setOpen(true)
      if (update.releases.length) seen.mutate(update.version)
    }
  }

  return (
    <>
      <div className="update-notice" data-state={state} role="status" aria-live="polite" onClick={act}>
        <div className="update-notice-mark" aria-hidden>{copy.mark}</div>
        <div className="update-notice-copy">
          <p>{copy.title}</p>
          <p>{copy.detail}</p>
        </div>
        <Pressable className="update-notice-action" disabled={!waiting}>{copy.action}</Pressable>
        {waiting && (
          <Pressable
            className="update-notice-close"
            aria-label="Dismiss update notification"
            onClick={(event) => {
              event.stopPropagation()
              onDismiss()
            }}
          >
            ×
          </Pressable>
        )}
        {copy.fraction !== null && (
          <div className="update-notice-meter" aria-hidden>
            <span style={{ transform: `scaleX(${copy.fraction})` }} />
          </div>
        )}
      </div>
      <ReleaseHighlightsDialog
        open={open && state === "ready"}
        onOpenChange={setOpen}
        version={update.version}
        releases={update.releases}
      >
        <Button variant="secondary" onClick={onDismiss}>Later</Button>
        {update.installs ? (
          <Button
            onClick={() => {
              setOpen(false)
              install.mutate()
            }}
          >
            Install and restart
          </Button>
        ) : (
          <Button asChild>
            <a href={DOWNLOAD_PAGE_URL} target="_blank" rel="noreferrer" onClick={() => setOpen(false)}>
              Open download page
            </a>
          </Button>
        )}
      </ReleaseHighlightsDialog>
    </>
  )
}
