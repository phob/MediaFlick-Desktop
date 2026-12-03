import { defaultTranslator, type Translator } from "./i18n/translate.ts"

const APP_NAME = "MediaFlick"

export interface WindowTitleContext {
  authenticated: boolean
  itemTitle?: string | null
}

export function windowTitle(
  pathname: string,
  context: WindowTitleContext,
  i18n: Translator = defaultTranslator,
): string {
  if (pathname === "/") {
    const section = context.authenticated ? i18n.t("windowTitle.home") : i18n.t("windowTitle.signIn")
    return i18n.t("windowTitle.pattern", { section, appName: APP_NAME })
  }
  const section =
    pathname.startsWith("/settings") ? i18n.t("windowTitle.settings")
    : pathname.startsWith("/item/") ? null
    : pathname.startsWith("/library") ? i18n.t("windowTitle.library")
    : pathname.startsWith("/calendar") ? i18n.t("windowTitle.releases")
    : pathname.startsWith("/discover") ? i18n.t("windowTitle.discover")
    : pathname.startsWith("/requests") ? i18n.t("windowTitle.requests")
    : null
  if (section) return i18n.t("windowTitle.pattern", { section, appName: APP_NAME })
  return context.itemTitle
    ? i18n.t("windowTitle.pattern", { section: context.itemTitle, appName: APP_NAME })
    : APP_NAME
}
