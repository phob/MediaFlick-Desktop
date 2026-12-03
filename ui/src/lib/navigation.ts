import { defaultTranslator, type Translator } from "./i18n/translate.ts"
import { isJsonObject, jsonString, type JsonValue } from "./json.ts"
import { libraryIdFromPath, libraryPath } from "./libraries.ts"
import type { AnyItemDetail } from "./api/types/catalog.ts"
import type { Library } from "./api/types/libraries.ts"

const NESTED_SIDEBAR_ROUTES = new Set(["/discover", "/settings"])

export function isSidebarRouteActive(target: string, pathname: string) {
  return pathname === target
    || (NESTED_SIDEBAR_ROUTES.has(target) && pathname.startsWith(`${target}/`))
}

export function librarySearchFromLocation(pathname: string, search: string) {
  return pathname === "/library"
    ? new URLSearchParams(search).get("search") ?? ""
    : ""
}

export interface DetailNavigationState {
  from: string
  label: string
}

function backToLibrary(id: string, libraries: readonly Library[], i18n: Translator) {
  const name = libraries.find((library) => library.id === id)?.name
  return name ? i18n.t("navigation.backToNamed", { name }) : i18n.t("navigation.backToLibrary")
}

export function defaultDetailNavigationState(
  item: AnyItemDetail,
  libraries: readonly Library[],
  i18n: Translator = defaultTranslator,
): DetailNavigationState {
  if (item.layout !== "title" || !item.libraryId) return { from: "/", label: i18n.t("navigation.backToHome") }
  return { from: libraryPath(item.libraryId), label: backToLibrary(item.libraryId, libraries, i18n) }
}

type LocationLike = {
  pathname: string
  search?: string
  state?: JsonValue
}

export function detailNavigationState(
  location: LocationLike,
  libraries: readonly Library[] = [],
  i18n: Translator = defaultTranslator,
): DetailNavigationState {
  const inherited = readDetailNavigationState(location.state)
  if (location.pathname.startsWith("/item/") && inherited) return inherited

  const from = `${location.pathname}${location.search ?? ""}`
  const libraryId = libraryIdFromPath(location.pathname)
  if (libraryId !== null) return { from, label: backToLibrary(libraryId, libraries, i18n) }
  const label = location.pathname === "/"
    ? i18n.t("navigation.backToHome")
    : location.pathname === "/library"
      ? i18n.t("navigation.backToLibrary")
      : location.pathname.startsWith("/discover")
        ? i18n.t("navigation.backToDiscovery")
        : location.pathname === "/calendar"
          ? i18n.t("navigation.backToReleases")
          : location.pathname === "/requests"
            ? i18n.t("navigation.backToRequests")
            : i18n.t("navigation.back")
  return { from, label }
}

export function readDetailNavigationState(value: JsonValue | undefined): DetailNavigationState | null {
  if (!isJsonObject(value)) return null
  const from = jsonString(value.from)
  const label = jsonString(value.label)
  if (
    !from
    || !from.startsWith("/")
    || from.startsWith("//")
    || !label?.trim()
  ) return null
  return { from, label }
}
