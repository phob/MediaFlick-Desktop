import { ExternalLink as ExternalLinkIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { ExternalLink, ExternalProvider } from "@/lib/api"
import { useI18n } from "@/lib/i18n"

export function ExternalLinksMenu({
  links,
  onSelect,
}: {
  links: readonly ExternalLink[]
  onSelect?: (provider: ExternalProvider) => void
}) {
  const { t } = useI18n()
  if (!links.length) return null

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="lg">
          <ExternalLinkIcon className="size-4" />
          {t("detail.externalLinks.moreInfo")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {links.map((link) =>
          link.kind === "url" ? (
            <DropdownMenuItem key={link.id} asChild>
              <a href={link.href} target="_blank" rel="noreferrer">
                <ExternalLinkIcon className="size-4" />
                {link.actionLabel ?? t("detail.externalLinks.viewOn", { label: link.label })}
              </a>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem key={link.id} onSelect={() => onSelect?.(link.id)}>
              <ExternalLinkIcon className="size-4" />
              {t("detail.externalLinks.viewOn", { label: link.label })}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
