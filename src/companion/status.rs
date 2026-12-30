use std::cmp::Ordering;
use std::collections::BTreeMap;

use serde::de::IntoDeserializer;
use serde::de::value::{self, StrDeserializer};
use serde::{Deserialize, Serialize};

use super::features::{CompanionFeature, FEATURES, MINIMUM_COMPANION};
use crate::jellyfin::version::ServerTooOld;
use crate::maintenance::updater::version_order;

pub(super) const MIN_API_VERSION: i64 = 1;
pub(super) const MAX_API_VERSION: i64 = 1;

pub struct ListedFeature {
    pub feature: CompanionFeature,
    pub since: &'static str,
    pub needs: &'static [&'static [&'static str]],
    pub per_account: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct ReportedInfo {
    plugin_version: String,
    api_version: i64,
    capabilities: Vec<String>,
    services: BTreeMap<String, bool>,
    living_library_restricted: bool,
}

#[derive(Debug, Clone, Default, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct CompanionInfo {
    pub plugin_version: String,
    pub api_version: i64,
    pub capabilities: Vec<CompanionFeature>,
    pub services: BTreeMap<String, bool>,
    pub living_library_restricted: bool,
    #[serde(skip)]
    pub offers_unknown_features: bool,
}

impl From<ReportedInfo> for CompanionInfo {
    fn from(reported: ReportedInfo) -> Self {
        let capabilities: Vec<_> = reported
            .capabilities
            .iter()
            .filter_map(|id| {
                let id: StrDeserializer<'_, value::Error> = id.as_str().into_deserializer();
                CompanionFeature::deserialize(id).ok()
            })
            .collect();
        Self {
            plugin_version: reported.plugin_version,
            api_version: reported.api_version,
            offers_unknown_features: capabilities.len() < reported.capabilities.len(),
            capabilities,
            services: reported.services,
            living_library_restricted: reported.living_library_restricted,
        }
    }
}

impl CompanionInfo {
    pub fn is_compatible(&self) -> bool {
        !self.is_too_old() && (MIN_API_VERSION..=MAX_API_VERSION).contains(&self.api_version)
    }

    pub fn supports(&self, feature: CompanionFeature) -> bool {
        self.is_compatible()
            && self.capabilities.contains(&feature)
            && !self.is_withheld_from_account(feature)
    }

    fn is_withheld_from_account(&self, feature: CompanionFeature) -> bool {
        self.living_library_restricted
            && (feature == CompanionFeature::Calendar
                || FEATURES
                    .iter()
                    .any(|listed| listed.feature == feature && listed.per_account))
    }

    pub(super) fn is_too_old(&self) -> bool {
        self.is_older_than(MINIMUM_COMPANION)
    }

    fn is_newer_than_app(&self) -> bool {
        self.offers_unknown_features || self.api_version > MAX_API_VERSION
    }

    fn is_older_than(&self, version: &str) -> bool {
        version_order(&self.plugin_version, version).is_lt()
    }

    fn feature_status(&self, listed: &ListedFeature) -> FeatureStatus {
        let version = std::cmp::max_by(listed.since, MINIMUM_COMPANION, |left, right| {
            version_order(left, right)
        });
        let offered = self.supports(listed.feature);
        let missing: Vec<Vec<_>> = listed
            .needs
            .iter()
            .filter(|either| !either.iter().any(|service| self.has_service(service)))
            .map(|either| either.to_vec())
            .collect();
        let state = if !offered && self.is_older_than(version) {
            FeatureState::NeedsCompanion { version }
        } else if !missing.is_empty() {
            FeatureState::NeedsService { services: missing }
        } else if self.is_withheld_from_account(listed.feature) {
            FeatureState::NotForAccount
        } else if offered {
            FeatureState::Available
        } else {
            FeatureState::NeedsCompanion { version }
        };
        FeatureStatus {
            feature: listed.feature,
            state,
        }
    }

    fn has_service(&self, service: &str) -> bool {
        self.services.get(service).copied().unwrap_or(false)
    }

    fn feature_statuses(&self) -> Vec<FeatureStatus> {
        if self.api_version > MAX_API_VERSION {
            return Vec::new();
        }
        FEATURES
            .iter()
            .map(|listed| self.feature_status(listed))
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
pub struct FeatureStatus {
    pub feature: CompanionFeature,
    pub state: FeatureState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FeatureState {
    Available,
    NeedsCompanion { version: &'static str },
    NeedsService { services: Vec<Vec<&'static str>> },
    NotForAccount,
}

#[derive(Debug, Clone, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct CompanionStatus {
    pub available: bool,
    pub compatible: bool,
    pub too_old: bool,
    pub newer_than_app: bool,
    pub checked: bool,
    pub info: Option<CompanionInfo>,
    pub features: Vec<FeatureStatus>,
    pub error: Option<String>,
    pub supported_api: SupportedApi,
    pub server_too_old: Option<ServerTooOld>,
}

#[derive(Debug, Clone, Copy, Serialize, ts_rs::TS)]
pub struct SupportedApi {
    pub min: i64,
    pub max: i64,
}

impl CompanionStatus {
    pub(super) fn new(
        checked: bool,
        info: Option<CompanionInfo>,
        error: Option<String>,
        server_too_old: Option<ServerTooOld>,
    ) -> Self {
        let known = info.as_ref();
        Self {
            available: known.is_some(),
            compatible: known.is_some_and(CompanionInfo::is_compatible),
            too_old: known.is_some_and(CompanionInfo::is_too_old),
            newer_than_app: known.is_some_and(CompanionInfo::is_newer_than_app),
            features: known.map_or_else(Vec::new, CompanionInfo::feature_statuses),
            checked,
            info,
            error,
            supported_api: SupportedApi {
                min: MIN_API_VERSION,
                max: MAX_API_VERSION,
            },
            server_too_old,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum CompanionUpdate {
    Unknown,
    Current,
    Available { version: String },
}

impl CompanionUpdate {
    pub(super) fn from_newest(installed: &str, newest: Option<String>) -> Self {
        match newest {
            None => Self::Unknown,
            Some(version) if version_order(installed, &version) == Ordering::Less => {
                Self::Available { version }
            }
            Some(_) => Self::Current,
        }
    }
}

#[cfg(test)]
mod tests;
