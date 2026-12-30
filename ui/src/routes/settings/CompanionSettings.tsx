import { AlertTriangle, CheckCircle2 } from "lucide-react"
import { CompanionGuideLink } from "@/components/CompanionGuideLink"
import {
  ApiError,
  type CompanionFeature,
  type CompanionFeatureState,
  type CompanionService,
  type CompanionStatus,
} from "@/lib/api"
import { companionMissing, useCompanionNotice } from "@/lib/companion"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import { useCompanion, useCompanionUpdate } from "@/lib/integration-queries"
import { useSeerrStatus } from "@/lib/seerr-queries"
import { useStatus } from "@/lib/session-queries"
import { PageTitle, Section, SettingsError, SettingsLoading, SettingsRow, SignInRequired } from "./shared"

const COMPANION_SERVICES: ReadonlyArray<{
  id: CompanionService
  nameKey: TranslationKey
  descriptionKey: TranslationKey
}> = [
  { id: "seerr", nameKey: "settings.companion.service.seerr.name", descriptionKey: "settings.companion.service.seerr.description" },
  { id: "sonarr", nameKey: "settings.companion.service.sonarr.name", descriptionKey: "settings.companion.service.sonarr.description" },
  { id: "radarr", nameKey: "settings.companion.service.radarr.name", descriptionKey: "settings.companion.service.radarr.description" },
  { id: "mdblist", nameKey: "settings.companion.service.mdblist.name", descriptionKey: "settings.companion.service.mdblist.description" },
  { id: "tmdb", nameKey: "settings.companion.service.tmdb.name", descriptionKey: "settings.companion.service.tmdb.description" },
]

const FEATURE_NAMES: Record<CompanionFeature, TranslationKey> = {
  calendar: "settings.companion.feature.calendar.name",
  "living-library-v1": "settings.companion.feature.livingLibrary.name",
  "living-series-statuses-v1": "settings.companion.feature.seriesStatus.name",
  seerr: "settings.companion.feature.discover.name",
  "seerr-person-discovery": "settings.companion.feature.castDiscovery.name",
  "seerr-discovery-v2": "settings.companion.feature.discoverFilters.name",
  "seerr-discovery-v4": "settings.companion.feature.decades.name",
  "seerr-discovery-v5": "settings.companion.feature.studioNetwork.name",
  "seerr-discovery-v6": "settings.companion.feature.recommendations.name",
  "seerr-request-profiles": "settings.companion.feature.requestProfiles.name",
  "seerr-future-seasons-v1": "settings.companion.feature.futureSeasons.name",
  "ratings-v1": "settings.companion.feature.ratings.name",
  "collection-experience-v1": "settings.companion.feature.collections.name",
  "franchise-memberships-v1": "settings.companion.feature.franchises.name",
}
const FEATURE_ORDER = Object.keys(FEATURE_NAMES)

function StatusBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className="settings-status" data-status={ok ? "verified" : "unverified"}>
      {ok ? <CheckCircle2 /> : <AlertTriangle />}
      {label}
    </span>
  )
}

function Availability({ available }: { available: boolean }) {
  const { t } = useI18n()
  return (
    <StatusBadge
      ok={available}
      label={available ? t("settings.companion.availability.available") : t("settings.companion.availability.unavailable")}
    />
  )
}

function FeatureBadge({ state }: { state: CompanionFeatureState }) {
  const { t, locale } = useI18n()
  if (state.kind === "available") return <Availability available />
  if (state.kind === "needsCompanion") {
    return <StatusBadge ok={false} label={t("settings.companion.featureState.needsCompanion", { version: state.version })} />
  }
  if (state.kind === "notForAccount") {
    return <StatusBadge ok={false} label={t("settings.companion.featureState.notForAccount")} />
  }
  const names = new Map<string, string>(COMPANION_SERVICES.map((service) => [service.id, t(service.nameKey)]))
  const either = new Intl.ListFormat(locale, { type: "disjunction" })
  const services = new Intl.ListFormat(locale).format(
    state.services.map((alternatives) => either.format(alternatives.map((service) => names.get(service) ?? service))),
  )
  return <StatusBadge ok={false} label={t("settings.companion.featureState.needsService", { services })} />
}

