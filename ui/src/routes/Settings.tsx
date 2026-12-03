import {
  ArrowLeft,
  House,
  Layers,
  Link,
  Monitor,
  Palette,
  Play,
  Plug,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react"
import { Fragment } from "react"
import { Link as RouterLink, Navigate, Route, Routes, useLocation } from "react-router-dom"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import { accountKey, useStatus } from "@/lib/session-queries"
import CollectionSettingsPage from "./settings/CollectionSettings"
import ApplicationSettings from "./settings/ApplicationSettings"
import { Appearance } from "./settings/AppearanceSettings"
import { CompanionIntegration } from "./settings/CompanionSettings"
import HomeSettings from "./settings/HomeSettings"
import LetterboxdSettings from "./settings/LetterboxdSettings"
import PlaybackSettings from "./settings/PlaybackSettings"
import PlayerSettings from "./settings/PlayerSettings"
import ViewingSettings from "./settings/ViewingSettings"

type SettingsPage = {
  to: string
  titleKey: TranslationKey
  icon: LucideIcon
  groupKey?: TranslationKey
  signedIn?: boolean
}

const NAVIGATION: SettingsPage[] = [
  { to: "/settings/client/player", titleKey: "settings.nav.item.player", icon: Play, groupKey: "settings.nav.group.client" },
  { to: "/settings/client/playback", titleKey: "settings.nav.item.playback", icon: SlidersHorizontal, groupKey: "settings.nav.group.client" },
  { to: "/settings/client/application", titleKey: "settings.nav.item.application", icon: Monitor, groupKey: "settings.nav.group.client" },
  { to: "/settings/viewing", titleKey: "settings.nav.item.viewing", icon: SlidersHorizontal, signedIn: true, groupKey: "settings.nav.group.account" },
  { to: "/settings/home", titleKey: "settings.nav.item.home", icon: House, signedIn: true, groupKey: "settings.nav.group.account" },
  { to: "/settings/appearance", titleKey: "settings.nav.item.appearance", icon: Palette, signedIn: true, groupKey: "settings.nav.group.account" },
  { to: "/settings/collections", titleKey: "settings.nav.item.collections", icon: Layers, signedIn: true, groupKey: "settings.nav.group.account" },
  {
    to: "/settings/integrations/companion",
    titleKey: "settings.nav.item.companion",
    icon: Plug,
    signedIn: true,
    groupKey: "settings.nav.group.integrations",
  },
  { to: "/settings/integrations/letterboxd", titleKey: "settings.nav.item.letterboxd", icon: Link, signedIn: true, groupKey: "settings.nav.group.integrations" },
]

function SettingsNavigation() {
  const { t } = useI18n()
  const location = useLocation()
  const { data: status } = useStatus()
  return (
    <nav className="settings-navigation" aria-label={t("settings.nav.ariaLabel")}>
      {status && !status.authenticated && (
        <RouterLink to="/" className="mb-3">
          <ArrowLeft />
          <span>{t("settings.nav.backToSignIn")}</span>
        </RouterLink>
      )}
      <span className="settings-nav-label">{t("settings.nav.heading")}</span>
      {NAVIGATION.map((item, index) => {
        const active = location.pathname.startsWith(item.to)
        const previousGroup = NAVIGATION[index - 1]?.groupKey
        return (
          <Fragment key={item.to}>
            {item.groupKey && item.groupKey !== previousGroup && <span className="settings-nav-group">{t(item.groupKey)}</span>}
            <RouterLink to={item.to} data-active={active} aria-disabled={item.signedIn && !status?.authenticated}>
              <item.icon />
              <span>{t(item.titleKey)}</span>
            </RouterLink>
          </Fragment>
        )
      })}
    </nav>
  )
}

export default function Settings() {
  const { data: status } = useStatus()
  const account = accountKey(status)
  return (
    <div className="settings-layout">
      <SettingsNavigation />
      <main className="settings-main">
        <Routes>
          <Route index element={<Navigate to="/settings/client/player" replace />} />
          <Route path="client/player" element={<PlayerSettings />} />
          <Route path="client/playback" element={<PlaybackSettings />} />
          <Route path="client/application" element={<ApplicationSettings />} />
          <Route path="viewing" element={<ViewingSettings key={account} />} />
          <Route path="home" element={<HomeSettings key={account} />} />
          <Route path="appearance" element={<Appearance key={account} />} />
          <Route path="collections" element={<CollectionSettingsPage key={account} />} />
          <Route path="integrations/companion" element={<CompanionIntegration key={account} />} />
          <Route path="integrations/letterboxd" element={<LetterboxdSettings key={account} />} />
          <Route path="*" element={<Navigate to="/settings" replace />} />
        </Routes>
      </main>
    </div>
  )
}
