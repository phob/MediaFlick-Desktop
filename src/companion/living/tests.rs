use std::sync::Arc;
use std::time::Instant;

use super::{
    LivingArrivalKind, LivingArrivalStatus, LivingArrivalsResponse, LivingEpisodeState,
    LivingSeriesResponse, LivingStatusHint, SonarrSeriesStatuses, join_arrivals,
    join_series_statuses, landed_items,
};
use crate::companion::{CompanionFeature, CompanionInfo, CompanionSession, ProbeState};
use crate::jellyfin::api::ApiError;
use crate::jellyfin::api::model::BaseItemDto;
use crate::jellyfin::session::{Live, Session};
use crate::library::Library;

const ARRIVALS: &str = r#"{
  "items": [
    {"id":"radarr:movie:603","kind":"movie","title":"The Matrix","seriesTitle":null,
     "seasonNumber":null,"episodeNumber":null,"tmdbId":603,"tvdbId":null,
     "status":"downloading","progress":0.74,"etaSeconds":185,"quality":"Bluray-1080p",
     "statusHint":null,"posterPath":"/poster.jpg","libraryItemId":null,"seriesLibraryItemId":null},
    {"id":"sonarr:ep:371980:s1:e2","kind":"episode","title":"Half Loop","seriesTitle":"Severance",
     "seasonNumber":1,"episodeNumber":2,"tmdbId":95396,"tvdbId":371980,
     "status":"importing","progress":1.4,"etaSeconds":null,"quality":"WEBDL-1080p",
     "statusHint":"Waiting for import","posterPath":null},
    {"id":"radarr:movie:1","kind":"movie","title":"Unknown","tmdbId":1,
     "status":"warning","progress":-0.2,"statusHint":"Download failed"}
  ],
  "refreshedAt":"2026-11-20T12:00:00+00:00",
  "sources":{
    "radarr":{"enabled":true,"available":true,"stale":false,"refreshedAt":"2026-11-20T12:00:00+00:00","error":null},
    "sonarr":{"enabled":true,"available":false,"stale":false,"refreshedAt":null,"error":"unreachable"}
  }
}"#;

fn dto(json: &str) -> BaseItemDto {
    serde_json::from_str(json).expect("dto")
}