function VersionRow({ companion, administrator }: { companion: CompanionStatus; administrator: boolean }) {
  const { t } = useI18n()
  const notice = useCompanionNotice()
  const { data: update } = useCompanionUpdate(companion.info?.pluginVersion)
  return (
    <SettingsRow
      title={t("settings.companion.version.title", { version: companion.info?.pluginVersion ?? "" })}
      description={notice ?? (companion.newerThanApp ? t("settings.companion.version.newerThanApp") : undefined)}
    >
      {notice && administrator && <CompanionGuideLink />}
      {!notice && update?.state === "current" && <StatusBadge ok label={t("settings.companion.version.upToDate")} />}
    </SettingsRow>
  )
}

export function CompanionIntegration() {
  const { t } = useI18n()
  const statusQuery = useStatus()
  const companionQuery = useCompanion()
  const { data: status } = statusQuery
  const { data: companion } = companionQuery
  const companionSeerr = Boolean(companion?.compatible && companion.info?.services.seerr)
  const seerrQuery = useSeerrStatus(companionSeerr)
  if (statusQuery.error && !status) return <SettingsError query={statusQuery} />
  if (statusQuery.isPending) return <SettingsLoading />
  if (!status?.authenticated) return <SignInRequired name={t("settings.nav.item.companion")} />
  if (companionQuery.error && !companion) return <SettingsError query={companionQuery} />
  if (!companion) return <SettingsLoading />

  const features = companion.features.toSorted(
    (left, right) => FEATURE_ORDER.indexOf(left.feature) - FEATURE_ORDER.indexOf(right.feature),
  )
  const seerrMapping = () => {
    if (seerrQuery.data?.mapped) {
      return seerrQuery.data.user?.name
        ? t("settings.companion.seerrMapping.mappedAs", { name: seerrQuery.data.user.name })
        : t("settings.companion.seerrMapping.mapped")
    }
    if (seerrQuery.error instanceof ApiError && seerrQuery.error.status === 409 && !seerrQuery.error.accountChanged) {
      return t("settings.companion.seerrMapping.notImported")
    }
    if (seerrQuery.error) return t("settings.companion.seerrMapping.error")
    return t("settings.companion.seerrMapping.checking")
  }

  return (
    <div className="settings-page">
      <PageTitle title={t("settings.nav.item.companion")} />
      <Section
        title={t("settings.companion.plugin.title")}
        description={t("settings.companion.plugin.description")}
      >
        {companion.available ? (
          <VersionRow companion={companion} administrator={status.administrator} />
        ) : (
          <SettingsRow
            title={t("settings.companion.plugin.connectionTitle")}
            description={companion.serverTooOld
              ? t("settings.companion.plugin.serverTooOld", {
                minimum: companion.serverTooOld.minimum,
                version: companion.serverTooOld.version,
              })
              : companion.error ?? t("settings.companion.plugin.notFound")}
          >
            <Availability available={false} />
          </SettingsRow>
        )}
        {companionMissing(companion) && (
          <SettingsRow
            title={t("settings.companion.install.title")}
            description={status.administrator
              ? t("settings.companion.install.adminDescription")
              : t("settings.companion.install.userDescription")}
          >
            <CompanionGuideLink />
          </SettingsRow>
        )}
      </Section>
      {companion.compatible && (
        <Section title={t("settings.companion.features.title")}>
          {features.map(({ feature, state }) => (
            <SettingsRow key={feature} title={t(FEATURE_NAMES[feature])}>
              <FeatureBadge state={state} />
            </SettingsRow>
          ))}
        </Section>
      )}
      {(companion.compatible || !companion.available) && (
        <Section title={t("settings.companion.services.title")}>
          {COMPANION_SERVICES.map((service) => {
            const available = Boolean(companion.info?.services[service.id])
            const baseDescription = t(service.descriptionKey)
            const description = service.id === "seerr" && available
              ? baseDescription + seerrMapping()
              : baseDescription
            return (
              <SettingsRow key={service.id} title={t(service.nameKey)} description={description}>
                <Availability available={available} />
              </SettingsRow>
            )
          })}
        </Section>
      )}
    </div>
  )
}
