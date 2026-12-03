import { ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { COMPANION_GUIDE_URL } from "@/lib/companion"
import { useT } from "@/lib/i18n"

export function CompanionGuideLink() {
  const t = useT()
  return (
    <Button asChild variant="outline" size="sm">
      <a href={COMPANION_GUIDE_URL} target="_blank" rel="noreferrer">
        <ExternalLink />
        {t("companion.installGuide")}
      </a>
    </Button>
  )
}
