import { Clock } from "lucide-react"
import { useSyncExternalStore } from "react"
import { ticksToMs } from "@/lib/api"
import { formatClockTime } from "@/lib/format"
import { useI18n } from "@/lib/i18n"

function everySecond(onTick: () => void) {
  const timer = window.setInterval(onTick, 1_000)
  return () => window.clearInterval(timer)
}

export function EndTime({ remainingTicks }: { remainingTicks: number }) {
  const { t, locale } = useI18n()
  const endMinute = useSyncExternalStore(
    everySecond,
    () => Math.floor((Date.now() + ticksToMs(remainingTicks)) / 60_000),
  )
  const end = new Date(endMinute * 60_000)
  const time = formatClockTime(end, locale)
  const label = t("detail.endsAt", { time })

  return (
    <time
      dateTime={end.toISOString()}
      title={label}
      aria-label={label}
      className="data-value flex items-center gap-1.5 font-semibold whitespace-nowrap text-foreground"
    >
      <Clock className="size-3.5 text-muted-foreground" aria-hidden />
      {time}
    </time>
  )
}
