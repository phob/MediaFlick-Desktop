import { RefreshCw } from "lucide-react"
import type { ReactNode } from "react"
import { Link as RouterLink } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useI18n } from "@/lib/i18n"

export function SettingsRow({
  title,
  description,
  controlId,
  children,
}: {
  title: string
  description?: string
  controlId?: string
  children: ReactNode
}) {
  return (
    <div className="settings-row">
      <div className="min-w-0">
        <h3 className="font-medium">{controlId ? <Label htmlFor={controlId}>{title}</Label> : title}</h3>
        {description && (
          <p id={controlId ? `${controlId}-help` : undefined} className="mt-1 text-sm text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      <div className="settings-control">{children}</div>
    </div>
  )
}

export function RecoveryNotice({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-md border border-warning/30 bg-warning/10 p-3 text-sm text-warning-foreground" role="status">
      {children}
    </p>
  )
}

export type SelectOption<Value extends string> = {
  value: Value
  label: string
  disabled?: boolean
}

export function SelectField<const Value extends string>({
  value,
  onValueChange,
  options,
  label,
  id,
  disabled,
  placeholder,
  "aria-describedby": descriptionId,
  "aria-invalid": invalid,
}: {
  id?: string
  "aria-describedby"?: string
  "aria-invalid"?: boolean
  value: Value | ""
  onValueChange: (value: Value) => void
  options: readonly SelectOption<Value>[]
  label: string
  disabled?: boolean
  placeholder?: string
}) {
  const selectOption = (candidate: string) => {
    const selected = options.find((option) => option.value === candidate)?.value
    if (selected !== undefined) onValueChange(selected)
  }
  return (
    <Select value={value} onValueChange={selectOption} disabled={disabled}>
      <SelectTrigger
        id={id}
        aria-label={label}
        aria-describedby={descriptionId}
        aria-invalid={invalid}
        className="w-64 max-w-full h-auto min-h-9 whitespace-normal [&_[data-slot=select-value]]:line-clamp-none"
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">{children}</CardContent>
    </Card>
  )
}

export function PendingRow({ title, note, action }: { title: string; note: string; action: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border p-3">
      <div className="min-w-0">
        <p className="break-all">{title}</p>
        <p className="text-sm text-muted-foreground">{note}</p>
      </div>
      {action}
    </div>
  )
}

export function PageTitle({ title }: { title: string }) {
  return (
    <header className="settings-page-title">
      <h1>{title}</h1>
    </header>
  )
}

export function SettingsLoading() {
  const { t } = useI18n()
  return (
    <div className="settings-page text-sm text-muted-foreground" role="status">
      {t("settings.shared.loading")}
    </div>
  )
}

export function SettingsError({
  title,
  error,
  onRetry,
}: {
  title?: string
  error: Error
  onRetry: () => void
}) {
  const { t } = useI18n()
  return (
    <div className="settings-page">
      <PageTitle title={title ?? t("settings.shared.errorTitle")} />
      <Section title={t("settings.shared.errorHeading")} description={error.message}>
        <Button variant="outline" onClick={onRetry}>
          <RefreshCw /> {t("common.tryAgain")}
        </Button>
      </Section>
    </div>
  )
}

export function SignInRequired({ name }: { name: string }) {
  const { t } = useI18n()
  return (
    <div className="settings-page">
      <PageTitle title={name} />
      <Section title={t("settings.shared.signInTitle")} description={t("settings.shared.signInDescription", { name })}>
        <Button asChild>
          <RouterLink to="/">{t("settings.shared.goToSignIn")}</RouterLink>
        </Button>
      </Section>
    </div>
  )
}
