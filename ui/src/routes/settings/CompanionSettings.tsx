import { AlertTriangle, CheckCircle2 } from "lucide-react"
import { CompanionGuideLink } from "@/components/CompanionGuideLink"
import { ApiError, type CompanionService } from "@/lib/api"
import { companionMissing } from "@/lib/companion"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import { useCompanion } from "@/lib/integration-queries"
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

const COMPANION_FEATURES: ReadonlyArray<{
  capability: string
  requires: string
  nameKey: TranslationKey
  descriptionKey: TranslationKey
}> = [
  {
    capability: "franchise-memberships-v1",
    requires: "collection-experience-v1",
    nameKey: "settings.companion.feature.franchises.name",
    descriptionKey: "settings.companion.feature.franchises.description",
  },
  {
    capability: "seerr-person-discovery",
    requires: "seerr",
    nameKey: "settings.companion.feature.castDiscovery.name",
    descriptionKey: "settings.companion.feature.castDiscovery.description",
  },
  {
    capability: "seerr-discovery-v4",
    requires: "seerr",
    nameKey: "settings.companion.feature.decades.name",
    descriptionKey: "settings.companion.feature.decades.description",
  },
  {
    capability: "seerr-discovery-v5",
    requires: "seerr",
    nameKey: "settings.companion.feature.studioNetwork.name",
    descriptionKey: "settings.companion.feature.studioNetwork.description",
  },
  {
    capability: "living-library-v1",
    requires: "calendar",
    nameKey: "settings.companion.feature.livingLibrary.name",
    descriptionKey: "settings.companion.feature.livingLibrary.description",
  },
  {
    capability: "seerr-request-profiles",
    requires: "seerr",
    nameKey: "settings.companion.feature.requestProfiles.name",
    descriptionKey: "settings.companion.feature.requestProfiles.description",
  },
]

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

function FeatureCompatibility({ compatible }: { compatible: boolean }) {
  const { t } = useI18n()
  return (
    <StatusBadge
      ok={compatible}
      label={compatible ? t("settings.companion.compatibility.compatible") : t("settings.companion.compatibility.missing")}
    />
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
  if (statusQuery.error && !status) {
    return (
      <SettingsError
        title={t("settings.companion.unavailable")}
        error={statusQuery.error}
        onRetry={() => void statusQuery.refetch()}
      />
    )
  }
  if (statusQuery.isPending) return <SettingsLoading />
  if (!status?.authenticated) return <SignInRequired name={t("settings.nav.item.companion")} />
  if (companionQuery.error && !companion) {
    return (
      <SettingsError
        title={t("settings.companion.unavailable")}
        error={companionQuery.error}
        onRetry={() => void companionQuery.refetch()}
      />
    )
  }
  if (!companion) return <SettingsLoading />

  const pluginDescription = companion.available
    ? t("settings.companion.plugin.responding")
    : companion.serverTooOld
      ? t("settings.companion.plugin.serverTooOld", {
          minimum: companion.serverTooOld.minimum,
          version: companion.serverTooOld.version,
        })
      : companion.error ?? t("settings.companion.plugin.notFound")
  const pluginAvailable = companion.available && companion.compatible
  const capabilities = companion.info?.capabilities ?? []
  const missingFeatures = pluginAvailable
    ? COMPANION_FEATURES.filter((feature) =>
      capabilities.includes(feature.requires)
        && !capabilities.includes(feature.capability)
        && !(feature.capability === "living-library-v1" && companion.info?.livingLibraryRestricted))
    : []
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
        <SettingsRow title={t("settings.companion.plugin.connectionTitle")} description={pluginDescription}>
          <Availability available={companion.available} />
        </SettingsRow>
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
      {companion.available && (
        <Section
          title={t("settings.companion.featureCompat.title")}
          description={t("settings.companion.featureCompat.description")}
        >
          {!companion.compatible && (
            <SettingsRow
              title={t("settings.companion.incompatibleVersion.title")}
              description={t("settings.companion.incompatibleVersion.description")}
            >
              <FeatureCompatibility compatible={false} />
            </SettingsRow>
          )}
          {missingFeatures.map((feature) => (
            <SettingsRow key={feature.capability} title={t(feature.nameKey)} description={t(feature.descriptionKey)}>
              <FeatureCompatibility compatible={false} />
            </SettingsRow>
          ))}
          {companion.compatible && missingFeatures.length === 0 && (
            <SettingsRow
              title={t("settings.companion.desktopFeatures.title")}
              description={t("settings.companion.desktopFeatures.description")}
            >
              <FeatureCompatibility compatible />
            </SettingsRow>
          )}
        </Section>
      )}
      <Section
        title={t("settings.companion.services.title")}
        description={t("settings.companion.services.description")}
      >
        {COMPANION_SERVICES.map((service) => {
          const available = Boolean(pluginAvailable && companion.info?.services[service.id])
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
    </div>
  )
}
