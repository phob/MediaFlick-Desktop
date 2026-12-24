import { AlertTriangle } from "lucide-react"
import type { ReactNode } from "react"
import { useT } from "@/lib/i18n"
import { cn } from "@/lib/utils"

export function PageHeader({
  eyebrow,
  title,
  actions,
  contentClassName,
}: {
  eyebrow: string
  title: string
  actions?: ReactNode
  contentClassName?: string
}) {
  return (
    <header className="page-header shrink-0 px-6 pt-10 pb-6 sm:px-10 lg:px-14">
      <div className={cn("flex flex-wrap items-end justify-between gap-6", contentClassName)}>
        <div className="flex max-w-3xl flex-col gap-3">
          <p className="flex items-center gap-2 text-xs font-semibold tracking-[0.18em] text-foreground/65 uppercase">
            <span className="size-1.5 rounded-full bg-primary" aria-hidden />
            {eyebrow}
          </p>
          <h1 className="text-3xl leading-none font-black tracking-[-0.035em] text-balance sm:text-4xl">
            {title}
          </h1>
        </div>
        {actions}
      </div>
    </header>
  )
}

export function PageEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="cinematic-empty-state flex min-h-64 flex-col items-center justify-center gap-4 rounded-2xl border border-hairline bg-card/35 px-6 py-12 text-center">
      <div className="grid size-14 place-items-center rounded-full bg-field text-muted-foreground">
        {icon}
      </div>
      <div className="max-w-md space-y-1.5">
        <h2 className="text-lg font-semibold">{title}</h2>
        {description && <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      {action}
    </div>
  )
}

export function PageErrorState({
  title,
  description,
  action,
}: {
  title?: string
  description: string
  action?: ReactNode
}) {
  const t = useT()
  const heading = title ?? t("page.defaultErrorTitle")
  return (
    <div role="alert" className="cinematic-empty-state flex min-h-64 flex-col items-center justify-center gap-4 rounded-2xl border border-destructive/20 bg-card/35 px-6 py-12 text-center">
      <div className="grid size-14 place-items-center rounded-full bg-destructive/10 text-destructive">
        <AlertTriangle className="size-6" aria-hidden />
      </div>
      <div className="max-w-md space-y-1.5">
        <h2 className="text-lg font-semibold">{heading}</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>
      </div>
      {action}
    </div>
  )
}
