import { useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { CompanionGuideLink } from "@/components/CompanionGuideLink"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type { CompanionStatus } from "@/lib/api"
import { companionMissing, useCompanionCapabilities } from "@/lib/companion"
import { useT, type TranslationKey } from "@/lib/i18n"
import { useCompanion } from "@/lib/integration-queries"
import { useStatus } from "@/lib/session-queries"
import { useCloseWhatsNew, useWhatsNew } from "@/lib/whats-new"

type Entry = {
  titleKey: TranslationKey
  textKey: TranslationKey
  link?: { to: string; labelKey: TranslationKey }
}

type CompanionEntry = Entry & { capability: string }

const COMPANION_FEATURES: readonly CompanionEntry[] = [
  {
    titleKey: "whatsNew.companion.discover.title",
    textKey: "whatsNew.companion.discover.text",
    link: { to: "/discover", labelKey: "whatsNew.companion.discover.link" },
    capability: "seerr",
  },
  {
    titleKey: "whatsNew.companion.releases.title",
    textKey: "whatsNew.companion.releases.text",
    link: { to: "/calendar", labelKey: "whatsNew.companion.releases.link" },
    capability: "calendar",
  },
  {
    titleKey: "whatsNew.companion.ratings.title",
    textKey: "whatsNew.companion.ratings.text",
    link: { to: "/settings/appearance", labelKey: "whatsNew.companion.ratings.link" },
    capability: "ratings-v1",
  },
  {
    titleKey: "whatsNew.companion.franchises.title",
    textKey: "whatsNew.companion.franchises.text",
    link: { to: "/collections/franchises", labelKey: "whatsNew.companion.franchises.link" },
    capability: "franchise-memberships-v1",
  },
  {
    titleKey: "whatsNew.companion.myCollections.title",
    textKey: "whatsNew.companion.myCollections.text",
    link: { to: "/collections/mine", labelKey: "whatsNew.companion.myCollections.link" },
    capability: "collection-experience-v1",
  },
]

const MEDIAFLICK_FEATURES: readonly Entry[] = [
  {
    titleKey: "whatsNew.mediaflick.instantSearch.title",
    textKey: "whatsNew.mediaflick.instantSearch.text",
  },
  {
    titleKey: "whatsNew.mediaflick.spoilers.title",
    textKey: "whatsNew.mediaflick.spoilers.text",
    link: { to: "/settings/viewing", labelKey: "whatsNew.mediaflick.spoilers.link" },
  },
  {
    titleKey: "whatsNew.mediaflick.letterboxd.title",
    textKey: "whatsNew.mediaflick.letterboxd.text",
    link: { to: "/settings/integrations/letterboxd", labelKey: "whatsNew.mediaflick.letterboxd.link" },
  },
  {
    titleKey: "whatsNew.mediaflick.home.title",
    textKey: "whatsNew.mediaflick.home.text",
    link: { to: "/settings/home", labelKey: "whatsNew.mediaflick.home.link" },
  },
  {
    titleKey: "whatsNew.mediaflick.trailers.title",
    textKey: "whatsNew.mediaflick.trailers.text",
    link: { to: "/settings/appearance", labelKey: "whatsNew.mediaflick.trailers.link" },
  },
]

const SINCE_0_1_6: readonly Entry[] = [
  {
    titleKey: "whatsNew.since016.signedInAgain.title",
    textKey: "whatsNew.since016.signedInAgain.text",
  },
  {
    titleKey: "whatsNew.since016.mpchcGone.title",
    textKey: "whatsNew.since016.mpchcGone.text",
    link: { to: "/settings/client/player", labelKey: "whatsNew.since016.mpchcGone.link" },
  },
  {
    titleKey: "whatsNew.since016.jellyfinVersions.title",
    textKey: "whatsNew.since016.jellyfinVersions.text",
    link: { to: "/settings/integrations/companion", labelKey: "whatsNew.since016.jellyfinVersions.link" },
  },
  {
    titleKey: "whatsNew.since016.audioBooks.title",
    textKey: "whatsNew.since016.audioBooks.text",
  },
]

export function WhatsNewDialog() {
  const t = useT()
  const { data: status } = useStatus()
  const signedIn = Boolean(status?.authenticated)
  const whatsNew = useWhatsNew(signedIn)
  const { data: companion } = useCompanion()
  const capabilities = useCompanionCapabilities()
  const close = useCloseWhatsNew()
  const [closed, setClosed] = useState(false)
  if (!signedIn || !whatsNew.data?.pending) return null

  const dismiss = () => {
    setClosed(true)
    close.mutate()
  }
  const companionFeatures = COMPANION_FEATURES.map(({ capability, link, ...entry }) => (
    capabilities.has(capability) ? { ...entry, link } : entry
  ))

  return (
    <Dialog open={!closed} onOpenChange={(open) => { if (!open) dismiss() }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("whatsNew.title")}</DialogTitle>
          <DialogDescription>{t("whatsNew.description")}</DialogDescription>
        </DialogHeader>
        <Section id="whats-new-with-companion" title={t("whatsNew.section.withCompanion")}>
          <Entries entries={companionFeatures} onFollow={dismiss} />
          <CompanionNote companion={companion} administrator={Boolean(status?.administrator)} />
        </Section>
        <Section id="whats-new-mediaflick" title={t("whatsNew.section.mediaflick")}>
          <Entries entries={MEDIAFLICK_FEATURES} onFollow={dismiss} />
        </Section>
        <Section id="whats-new-since" title={t("whatsNew.section.since016")}>
          <Entries entries={SINCE_0_1_6} onFollow={dismiss} />
        </Section>
        <DialogFooter>
          <Button onClick={dismiss}>{t("whatsNew.gotIt")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="grid gap-3">
      <h3 id={id} className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </section>
  )
}

function Entries({ entries, onFollow }: { entries: readonly Entry[]; onFollow: () => void }) {
  const t = useT()
  return (
    <ul className="grid gap-4">
      {entries.map((entry) => (
        <li key={entry.titleKey}>
          <h4 className="font-medium">{t(entry.titleKey)}</h4>
          <p className="mt-1 text-sm text-muted-foreground">{t(entry.textKey)}</p>
          {entry.link && (
            <Button asChild variant="link" className="h-auto p-0">
              <Link to={entry.link.to} onClick={onFollow}>{t(entry.link.labelKey)}</Link>
            </Button>
          )}
        </li>
      ))}
    </ul>
  )
}

function CompanionNote({ companion, administrator }: { companion: CompanionStatus | undefined; administrator: boolean }) {
  const t = useT()
  if (companion?.compatible) {
    return <p className="text-sm text-muted-foreground">{t("whatsNew.companionNote.compatible")}</p>
  }
  if (companion?.serverTooOld) {
    return <p className="text-sm text-muted-foreground">{t("whatsNew.companionNote.serverTooOld")}</p>
  }
  if (!companionMissing(companion)) {
    return <p className="text-sm text-muted-foreground">{t("whatsNew.companionNote.installed")}</p>
  }
  if (!administrator) {
    return <p className="text-sm text-muted-foreground">{t("whatsNew.companionNote.nonAdmin")}</p>
  }
  return (
    <section aria-labelledby="whats-new-companion" className="grid gap-2 rounded-md border p-4">
      <h4 id="whats-new-companion" className="font-medium">{t("whatsNew.companionNote.adminTitle")}</h4>
      <p className="text-sm text-muted-foreground">{t("whatsNew.companionNote.adminDescription")}</p>
      <div>
        <CompanionGuideLink />
      </div>
    </section>
  )
}
