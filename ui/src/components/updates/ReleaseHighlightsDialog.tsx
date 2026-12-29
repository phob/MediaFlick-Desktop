import { ExternalLink } from "lucide-react"
import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import type { ReleaseHighlights } from "@/lib/api"
import { useT } from "@/lib/i18n"
import { releaseNotesUrl } from "@/lib/updates"
import { cn } from "@/lib/utils"

export function ReleaseHighlightsDialog({
  open,
  onOpenChange,
  version,
  releases,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  version: string
  releases: readonly ReleaseHighlights[]
  children: ReactNode
}) {
  const t = useT()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className={cn("max-h-[85vh] gap-3", releases.length && "grid-rows-[auto_minmax(0,1fr)_auto]")}
      >
        <DialogHeader>
          <DialogTitle className="pr-6 text-sm leading-5 font-medium">
            {releases.length ? t("updates.whatsNew", { version }) : t("updates.isAvailable", { version })}
          </DialogTitle>
        </DialogHeader>
        {releases.length > 0 && (
          <div className="grid gap-3 overflow-y-auto">
            {releases.map((release) => (
              <section key={release.version} aria-label={release.version} className="grid gap-1">
                {release.version !== version && (
                  <h3 className="text-xs leading-4 font-medium text-muted-foreground">{release.version}</h3>
                )}
                <ul className="list-disc space-y-1.5 pl-4 text-xs leading-5 text-foreground/90">
                  {release.highlights.map(({ title, text }) => (
                    <li key={title}>
                      <strong>{title}.</strong> {text}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
        <DialogFooter className="mt-2 sm:items-center">
          <Button asChild variant="link" className="p-0 has-[>svg]:px-0 sm:mr-auto">
            <a href={releaseNotesUrl(version)} target="_blank" rel="noreferrer">
              {t("updates.fullReleaseNotes")}
              <ExternalLink />
            </a>
          </Button>
          {children}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
