// Generated from companion/features.json by `just companion-features`. Do not edit.

use super::status::ListedFeature;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize, ts_rs::TS)]
pub enum CompanionFeature {
    #[serde(rename = "collection-experience-v1")]
    CollectionExperienceV1,
    #[serde(rename = "franchise-memberships-v1")]
    FranchiseMembershipsV1,
    #[serde(rename = "calendar")]
    Calendar,
    #[serde(rename = "living-library-v1")]
    LivingLibraryV1,
    #[serde(rename = "living-series-statuses-v1")]
    LivingSeriesStatusesV1,
    #[serde(rename = "seerr")]
    Seerr,
    #[serde(rename = "seerr-person-discovery")]
    SeerrPersonDiscovery,
    #[serde(rename = "seerr-discovery-v2")]
    SeerrDiscoveryV2,
    #[serde(rename = "seerr-discovery-v4")]
    SeerrDiscoveryV4,
    #[serde(rename = "seerr-discovery-v5")]
    SeerrDiscoveryV5,
    #[serde(rename = "seerr-discovery-v6")]
    SeerrDiscoveryV6,
    #[serde(rename = "seerr-request-profiles")]
    SeerrRequestProfiles,
    #[serde(rename = "seerr-future-seasons-v1")]
    SeerrFutureSeasonsV1,
    #[serde(rename = "ratings-v1")]
    RatingsV1,
}

pub const MINIMUM_COMPANION: &str = "0.2.3";

pub const FEATURES: &[ListedFeature] = &[
    ListedFeature {
        feature: CompanionFeature::CollectionExperienceV1,
        since: "0.2.2",
        needs: &[&["mdblist", "tmdb"]],
        per_account: false,
    },
    ListedFeature {
        feature: CompanionFeature::FranchiseMembershipsV1,
        since: "0.2.2",
        needs: &[&["tmdb"]],
        per_account: false,
    },
    ListedFeature {
        feature: CompanionFeature::Calendar,
        since: "0.2.2",
        needs: &[&["sonarr", "radarr"]],
        per_account: false,
    },
    ListedFeature {
        feature: CompanionFeature::LivingLibraryV1,
        since: "0.2.3",
        needs: &[&["sonarr", "radarr"]],
        per_account: true,
    },
    ListedFeature {
        feature: CompanionFeature::LivingSeriesStatusesV1,
        since: "0.3.0",
        needs: &[&["sonarr"]],
        per_account: true,
    },
    ListedFeature {
        feature: CompanionFeature::Seerr,
        since: "0.2.2",
        needs: &[&["seerr"]],
        per_account: false,
    },
    ListedFeature {
        feature: CompanionFeature::SeerrPersonDiscovery,
        since: "0.2.2",
        needs: &[&["seerr"]],
        per_account: false,
    },
    ListedFeature {
        feature: CompanionFeature::SeerrDiscoveryV2,
        since: "0.2.2",
        needs: &[&["seerr"]],
        per_account: false,
    },
    ListedFeature {
        feature: CompanionFeature::SeerrDiscoveryV4,
        since: "0.2.2",
        needs: &[&["seerr"]],
        per_account: false,
    },
    ListedFeature {
        feature: CompanionFeature::SeerrDiscoveryV5,
        since: "0.2.2",
        needs: &[&["seerr"]],
        per_account: false,
    },
    ListedFeature {
        feature: CompanionFeature::SeerrDiscoveryV6,
        since: "0.3.0",
        needs: &[&["seerr"]],
        per_account: false,
    },
    ListedFeature {
        feature: CompanionFeature::SeerrRequestProfiles,
        since: "0.2.2",
        needs: &[&["seerr"]],
        per_account: false,
    },
    ListedFeature {
        feature: CompanionFeature::SeerrFutureSeasonsV1,
        since: "0.3.0",
        needs: &[&["seerr"], &["sonarr"]],
        per_account: false,
    },
    ListedFeature {
        feature: CompanionFeature::RatingsV1,
        since: "0.2.2",
        needs: &[&["mdblist"]],
        per_account: false,
    },
];
