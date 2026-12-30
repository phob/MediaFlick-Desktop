import {
  ArrowLeft,
  Captions,
  House,
  Layers,
  Link,
  Monitor,
  Palette,
  Play,
  Plug,
  SlidersHorizontal,
  Sparkles,
  type LucideIcon,
} from "lucide-react"
import { Fragment } from "react"
import { Link as RouterLink, Navigate, Route, Routes, useLocation } from "react-router-dom"
import { useCompanionNotice } from "@/lib/companion"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import { accountKey, useStatus } from "@/lib/session-queries"
import { Appearance } from "./settings/AppearanceSettings"
import AudioSubtitlesSettings from "./settings/AudioSubtitlesSettings"
import AiSettings from "./settings/AiSettings"
import CollectionSettingsPage from "./settings/CollectionSettings"
import { CompanionIntegration } from "./settings/CompanionSettings"
import GeneralSettings from "./settings/GeneralSettings"
import HomeSettings from "./settings/HomeSettings"
import LetterboxdSettings from "./settings/LetterboxdSettings"
import PlaybackSettings from "./settings/PlaybackSettings"
import PlayerSettings from "./settings/PlayerSettings"

type SettingsPage = {
  to: string
  titleKey: TranslationKey
  icon: LucideIcon
  groupKey?: TranslationKey
  signedIn?: boolean
}

const COMPANION_PAGE = "/settings/integrations/companion"

const NAVIGATION: SettingsPage[] = [
  { to: "/settings/playback", titleKey: "settings.nav.item.playback", icon: Play, groupKey: "settings.nav.group.watching" },
  { to: "/settings/audio-subtitles", titleKey: "settings.nav.item.audioSubtitles", icon: Captions, groupKey: "settings.nav.group.watching" },
  { to: "/settings/player", titleKey: "settings.nav.item.player", icon: SlidersHorizontal, groupKey: "settings.nav.group.watching" },
  { to: "/settings/appearance", titleKey: "settings.nav.item.appearance", icon: Palette, groupKey: "settings.nav.group.interface" },
  { to: "/settings/home", titleKey: "sidebar.nav.home", icon: House, signedIn: true, groupKey: "settings.nav.group.interface" },
  { to: "/settings/collections", titleKey: "settings.nav.item.collections", icon: Layers, signedIn: true, groupKey: "settings.nav.group.interface" },
  {
    to: COMPANION_PAGE,
    titleKey: "settings.nav.item.companion",
    icon: Plug,
    signedIn: true,
    groupKey: "settings.nav.group.integrations",
  },
  { to: "/settings/integrations/letterboxd", titleKey: "settings.nav.item.letterboxd", icon: Link, signedIn: true, groupKey: "settings.nav.group.integrations" },
  { to: "/settings/integrations/ai", titleKey: "settings.nav.item.ai", icon: Sparkles, signedIn: true, groupKey: "settings.nav.group.integrations" },
  { to: "/settings/general", titleKey: "settings.nav.item.general", icon: Monitor, groupKey: "settings.nav.group.app" },
]

function SettingsNavigation() {
  const { t } = useI18n()
  const location = useLocation()
  const { data: status } = useStatus()
  const companionNotice = useCompanionNotice()
  return (
    <nav className="settings-navigation" aria-label={t("settings.nav.ariaLabel")}>
      {status && !status.authenticated && (
        <RouterLink to="/" className="mb-3">
          <ArrowLeft />
          <span>{t("settings.nav.backToSignIn")}</span>
        </RouterLink>
      )}
      <span className="settings-nav-label">{t("sidebar.nav.settings")}</span>
      {NAVIGATION.map((item, index) => {
        const active = location.pathname === item.to || location.pathname.startsWith(`${item.to}/`)
        const notice = item.to === COMPANION_PAGE ? companionNotice : null
        const previousGroup = NAVIGATION[index - 1]?.groupKey
        return (
          <Fragment key={item.to}>
            {item.groupKey && item.groupKey !== previousGroup && <span className="settings-nav-group">{t(item.groupKey)}</span>}
            <RouterLink
              to={item.to}
              data-active={active}
              aria-disabled={item.signedIn && !status?.authenticated}
              aria-description={notice ?? undefined}
            >
              <item.icon />
              <span>{t(item.titleKey)}</span>
              {notice && <i className="settings-nav-dot" />}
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
          <Route index element={<Navigate to="/settings/playback" replace />} />
          <Route path="playback" element={<PlaybackSettings />} />
          <Route path="audio-subtitles" element={<AudioSubtitlesSettings />} />
          <Route path="player" element={<PlayerSettings />} />
          <Route path="appearance" element={<Appearance />} />
          <Route path="home" element={<HomeSettings key={account} />} />
          <Route path="collections" element={<CollectionSettingsPage key={account} />} />
          <Route path="integrations/companion" element={<CompanionIntegration key={account} />} />
          <Route path="integrations/ai" element={<AiSettings key={account} />} />
          <Route path="integrations/claude" element={<Navigate to="/settings/integrations/ai" replace />} />
          <Route path="integrations/letterboxd" element={<LetterboxdSettings key={account} />} />
          <Route path="general" element={<GeneralSettings />} />
          <Route path="client/player" element={<Navigate to="/settings/player" replace />} />
          <Route path="client/playback" element={<Navigate to="/settings/playback" replace />} />
          <Route path="client/application" element={<Navigate to="/settings/general" replace />} />
          <Route path="viewing" element={<Navigate to="/settings/playback" replace />} />
          <Route path="*" element={<Navigate to="/settings" replace />} />
        </Routes>
      </main>
    </div>
  )
}
