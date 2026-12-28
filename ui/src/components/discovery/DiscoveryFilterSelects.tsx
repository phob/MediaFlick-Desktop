import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useI18n } from "@/lib/i18n"

export function FormatFilterSelect({
  value,
  onValueChange,
}: {
  value: string
  onValueChange: (value: string) => void
}) {
  const { t } = useI18n()
  return (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger className="h-10 min-w-32 border-edge bg-field">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{t("discover.format.all")}</SelectItem>
        <SelectItem value="movie">{t("browse.movies")}</SelectItem>
        <SelectItem value="tv">{t("browse.series")}</SelectItem>
      </SelectContent>
    </Select>
  )
}

export function MinScoreFilterSelect({
  value,
  onValueChange,
  triggerClassName = "h-10 min-w-32 border-edge bg-field",
}: {
  value: string
  onValueChange: (value: string) => void
  triggerClassName?: string
}) {
  const { t } = useI18n()
  return (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger className={triggerClassName}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="0">{t("discover.score.any")}</SelectItem>
        <SelectItem value="6">{t("discover.score.60")}</SelectItem>
        <SelectItem value="7">{t("discover.score.70")}</SelectItem>
        <SelectItem value="8">{t("discover.score.80")}</SelectItem>
      </SelectContent>
    </Select>
  )
}
