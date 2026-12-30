use std::net::TcpListener;

use serde_json::json;

use crate::app::services::test_support::TestServices;
use crate::jellyfin::session::Live;
use crate::shell::cef::api::tests::{read_request, respond, server_url};

use super::*;

const MOVIE_ID: &str = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
const TRAILER_ID: &str = "f9e8d7c6b5a4938271605f4e3d2c1b0a";
const NOTHING: &str = r#"{"Items":[]}"#;
const JELLYFIN_LINK: &str = r#"{"Items":[{"Id":"0a1b2c3d4e5f60718293a4b5c6d7e8f9","RemoteTrailers":[{"Url":"https://vimeo.com/1"},{"Url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ"}]}]}"#;

struct Answers {
    files: Option<String>,
    links: Option<&'static str>,
    seerr_key: Option<&'static str>,
}

fn started(answers: Answers) -> TrailerStarted {
    let listener = TcpListener::bind("127.0.0.1:0").expect("listener");
    let fixture = TestServices::signed_in(&server_url(&listener));
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.expect("request");
            let line = read_request(&mut stream);
            let body = if line.contains("/LocalTrailers") {
                answers.files.clone()
            } else if line.starts_with("GET /Items?") {
                answers.links.map(str::to_string)
            } else if line.starts_with("GET /MediaFlick/info") {
                answers
                    .seerr_key
                    .map(|_| json!({"apiVersion": 1, "pluginVersion": "0.2.3", "capabilities": ["seerr"]}).to_string())
            } else if line.starts_with("GET /MediaFlick/seerr/media/movie/603 ") {
                answers.seerr_key.map(|key| {
                    json!({"mediaType": "movie", "tmdbId": 603, "trailer": {"name": "Trailer", "key": key}})
                        .to_string()
                })
            } else {
                None
            };
            match body {
                Some(body) => respond(&mut stream, "200 OK", &body),
                None => respond(&mut stream, "500 Internal Server Error", "{}"),
            }
        }
    });
    let movie: BaseItemDto = serde_json::from_value(json!({
        "Id": MOVIE_ID, "Name": "Tom & Jerry", "Type": "Movie", "ProductionYear": 1999,
        "ProviderIds": {"Tmdb": "603"}
    }))
    .expect("movie");
    let services = &fixture.services;
    services
        .library
        .upsert_page(&Live::for_test(), &[movie])
        .expect("seed");
    let item = services
        .library
        .item(MOVIE_ID)
        .expect("read")
        .expect("movie");
    let scope = services.session.scope().expect("scope");
    choose(services, &scope, &item)
}

fn browser(url: &str) -> TrailerStarted {
    TrailerStarted::Browser {
        url: url.to_string(),
    }
}

#[test]
fn a_trailer_file_on_the_server_wins_over_every_link() {
    let started = started(Answers {
        files: Some(json!([{"Id": TRAILER_ID, "Name": "Trailer", "Type": "Trailer"}]).to_string()),
        links: Some(JELLYFIN_LINK),
        seerr_key: Some("abcdefghijk"),
    });
    assert_eq!(
        started,
        TrailerStarted::ServerFile {
            item_id: TRAILER_ID.to_string()
        }
    );
}

#[test]
fn jellyfins_link_comes_before_seerrs_even_when_the_file_lookup_fails() {
    for files in [Some("[]".to_string()), None] {
        assert_eq!(
            started(Answers {
                files,
                links: Some(JELLYFIN_LINK),
                seerr_key: Some("abcdefghijk"),
            }),
            browser("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
        );
    }
}

#[test]
fn seerr_supplies_the_trailer_jellyfin_does_not_know() {
    for links in [Some(NOTHING), None] {
        assert_eq!(
            started(Answers {
                files: Some("[]".to_string()),
                links,
                seerr_key: Some("abcdefghijk"),
            }),
            browser("https://www.youtube.com/watch?v=abcdefghijk")
        );
    }
}

#[test]
fn without_a_known_trailer_youtube_is_searched_for_title_and_year() {
    let search =
        browser("https://www.youtube.com/results?search_query=Tom%20%26%20Jerry%201999%20trailer");
    for (files, links, seerr_key) in [
        (Some("[]".to_string()), Some(NOTHING), None),
        (Some("[]".to_string()), Some(NOTHING), Some("../unsafe")),
        (None, None, None),
    ] {
        assert_eq!(
            started(Answers {
                files,
                links,
                seerr_key
            }),
            search
        );
    }
}

#[test]
fn only_plain_youtube_links_are_accepted() {
    for url in [
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ&feature=share",
        "https://youtu.be/dQw4w9WgXcQ",
    ] {
        assert_eq!(youtube_video_id(url), Some("dQw4w9WgXcQ"), "{url}");
    }
    for url in [
        "http://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://example.com/embed/dQw4w9WgXcQ",
        "https://youtu.be/not-valid",
    ] {
        assert_eq!(youtube_video_id(url), None, "{url}");
    }
    let embed = youtube_embed_url("dQw4w9WgXcQ");
    assert!(
        embed.starts_with("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?"),
        "{embed}"
    );
}
