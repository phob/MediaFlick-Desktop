use std::net::TcpListener;

use serde_json::Value;

use crate::app::services::test_support::TestServices;
use crate::jellyfin::api::model::{BaseItemDto, TrickplayInfoDto};
use crate::jellyfin::session::Live;
use crate::preferences::{AccountKey, EpisodeOrder, ViewingSettings};
use crate::shell::cef::api::tests::{
    error_of, post, read_request, respond, send, server_url, silent_server,
};
use crate::shell::cef::api::{ApiRequest, dispatch};

use super::*;

const SERIES_ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const EP1_ID: &str = "11111111111111111111111111111111";
const EP2_ID: &str = "22222222222222222222222222222222";
const EP3_ID: &str = "33333333333333333333333333333333";

fn dto(json: &str) -> BaseItemDto {
    serde_json::from_str(json).expect("dto")
}

fn seed_rewatch_series(fixture: &TestServices) {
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
                    "ParentIndexNumber":1,"IndexNumber":1,
                    "UserData":{{"Played":true,"LastPlayedDate":"2026-04-10T10:00:00Z"}}}}"#
                )),
                dto(&format!(
                    r#"{{"Id":"{EP2_ID}","Name":"Two","Type":"Episode","SeriesId":"{SERIES_ID}",
                    "ParentIndexNumber":1,"IndexNumber":2,
                    "UserData":{{"Played":true,"LastPlayedDate":"2026-01-01T10:00:00Z"}}}}"#
                )),
                dto(&format!(
                    r#"{{"Id":"{EP3_ID}","Name":"Three","Type":"Episode","SeriesId":"{SERIES_ID}",
                    "ParentIndexNumber":1,"IndexNumber":3,
                    "UserData":{{"Played":false}}}}"#
                )),
            ],
        )
        .expect("seed");
}

fn get_request(path: &str) -> ApiRequest {
    ApiRequest {
        method: "GET".to_string(),
        ..post(path, b"")
    }
}

#[test]
fn trailer_ranges_are_bounded_and_malformed_ranges_fall_back() {
    assert_eq!(
        bounded_byte_range(None, TRAILER_CHUNK_SIZE),
        "bytes=0-4194303"
    );
    assert_eq!(
        bounded_byte_range(Some("bytes=100-"), TRAILER_CHUNK_SIZE),
        "bytes=100-4194403"
    );
    assert_eq!(
        bounded_byte_range(Some("bytes=100-9999999"), TRAILER_CHUNK_SIZE),
        "bytes=100-4194403"
    );
    assert_eq!(
        bounded_byte_range(Some("bytes=100-200"), TRAILER_CHUNK_SIZE),
        "bytes=100-200"
    );
    assert_eq!(
        bounded_byte_range(Some("bytes=-9999999"), TRAILER_CHUNK_SIZE),
        "bytes=-4194304"
    );
    assert_eq!(
        bounded_byte_range(Some("not-a-range"), TRAILER_CHUNK_SIZE),
        "bytes=0-4194303"
    );
}

#[test]
fn only_plain_youtube_trailers_become_privacy_enhanced_embeds() {
    let embed = youtube_embed_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ&feature=share")
        .expect("plain watch URL");
    assert!(
        embed.starts_with("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?"),
        "{embed}"
    );
    assert!(youtube_embed_url("https://youtu.be/dQw4w9WgXcQ").is_some());
    assert!(youtube_embed_url("http://www.youtube.com/watch?v=dQw4w9WgXcQ").is_none());
    assert!(youtube_embed_url("https://example.com/embed/dQw4w9WgXcQ").is_none());
    assert!(youtube_embed_url("https://youtu.be/not-valid").is_none());
}

#[test]
fn media_source_paths_that_are_not_file_names_are_dropped() {
    assert_eq!(file_name_of("6967c5ef-2daf-4951-9d03-38db9a7f5351"), None);
    assert_eq!(file_name_of("/mnt/media/Movies/The Matrix (1999)"), None);
    assert_eq!(file_name_of(""), None);
}

