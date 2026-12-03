import { isRouteErrorResponse } from "react-router-dom"
import { defaultTranslator, type Translator } from "./i18n/translate.ts"

const MAX_SUMMARY_LENGTH = 240

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/([?&](?:api_key|apikey|token|access_token|password|secret)=)[^&#\s]+/gi, "$1[redacted]"],
  [/(\bauthorization\s*:\s*)(?:bearer\s+)?[^\s,;]+/gi, "$1[redacted]"],
  [/(\bbearer\s+)[^\s,;]+/gi, "$1[redacted]"],
  [
    /(\b(?:x-emby-token|x-mediabrowser-token|api_key|apikey|access_token|token|password|secret)\s*[:=]\s*)[^\s&,;]+/gi,
    "$1[redacted]",
  ],
]

function redactSummary(raw: string, fallback: string): string {
  const singleLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? ""
  if (!singleLine) return fallback
  let sanitized = singleLine
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement)
  }
  if (sanitized.length > MAX_SUMMARY_LENGTH) {
    return `${sanitized.slice(0, MAX_SUMMARY_LENGTH - 1)}…`
  }
  return sanitized
}

export function formatRootErrorSummary(error: unknown, i18n: Translator = defaultTranslator): string {
  const fallback = i18n.t("rootError.fallbackSummary")
  if (isRouteErrorResponse(error)) {
    const statusLine = [error.status, error.statusText].filter(Boolean).join(" ")
    return redactSummary(statusLine || fallback, fallback)
  }
  if (error instanceof Error) {
    return redactSummary(error.message || error.name, fallback)
  }
  if (typeof error === "string") {
    return redactSummary(error, fallback)
  }
  if (typeof error === "object" && error !== null && "status" in error && "statusText" in error) {
    const status = typeof error.status === "number" ? String(error.status) : ""
    const statusText = typeof error.statusText === "string" ? error.statusText : ""
    const statusLine = [status, statusText].filter(Boolean).join(" ")
    if (statusLine) return redactSummary(statusLine, fallback)
  }
  return fallback
}

export function reloadApp() {
  if (window.location.pathname !== "/" || window.location.search !== "" || window.location.hash !== "") {
    window.location.assign("/")
    return
  }
  window.location.reload()
}
