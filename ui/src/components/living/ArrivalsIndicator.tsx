import { AlertTriangle, Download } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router-dom"
import { ArrivalProgress } from "@/components/living/ArrivalProgress"
import { Badge } from "@/components/ui/badge"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Pressable } from "@/components/ui/pressable"
import type { LivingArrival } from "@/lib/api"
import { arrivalNeedsAttention, arrivalPath, arrivalSummary, arrivalTitle } from "@/lib/living-library"
import { useCompanionCapabilities } from "@/lib/companion"
import { useLivingArrivals } from "@/lib/living-queries"
import { useUnwatchedSpoilerProtection } from "@/lib/viewing"
import { cn } from "@/lib/utils"

function ArrivalRow({ arrival, discover, onOpen }: { arrival: LivingArrival; discover: boolean; onOpen: () => void }) {
  const protecting = useUnwatchedSpoilerProtection()
  const path = arrivalPath(arrival, discover)
  const title = arrivalTitle(arrival)
  const summary = arrivalSummary(arrival)
  const attention = arrivalNeedsAttention(arrival)
  const body = (
    <>
      <span className="flex min-w-0 items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{title}</span>
        {arrival.quality && <Badge variant="outline" className="data-label shrink-0">{arrival.quality}</Badge>}
      </span>
      {arrival.kind === "episode" && !protecting && arrival.title !== title && (
        <span className="truncate text-xs text-muted-foreground">{arrival.title}</span>
      )}
      <span className={cn("data-value", attention ? "text-warning" : "text-muted-foreground")}>{summary}</span>
      <ArrivalProgress progress={arrival.status === "importing" ? null : arrival.progress} label={`${title}: ${summary}`} attention={attention} />
    </>
  )
  return (
    <li>
      {path ? (
        <Link
          to={path}
          aria-label={`${title}, ${summary}`}
          onClick={onOpen}
          className="flex flex-col gap-1.5 rounded-md px-3 py-2.5 outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          {body}
        </Link>
      ) : (
        <div className="flex flex-col gap-1.5 px-3 py-2.5">{body}</div>
      )}
    </li>
  )
}

export function ArrivalsIndicator() {
  const arrivals = useLivingArrivals()
  const [open, setOpen] = useState(false)
  const discover = useCompanionCapabilities().has("seerr")
  const items = arrivals.data?.available ? arrivals.data.items : null
  if (!items?.length) return null
  const attention = items.filter(arrivalNeedsAttention).length
  const sources = arrivals.data?.sources
  const truncated = sources ? Object.values(sources).some((source) => source.truncated) : false
  const label = `Downloading · ${items.length}`
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Pressable
          aria-label={attention ? `${label}, ${attention} need attention` : label}
          data-attention={attention > 0 || undefined}
          className="flex h-8 w-full min-w-0 items-center gap-2 rounded-md border border-primary/25 bg-primary/5 px-2 text-xs font-medium text-sidebar-foreground outline-none transition-colors hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring data-[attention]:border-warning/40 group-data-[collapsible=icon]:w-8 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
        >
          <Download className="size-4 shrink-0 text-primary" aria-hidden />
          <span className="truncate group-data-[collapsible=icon]:hidden">{label}</span>
          {attention > 0 && <AlertTriangle className="ml-auto size-3.5 shrink-0 text-warning group-data-[collapsible=icon]:hidden" aria-hidden />}
        </Pressable>
      </PopoverTrigger>
      <PopoverContent side="right" align="end" className="w-80 p-1">
        <p className="data-label px-3 pt-2 pb-1 text-muted-foreground">Live arrivals</p>
        <ul aria-label="Live arrivals" className="flex max-h-96 flex-col overflow-y-auto">
          {items.map((arrival) => <ArrivalRow key={arrival.id} arrival={arrival} discover={discover} onOpen={() => setOpen(false)} />)}
        </ul>
        {truncated && (
          <p className="px-3 pt-1 pb-2 text-xs text-muted-foreground">More downloads are queued than this list shows.</p>
        )}
      </PopoverContent>
    </Popover>
  )
}
