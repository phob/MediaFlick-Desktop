// Generated from companion/features.json by `just companion-features`. Do not edit.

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
