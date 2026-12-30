use serde::Deserialize;

use super::{
    CompanionFeature, CompanionInfo, CompanionStatus, CompanionUpdate, FeatureState, ReportedInfo,
};

#[derive(Deserialize)]
struct Recording {
    advertised: Vec<Advertised>,
}

#[derive(Deserialize)]
struct Advertised {
    services: Vec<String>,
    restricted: bool,
    capabilities: Vec<String>,
}

const RELEASED_0_2_2: &str = include_str!("../../../companion/released/0.2.2.0.json");
const RELEASED_0_2_3: &str = include_str!("../../../companion/released/0.2.3.0.json");

fn released(
    version: &str,
    recording: &str,
    services: &[&str],
    restricted: bool,
) -> CompanionStatus {
    let recording: Recording = serde_json::from_str(recording).expect("recording");
    let row = recording
        .advertised
        .into_iter()
        .find(|row| row.services == services && row.restricted == restricted)
        .expect("a recorded row");
    let capabilities: Vec<_> = row.capabilities.iter().map(String::as_str).collect();
    status(version, 1, services, restricted, &capabilities)
}

fn status(
    version: &str,
    api: i64,
    services: &[&str],
    restricted: bool,
    capabilities: &[&str],
) -> CompanionStatus {
    let reported: ReportedInfo = serde_json::from_value(serde_json::json!({
        "pluginVersion": version,
        "apiVersion": api,
        "capabilities": capabilities,
        "services": services.iter().map(|service| (*service, true)).collect::<std::collections::BTreeMap<_, _>>(),
        "livingLibraryRestricted": restricted,
    }))
    .expect("info");
    CompanionStatus::new(true, Some(reported.into()), None, None)
}

fn state(status: &CompanionStatus, feature: CompanionFeature) -> &FeatureState {
    &status
        .features
        .iter()
        .find(|entry| entry.feature == feature)
        .expect("every listed feature has a state")
        .state
}

const ALL: [&str; 5] = ["sonarr", "radarr", "seerr", "mdblist", "tmdb"];

#[test]
fn the_oldest_supported_companion_offers_what_it_released_and_names_the_version_for_the_rest() {
    let status = released("0.2.3", RELEASED_0_2_3, &ALL, false);
    assert!(status.compatible && !status.too_old && !status.newer_than_app);
    let newer: Vec<_> = status
        .features
        .iter()
        .filter(|entry| entry.state != FeatureState::Available)
        .map(|entry| (entry.feature, entry.state.clone()))
        .collect();
    let needs = FeatureState::NeedsCompanion { version: "0.3.0" };
    assert_eq!(
        newer,
        [
            (CompanionFeature::LivingSeriesStatusesV1, needs.clone()),
            (CompanionFeature::SeerrDiscoveryV6, needs.clone()),
            (CompanionFeature::SeerrFutureSeasonsV1, needs),
        ]
    );
}

#[test]
fn a_missing_service_is_named_even_when_the_companion_announces_the_feature() {
    let status = released("0.2.3", RELEASED_0_2_3, &["seerr"], false);
    let needs = |services: &[&[&'static str]]| FeatureState::NeedsService {
        services: services.iter().map(|either| either.to_vec()).collect(),
    };
    assert_eq!(
        *state(&status, CompanionFeature::Calendar),
        needs(&[&["sonarr", "radarr"]])
    );
    assert_eq!(
        *state(&status, CompanionFeature::CollectionExperienceV1),
        needs(&[&["mdblist", "tmdb"]])
    );
    assert_eq!(
        *state(&status, CompanionFeature::Seerr),
        FeatureState::Available
    );
}

#[test]
fn only_features_that_depend_on_the_account_are_withheld_from_a_limited_one() {
    let status = released("0.2.3", RELEASED_0_2_3, &ALL, true);
    let withheld: Vec<_> = status
        .features
        .iter()
        .filter(|entry| entry.state == FeatureState::NotForAccount)
        .map(|entry| entry.feature)
        .collect();
    assert_eq!(
        withheld,
        [
            CompanionFeature::Calendar,
            CompanionFeature::LivingLibraryV1
        ]
    );
    let info = status.info.as_ref().expect("info");
    assert!(info.capabilities.contains(&CompanionFeature::Calendar));
    assert!(!info.supports(CompanionFeature::Calendar));
}

#[test]
fn a_companion_below_the_minimum_enables_nothing_and_asks_for_the_minimum() {
    let status = released("0.2.2", RELEASED_0_2_2, &ALL, false);
    assert!(status.available && status.too_old && !status.compatible);
    let info = status.info.as_ref().expect("info");
    assert!(info.capabilities.contains(&CompanionFeature::Calendar));
    assert!(!info.supports(CompanionFeature::Calendar));
    assert_eq!(
        *state(&status, CompanionFeature::Calendar),
        FeatureState::NeedsCompanion { version: "0.2.3" }
    );
    assert_eq!(
        *state(&status, CompanionFeature::SeerrDiscoveryV6),
        FeatureState::NeedsCompanion { version: "0.3.0" }
    );
}

#[test]
fn a_newer_companion_keeps_its_known_features_and_asks_for_a_newer_app() {
    let status = status(
        "9.0.0",
        1,
        &ALL,
        false,
        &["calendar", "calendar-v99", "seerr"],
    );
    assert!(status.compatible && status.newer_than_app && !status.too_old);
    assert_eq!(
        status.info.as_ref().expect("info").capabilities,
        [CompanionFeature::Calendar, CompanionFeature::Seerr]
    );
    assert_eq!(
        *state(&status, CompanionFeature::Calendar),
        FeatureState::Available
    );
}

#[test]
fn a_companion_with_a_later_api_enables_nothing_and_asks_for_a_newer_app() {
    let status = status("9.0.0", 2, &ALL, false, &["calendar"]);
    assert!(!status.compatible && status.newer_than_app && !status.too_old);
    assert!(
        !status
            .info
            .as_ref()
            .expect("info")
            .supports(CompanionFeature::Calendar)
    );
    assert!(status.features.is_empty());
}

#[test]
fn an_unreadable_version_counts_as_too_old() {
    assert!(CompanionInfo::default().is_too_old());
}

#[test]
fn an_update_is_current_only_when_the_newest_version_is_known() {
    let update = |installed, newest: Option<&str>| {
        CompanionUpdate::from_newest(installed, newest.map(str::to_string))
    };
    assert_eq!(update("0.2.3", None), CompanionUpdate::Unknown);
    assert_eq!(update("0.2.3", Some("0.2.3")), CompanionUpdate::Current);
    assert_eq!(update("0.10.0", Some("0.9.0")), CompanionUpdate::Current);
    assert_eq!(
        update("0.9.0", Some("0.10.0")),
        CompanionUpdate::Available {
            version: "0.10.0".to_string()
        }
    );
}
