import { useState } from "react"
import { Button } from "@/components/ui/button"
import { ReleaseHighlightsDialog } from "@/components/updates/ReleaseHighlightsDialog"
import { useStatus } from "@/lib/session-queries"
import { useMarkWhatsNewSeen, useWhatsNew } from "@/lib/updates"

export function WhatsNewDialog() {
  const { data: status } = useStatus()
  const signedIn = Boolean(status?.authenticated)
  const { data: whatsNew } = useWhatsNew(signedIn)
  const seen = useMarkWhatsNewSeen()
  const [closed, setClosed] = useState(false)
  if (!signedIn || !whatsNew?.releases.length) return null

  const close = () => {
    setClosed(true)
    seen.mutate(whatsNew.version)
  }

  return (
    <ReleaseHighlightsDialog
      open={!closed}
      onOpenChange={(open) => { if (!open) close() }}
      version={whatsNew.version}
      releases={whatsNew.releases}
    >
      <Button onClick={close}>Got it</Button>
    </ReleaseHighlightsDialog>
  )
}