fn seeded() -> Library {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(
            &Live::for_test(),
            &[
                dto(r#"{"Id":"movie-603","Name":"The Matrix","Type":"Movie","ProviderIds":{"Tmdb":"603"}}"#),
                dto(r#"{"Id":"series-1","Name":"Severance","Type":"Series","ProviderIds":{"Tvdb":"371980"}}"#),
                dto(r#"{"Id":"episode-1-2","Name":"Half Loop","Type":"Episode","SeriesId":"series-1",
                    "ParentIndexNumber":1,"IndexNumber":2}"#),
            ],
        )
        .expect("seed");
    library
}

#[test]
fn companion_arrivals_decode_with_their_closed_status_sets() {
    let response: LivingArrivalsResponse = serde_json::from_str(ARRIVALS).expect("arrivals");
    assert!(!response.available);
    assert_eq!(response.items.len(), 3);
    assert_eq!(response.items[0].kind, LivingArrivalKind::Movie);
    assert_eq!(response.items[0].status, LivingArrivalStatus::Downloading);
    assert_eq!(response.items[0].eta_seconds, Some(185));
    assert_eq!(response.items[1].kind, LivingArrivalKind::Episode);
    assert_eq!(response.items[1].status, LivingArrivalStatus::Importing);
    assert_eq!(response.items[2].status, LivingArrivalStatus::Warning);
    assert_eq!(response.items[0].status_hint, None);
    assert_eq!(
        response.items[1].status_hint,
        Some(LivingStatusHint::WaitingForImport)
    );
    assert_eq!(
        response.items[2].status_hint,
        Some(LivingStatusHint::DownloadFailed)
    );
    assert_eq!(response.items[2].library_item_id, None);
    assert_eq!(
        response.sources["sonarr"].error.as_deref(),
        Some("unreachable")
    );
    assert!(
        serde_json::from_str::<LivingArrivalsResponse>(
            r#"{"items":[{"id":"x","kind":"movie","title":"t","status":"seeding","progress":0}]}"#
        )
        .is_err()
    );
}

#[test]
fn every_companion_status_hint_decodes_and_any_other_is_refused() {
    let hint = |text: &str| {
        serde_json::from_str::<LivingArrivalsResponse>(&format!(
            r#"{{"items":[{{"id":"x","kind":"movie","title":"t","status":"warning","progress":0,"statusHint":"{text}"}}]}}"#
        ))
        .map(|response| response.items[0].status_hint)
    };
    assert_eq!(
        hint("Waiting for import").ok().flatten(),
        Some(LivingStatusHint::WaitingForImport)
    );
    assert_eq!(
        hint("Import needs review").ok().flatten(),
        Some(LivingStatusHint::ImportNeedsReview)
    );
    assert_eq!(
        hint("Download stalled").ok().flatten(),
        Some(LivingStatusHint::DownloadStalled)
    );
    assert_eq!(
        hint("Download failed").ok().flatten(),
        Some(LivingStatusHint::DownloadFailed)
    );
    assert!(hint("Tracker said: unregistered torrent").is_err());
    assert!(hint("download failed").is_err());
}

#[test]
fn series_episode_states_decode_from_the_companion_contract() {
    let series: LivingSeriesResponse = serde_json::from_str(
        r#"{"tracked":true,"tmdbId":95396,"tvdbId":371980,"seriesStatus":"continuing",
            "nextAiringUtc":null,"refreshedAt":null,"seasons":[{"seasonNumber":1,"monitored":true,
            "episodeCount":2,"availableCount":1,"downloadingCount":0,"missingCount":0,"upcomingCount":1,
            "nextAirDateUtc":"2026-12-01T02:00:00+00:00","episodes":[
              {"seasonNumber":1,"episodeNumber":1,"title":"Good News","overview":null,"airDate":"2022-02-18",
               "airDateUtc":"2022-02-18T02:00:00+00:00","monitored":true,"hasFile":true,"state":"available","arrival":null},
              {"seasonNumber":1,"episodeNumber":2,"title":null,"overview":null,"airDate":null,
               "airDateUtc":null,"monitored":false,"hasFile":false,"state":"unmonitored","arrival":null}]}]}"#,
    )
    .expect("series");
    let states = series.seasons[0]
        .episodes
        .iter()
        .map(|episode| episode.state)
        .collect::<Vec<_>>();
    assert_eq!(
        states,
        [
            LivingEpisodeState::Available,
            LivingEpisodeState::Unmonitored
        ]
    );
}

#[test]
fn arrivals_join_movie_episode_and_series_ids_from_the_local_catalog_and_clamp_progress() {
    let library = seeded();
    let mut response: LivingArrivalsResponse = serde_json::from_str(ARRIVALS).expect("arrivals");

    join_arrivals(&library, &mut response.items).expect("join");

    assert_eq!(
        response.items[0].library_item_id.as_deref(),
        Some("movie-603")
    );
    assert_eq!(response.items[0].series_library_item_id, None);
    assert_eq!(
        response.items[1].library_item_id.as_deref(),
        Some("episode-1-2")
    );
    assert_eq!(
        response.items[1].series_library_item_id.as_deref(),
        Some("series-1")
    );
    assert_eq!(response.items[2].library_item_id, None);
    assert!((response.items[1].progress - 1.0).abs() < f64::EPSILON);
    assert!(response.items[2].progress.abs() < f64::EPSILON);
}

#[test]
fn the_second_episode_of_a_double_episode_file_joins_and_lands() {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(
            &Live::for_test(),
            &[
                dto(r#"{"Id":"series-1","Name":"Severance","Type":"Series","ProviderIds":{"Tvdb":"371980"}}"#),
                dto(r#"{"Id":"episode-1-2","Name":"Good News","Type":"Episode","SeriesId":"series-1",
                    "ParentIndexNumber":1,"IndexNumber":1,"IndexNumberEnd":2}"#),
            ],
        )
        .expect("seed");
    let mut response: LivingArrivalsResponse = serde_json::from_str(
        r#"{"items":[{"id":"sonarr:ep:371980:s1:e2","kind":"episode","title":"Half Loop",
            "seasonNumber":1,"episodeNumber":2,"tvdbId":371980,"status":"downloading","progress":0.5}]}"#,
    )
    .expect("arrivals");

    join_arrivals(&library, &mut response.items).expect("join");
    let landed = landed_items(&library, &["sonarr:ep:371980:s1:e2".to_string()]).expect("landed");

    assert_eq!(
        response.items[0].library_item_id.as_deref(),
        Some("episode-1-2")
    );
    assert_eq!(landed.items.len(), 1);
    assert_eq!(landed.items[0].library_item_id, "episode-1-2");
}

