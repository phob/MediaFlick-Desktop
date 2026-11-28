import { cn } from "@/lib/utils"

export function ArrivalProgress({
  progress,
  label,
  attention = false,
  className,
}: {
  progress: number | null
  label: string
  attention?: boolean
  className?: string
}) {
  const percent = progress === null ? null : Math.round(Math.min(1, Math.max(0, progress)) * 100)
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={percent === null ? undefined : 0}
      aria-valuemax={percent === null ? undefined : 100}
      aria-valuenow={percent ?? undefined}
      className={cn("h-1 w-full overflow-hidden rounded-full bg-muted", className)}
    >
      <div
        className={cn("h-full rounded-full transition-[width] duration-500", attention ? "bg-warning" : "bg-primary")}
        style={{ width: `${percent ?? 100}%` }}
      />
    </div>
  )
}
