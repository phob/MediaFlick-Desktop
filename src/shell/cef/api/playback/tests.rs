use serde_json::Value;

use crate::app::services::test_support::TestServices;
use crate::jellyfin::api::model::BaseItemDto;
use crate::jellyfin::session::Live;
use crate::preferences::{AccountKey, EpisodeOrder, ViewingSettings};
use crate::shell::cef::api::tests::{error_of, post, send, server_url, silent_server};

const SERIES_ID: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const EP1_ID: &str = "10000000000000000000000000000001";
const EP2_ID: &str = "10000000000000000000000000000002";
const EP3_ID: &str = "10000000000000000000000000000003";
const EP4_ID: &str = "10000000000000000000000000000004";
const EP5_ID: &str = "10000000000000000000000000000005";

fn dto(json: &str) -> BaseItemDto {
    serde_json::from_str(json).expect("dto")
}

fn seed_episodes(fixture: &TestServices) {
    let live = Live::for_test();
    fixture
        .services
        .library
        .upsert_page(
            &live,
            &[
                dto(&format!(
                    r#"{{"Id":"{SERIES_ID}","Name":"Show","Type":"Series"}}"#
                )),
                dto(&format!(
                    r#"{{"Id":"{EP1_ID}","Name":"One","Type":"Episode","SeriesId":"{SERIES_ID}",
                    "ParentIndexNumber":1,"IndexNumber":1,"UserData":{{"Played":false}}}}"#
                )),
                dto(&format!(
                    r#"{{"Id":"{EP2_ID}","Name":"Two","Type":"Episode","SeriesId":"{SERIES_ID}",
                    "ParentIndexNumber":1,"IndexNumber":2,"UserData":{{"Played":true}}}}"#
                )),
                dto(&format!(
                    r#"{{"Id":"{EP3_ID}","Name":"Three","Type":"Episode","SeriesId":"{SERIES_ID}",
                    "ParentIndexNumber":1,"IndexNumber":3,"UserData":{{"Played":false}}}}"#
                )),
                dto(&format!(
                    r#"{{"Id":"{EP4_ID}","Name":"Four","Type":"Episode","SeriesId":"{SERIES_ID}",
                    "ParentIndexNumber":1,"IndexNumber":4,"UserData":{{"Played":true}}}}"#
                )),
                dto(&format!(
                    r#"{{"Id":"{EP5_ID}","Name":"Five","Type":"Episode","SeriesId":"{SERIES_ID}",
                    "ParentIndexNumber":1,"IndexNumber":5,"UserData":{{"Played":true}}}}"#
                )),
            ],
        )
        .expect("seed");
}

#[test]
fn playback_neighbors_honors_playback_episode_order_and_finale_boundary() {
    let server = silent_server();
    let fixture = TestServices::signed_in(&server_url(&server));
    seed_episodes(&fixture);

    let neighbors = |item_id: &str| -> Value {
        let body = format!(r#"{{"itemId":"{item_id}"}}"#);
        let response = send(&fixture, &post("/api/play/neighbors", body.as_bytes()));
        assert_eq!(response.status, 200, "{}", error_of(&response));
        serde_json::from_slice(&response.body).expect("json")
    };

    let seq_from_e1 = neighbors(EP1_ID);
    assert!(seq_from_e1["previous"].is_null());
    assert_eq!(seq_from_e1["next"]["id"], EP2_ID);

    let account = AccountKey::new("server", "user").expect("account");
    fixture
        .services
        .accounts
        .save_viewing_with(&account, |_| ViewingSettings {
            playback_episode_order: EpisodeOrder::Unwatched,
            ..ViewingSettings::default()
        })
        .expect("save viewing");

    let unwatched_from_e1 = neighbors(EP1_ID);
    assert_eq!(unwatched_from_e1["next"]["id"], EP3_ID);

    let unwatched_from_e4 = neighbors(EP4_ID);
    assert_eq!(unwatched_from_e4["previous"]["id"], EP3_ID);
    assert_eq!(unwatched_from_e4["next"]["id"], EP5_ID);

    let unwatched_from_finale = neighbors(EP5_ID);
    assert_eq!(unwatched_from_finale["previous"]["id"], EP4_ID);
    assert!(unwatched_from_finale["next"].is_null());
}

#[test]
fn play_next_returns_not_started_at_finale_and_requires_session() {
    let server = silent_server();
    let fixture = TestServices::signed_in(&server_url(&server));
    seed_episodes(&fixture);
    let account = AccountKey::new("server", "user").expect("account");
    fixture
        .services
        .accounts
        .save_viewing_with(&account, |_| ViewingSettings {
            playback_episode_order: EpisodeOrder::Unwatched,
            ..ViewingSettings::default()
        })
        .expect("save viewing");

    let body = format!(r#"{{"itemId":"{EP5_ID}"}}"#);
    let finale_response = send(&fixture, &post("/api/play/next", body.as_bytes()));
    assert_eq!(
        finale_response.status,
        200,
        "{}",
        error_of(&finale_response)
    );
    let finale_json: Value = serde_json::from_slice(&finale_response.body).expect("json");
    assert_eq!(finale_json["started"], false);

    fixture
        .services
        .session
        .clear_local(false)
        .expect("sign out");
    let signed_out = send(&fixture, &post("/api/play/next", body.as_bytes()));
    assert_eq!(signed_out.status, 409);
}