#[test]
fn landed_resolves_only_well_formed_ids_that_are_in_the_catalog() {
    let library = seeded();
    let ids = [
        "radarr:movie:603",
        "sonarr:ep:371980:s1:e2",
        "sonarr:ep:371980:s1:e3",
        "radarr:movie:-4",
        "radarr:q:12",
        "sonarr:ep:371980:1:2",
        "nonsense",
    ]
    .map(str::to_string);

    let landed = landed_items(&library, &ids).expect("landed");

    let found = landed
        .items
        .iter()
        .map(|item| {
            (
                item.id.as_str(),
                item.library_item_id.as_str(),
                item.series_library_item_id.as_deref(),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(
        found,
        [
            ("radarr:movie:603", "movie-603", None),
            ("sonarr:ep:371980:s1:e2", "episode-1-2", Some("series-1")),
        ]
    );
}

#[test]
fn sonarr_statuses_reach_every_library_copy_of_a_series() {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(
            &Live::for_test(),
            &[
                dto(r#"{"Id":"carrie","Name":"Carrie","Type":"Series","Status":"Ended","ProviderIds":{"Tvdb":"455755","Tmdb":"288673"}}"#),
                dto(r#"{"Id":"carrie-4k","Name":"Carrie","Type":"Series","ProviderIds":{"Tvdb":"455755"}}"#),
                dto(r#"{"Id":"tmdb-only","Name":"Severance","Type":"Series","ProviderIds":{"Tmdb":"95396"}}"#),
                dto(r#"{"Id":"untracked","Name":"Other","Type":"Series","ProviderIds":{"Tvdb":"1"}}"#),
                dto(r#"{"Id":"movie","Name":"Film","Type":"Movie","ProviderIds":{"Tmdb":"95396"}}"#),
            ],
        )
        .expect("seed");
    let statuses: SonarrSeriesStatuses = serde_json::from_str(
        r#"{"items":[{"tvdbId":455755,"tmdbId":288673,"status":"continuing","nextAiringUtc":"2027-02-24T08:00:00+00:00",
             "nextSeason":{"seasonNumber":2,"airDateUtc":"2027-02-24T08:00:00+00:00","monitored":false}},
            {"tvdbId":371980,"tmdbId":95396,"status":"ended","nextAiringUtc":null},
            {"tvdbId":99,"tmdbId":null,"status":"ended"}]}"#,
    )
    .expect("statuses");

    let mut found = join_series_statuses(&library, &statuses.items)
        .expect("joined")
        .items
        .into_iter()
        .map(|item| {
            (
                item.library_item_id,
                item.status,
                item.next_airing_utc,
                item.next_season
                    .map(|season| (season.season_number, season.air_date_utc, season.monitored)),
            )
        })
        .collect::<Vec<_>>();
    found.sort();

    assert_eq!(
        found,
        [
            ("carrie", "continuing", Some("2027-02-24T08:00:00+00:00")),
            ("carrie-4k", "continuing", Some("2027-02-24T08:00:00+00:00")),
            ("tmdb-only", "ended", None)
        ]
        .map(|(id, status, airing)| (
            id.to_string(),
            status.to_string(),
            airing.map(str::to_string),
            airing.map(|airing| (2, Some(airing.to_string()), false))
        ))
    );
}

fn companion_with(capabilities: &[CompanionFeature]) -> CompanionSession {
    let library = Arc::new(Library::open_in_memory().expect("library"));
    let mut credentials = library.credentials();
    credentials.server_url = Some("http://127.0.0.1:9".to_string());
    credentials.server_id = Some("server".to_string());
    credentials.user_id = Some("user".to_string());
    credentials.token = Some("token".to_string());
    library.save_credentials(&credentials).expect("credentials");
    let session = Arc::new(Session::restore(library.clone(), Arc::default()));
    let companion = CompanionSession::new(session, library, Arc::default());
    companion.replace(ProbeState {
        checked: true,
        info: Some(CompanionInfo {
            plugin_version: "0.2.3".to_string(),
            api_version: 1,
            capabilities: capabilities.to_vec(),
            ..CompanionInfo::default()
        }),
        checked_at: Some(Instant::now()),
        ..ProbeState::default()
    });
    companion
}

#[test]
fn without_the_capability_arrivals_answer_unavailable_and_details_refuse_without_a_call() {
    let companion = companion_with(&[CompanionFeature::Calendar]);
    let scope = companion.session.scope().expect("scope");

    let arrivals = companion.living_arrivals(&scope).expect("arrivals");
    assert!(!arrivals.available);
    assert!(arrivals.items.is_empty());
    assert!(matches!(
        companion.living_movie(&scope, 603),
        Err(ApiError::Remote { status: 409, .. })
    ));
    assert!(matches!(
        companion.living_series(&scope, Some(371_980), None),
        Err(ApiError::Remote { status: 409, .. })
    ));
    assert!(matches!(
        companion.living_series_statuses(&scope),
        Err(ApiError::Remote { status: 409, .. })
    ));
}

#[test]
fn with_the_capability_arrivals_reach_the_companion() {
    let companion = companion_with(&[
        CompanionFeature::Calendar,
        CompanionFeature::LivingLibraryV1,
    ]);
    let scope = companion.session.scope().expect("scope");

    let error = companion
        .living_arrivals(&scope)
        .expect_err("nothing listens on the discard port");
    assert!(
        !matches!(error, ApiError::Remote { status: 409, .. }),
        "{error:?}"
    );
}