#[test]
fn select_trickplay_variant_picks_closest_valid_width_to_target() {
    let mut by_width = std::collections::BTreeMap::new();
    by_width.insert(
        "320".to_string(),
        TrickplayInfoDto {
            width: 320,
            height: 180,
            tile_width: 10,
            tile_height: 10,
            thumbnail_count: 100,
            interval: 10_000,
        },
    );
    by_width.insert(
        "640".to_string(),
        TrickplayInfoDto {
            width: 640,
            height: 360,
            tile_width: 5,
            tile_height: 5,
            thumbnail_count: 100,
            interval: 10_000,
        },
    );
    by_width.insert("0".to_string(), TrickplayInfoDto::default());
    let picked = select_trickplay_variant(&by_width, 320).expect("valid variant");
    assert_eq!(picked.width, 320);

    let near = select_trickplay_variant(&by_width, 520).expect("640 closest");
    assert_eq!(near.width, 640);

    let empty =
        std::collections::BTreeMap::from([("bad".to_string(), TrickplayInfoDto::default())]);
    assert!(select_trickplay_variant(&empty, 320).is_none());
}

#[test]
fn next_up_returns_distinct_primary_and_sequential_in_unwatched_mode() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("listener");
    let url = server_url(&listener);
    let fixture = TestServices::signed_in(&url);
    seed_rewatch_series(&fixture);

    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("nextup request");
        let line = read_request(&mut stream);
        let body = format!(
            r#"{{"Items":[{{"Id":"{EP3_ID}","Name":"Three","Type":"Episode","SeriesId":"{SERIES_ID}","ParentIndexNumber":1,"IndexNumber":3,"UserData":{{"Played":false}}}}]}}"#
        );
        respond(&mut stream, "200 OK", &body);
        line
    });

    let response = send(
        &fixture,
        &get_request(&format!("/api/item/{SERIES_ID}/nextup")),
    );
    assert_eq!(response.status, 200, "{}", error_of(&response));
    let body: Value = serde_json::from_slice(&response.body).expect("json");
    assert_eq!(body["item"]["id"], EP3_ID);
    assert_eq!(body["sequentialNext"]["id"], EP2_ID);
    assert!(
        server
            .join()
            .expect("server")
            .starts_with("GET /Shows/NextUp")
    );
}

#[test]
fn next_up_skips_server_request_in_sequential_mode_when_target_is_known() {
    let listener = silent_server();
    let url = server_url(&listener);
    let fixture = TestServices::signed_in(&url);
    seed_rewatch_series(&fixture);
    let account = AccountKey::new("server", "user").expect("account");
    fixture
        .services
        .accounts
        .save_viewing_with(&account, |_| ViewingSettings {
            series_next_up_order: EpisodeOrder::Sequential,
            ..ViewingSettings::default()
        })
        .expect("save viewing");

    let response = send(
        &fixture,
        &get_request(&format!("/api/item/{SERIES_ID}/nextup")),
    );
    assert_eq!(response.status, 200, "{}", error_of(&response));
    let body: Value = serde_json::from_slice(&response.body).expect("json");
    assert_eq!(body["item"]["id"], EP2_ID);
    assert!(body["sequentialNext"].is_null());
    assert_eq!(
        listener.accept().expect_err("no upstream request").kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[test]
fn next_up_returns_409_account_changed_when_session_switches_mid_fetch() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("listener");
    let url = server_url(&listener);
    let fixture = TestServices::signed_in(&url);
    seed_rewatch_series(&fixture);

    let (reached_tx, reached_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("nextup request");
        let _ = read_request(&mut stream);
        reached_tx.send(()).expect("signal");
        release_rx.recv().expect("release");
        respond(&mut stream, "200 OK", r#"{"Items":[]}"#);
    });

    let services = fixture.services.clone();
    let worker = std::thread::spawn(move || {
        dispatch(
            &get_request(&format!("/api/item/{SERIES_ID}/nextup")),
            || Ok(services.clone()),
        )
    });

    reached_rx
        .recv_timeout(std::time::Duration::from_secs(10))
        .expect("request reached server");
    fixture
        .services
        .session
        .clear_local(false)
        .expect("sign out");
    release_tx.send(()).expect("release");

    let response = worker.join().expect("worker");
    server.join().expect("server");
    assert_eq!(response.status, 409);
    let body: Value = serde_json::from_slice(&response.body).expect("json");
    assert_eq!(body["accountChanged"], true);
}
