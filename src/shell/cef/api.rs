use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::app::ids::valid_opaque_id;
use crate::app::services::Services;
use crate::app::services::ShellRequest;
use crate::app::urls::{encode_path_segment, percent_decode, query_param};
use crate::companion::{CompanionStatus, CompanionUpdate};
use crate::integrations::letterboxd as letterboxd_integration;
use crate::integrations::letterboxd::ExternalProfile;
use crate::jellyfin::api::client::BYTE_RESPONSE_LIMIT;
use crate::jellyfin::api::items;
use crate::jellyfin::api::model::{BaseItemDto, BaseItemPerson, MediaSourceInfo, MediaStream};
use crate::jellyfin::api::{ApiError, JellyfinClient};
use crate::jellyfin::play::{self, PlayOptions};
use crate::jellyfin::session::{Scoped, SessionScope, SessionStatus};
use crate::library::sync::{Bootstrap, SyncProgress};
use crate::library::{
    CatalogKind, ItemPlaybackPreference, ItemQuery, ItemSort, ItemSummary, KindFilter, Library,
    LibraryStats, SeriesStatus, SortDirection, WatchFilter, resolve_playback_preference, sync,
};
use crate::maintenance::player_setup;
use crate::preferences::{
    AccountKey, AppSettings, AppearanceSettingsPatch, ApplicationSettingsPatch, HomeBuiltIn,
    HomeElement, HomeElementId, HomeSettings, PlaybackSettingsPatch, PlayerSettingsPatch,
    StreamingQuality,
};
use crate::seerr::{DiscoverKind, DiscoverOptions, RequestProfileSelection, tmdb_image_path};
use crate::shell::locator;

const HOME_ROW_LIMIT: i64 = 24;
const BILLBOARD_LIMIT: i64 = 5;
const TRAILER_CHUNK_SIZE: u64 = 4 * 1024 * 1024;
const IMMUTABLE_CACHE: &str = "public, max-age=31536000, immutable";
const NO_STORE: &str = "no-store";
const MAX_PERSON_QUERY_PAGES: usize = 100;

#[derive(Debug, Clone)]
pub struct ApiRequest {
    pub method: String,
    pub path: String,
    pub query: String,
    pub body: RawBody,
    pub range: Option<String>,
    pub cancelled: Arc<AtomicBool>,
}

impl ApiRequest {
    pub(in crate::shell::cef) fn param(&self, key: &str) -> Option<String> {
        query_param(&self.query, key).filter(|value| !value.trim().is_empty())
    }

    fn is(&self, method: &str) -> bool {
        self.method.eq_ignore_ascii_case(method)
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed)
    }
}

#[derive(Debug, Clone)]
pub enum ResponseBody {
    Static(&'static [u8]),
    Shared(Arc<[u8]>),
    Owned(Vec<u8>),
}

impl ResponseBody {
    pub fn as_slice(&self) -> &[u8] {
        match self {
            Self::Static(bytes) => bytes,
            Self::Shared(bytes) => bytes,
            Self::Owned(bytes) => bytes,
        }
    }
}

impl std::ops::Deref for ResponseBody {
    type Target = [u8];

    fn deref(&self) -> &[u8] {
        self.as_slice()
    }
}

impl AsRef<[u8]> for ResponseBody {
    fn as_ref(&self) -> &[u8] {
        self.as_slice()
    }
}

impl From<Vec<u8>> for ResponseBody {
    fn from(bytes: Vec<u8>) -> Self {
        Self::Owned(bytes)
    }
}

impl From<&'static [u8]> for ResponseBody {
    fn from(bytes: &'static [u8]) -> Self {
        Self::Static(bytes)
    }
}

impl From<Arc<[u8]>> for ResponseBody {
    fn from(bytes: Arc<[u8]>) -> Self {
        Self::Shared(bytes)
    }
}

#[derive(Debug, Clone)]
pub struct ApiResponse {
    pub status: u16,
    pub content_type: String,
    pub body: ResponseBody,
    pub cache_control: &'static str,
    pub headers: Vec<(String, String)>,
}

fn session_scope(services: &Services) -> Result<SessionScope, ApiResponse> {
    services
        .session
        .scope()
        .map_err(|error| ApiResponse::from_api_error(&error))
}

fn expected_scope(
    services: &Services,
    request: &ApiRequest,
    unauthenticated: impl FnOnce() -> ApiResponse,
) -> Result<SessionScope, ApiResponse> {
    let expected = request.param("account");
    match services.session.scope() {
        Ok(scope) => {
            if let Some(expected) = expected
                && expected != scope.ui_account_key()
            {
                return Err(stale_account_response());
            }
            Ok(scope)
        }
        Err(ApiError::NotConfigured) if expected.is_some() => Err(stale_account_response()),
        Err(ApiError::Unauthorized) => Err(ApiResponse::from_api_error(&ApiError::Unauthorized)),
        Err(_) => Err(unauthenticated()),
    }
}

fn scoped_failure(services: &Services, scope: &SessionScope, error: &ApiError) -> ApiResponse {
    ApiResponse::from_api_error(&services.session.scoped_error(scope, error.clone()))
}

fn fetch_current<T>(
    services: &Services,
    scope: &SessionScope,
    call: impl FnOnce(&JellyfinClient, &str) -> Result<T, ApiError>,
) -> Result<T, ApiResponse> {
    services
        .session
        .fetch_current(scope, call)
        .map_err(|error| ApiResponse::from_api_error(&error))
}

fn confirmed<T>(services: &Services, scoped: Scoped<T>) -> Result<T, ApiResponse> {
    services
        .session
        .confirm(scoped)
        .map_err(|error| ApiResponse::from_api_error(&error))
}

fn stale_account_response() -> ApiResponse {
    ApiResponse::from_api_error(&ApiError::AccountChanged)
}

fn bounded_byte_range(value: Option<&str>, chunk: u64) -> String {
    let fallback = format!("bytes=0-{}", chunk - 1);
    let Some(spec) = value
        .and_then(|value| value.trim().strip_prefix("bytes="))
        .filter(|value| !value.contains(','))
    else {
        return fallback;
    };
    let Some((start, end)) = spec.split_once('-') else {
        return fallback;
    };
    if let Ok(start) = start.parse::<u64>() {
        let max_end = start.saturating_add(chunk - 1);
        let end = if end.is_empty() {
            max_end
        } else {
            match end.parse::<u64>() {
                Ok(end) if end >= start => end.min(max_end),
                _ => return fallback,
            }
        };
        return format!("bytes={start}-{end}");
    }
    if start.is_empty()
        && let Ok(suffix) = end.parse::<u64>()
        && suffix > 0
    {
        return format!("bytes=-{}", suffix.min(chunk));
    }
    fallback
}

pub(super) fn try_static_asset(path: &str) -> Option<ApiResponse> {
    if let Some(response) = assets::static_asset(path) {
        return Some(response);
    }
    if !path.starts_with("/api/") {
        return Some(assets::index_html());
    }
    None
}

pub fn handle(request: &ApiRequest) -> ApiResponse {
    dispatch(request, locator::init)
}

fn dispatch(
    request: &ApiRequest,
    services: impl FnOnce() -> Result<Arc<Services>, String>,
) -> ApiResponse {
    if let Some(response) = try_static_asset(&request.path) {
        return response;
    }
    let Some(path) = request.path.strip_prefix("/api/") else {
        return assets::index_html();
    };
    let item_id: String;
    let mut segments = path.split('/').collect::<Vec<_>>();
    if let ["item", id, ..] = segments.as_slice() {
        item_id = percent_decode(id);
        if !valid_opaque_id(&item_id) {
            return ApiResponse::error(400, "invalid item id");
        }
        segments[1] = &item_id;
    }
    let without_services = MODULES.iter().find_map(|routes| match routes.serve {
        Serve::WithoutServices(serve) => serve(&segments, request),
        Serve::WithServices(_) => None,
    });
    if let Some(response) = without_services {
        return response;
    }
    let services = match services() {
        Ok(services) => services,
        Err(reason) => return ApiResponse::startup_failed(&reason),
    };
    MODULES
        .iter()
        .find_map(|routes| match routes.serve {
            Serve::WithServices(serve) => serve(&services, &segments, request),
            Serve::WithoutServices(_) => None,
        })
        .unwrap_or_else(|| unrouted(path, &segments))
}

mod ai;
mod assets;
mod auth;
mod books;
mod catalog;
mod collections;
mod discovery;
pub(in crate::shell::cef) mod i18n;
pub(super) mod images;

#[cfg(test)]
pub(crate) fn flush_image_writer_for_tests() {
    images::flush_image_writer_for_tests();
}
mod letterboxd;
mod libraries;
mod living;
mod media;
mod playback;
mod ratings;
mod recovery;
mod routes;
mod seerr;
mod settings;
mod shell;
mod update;
mod wire;

pub use routes::RawBody;
use routes::{Binary, BinaryAnswer, Body, Bytes, Relay, Serve, routes};
pub(super) use wire::Wire;

const MODULES: &[&routes::Routes] = &[
    &recovery::ROUTES,
    &i18n::ROUTES,
    &update::ROUTES,
    &ROUTES,
    &settings::ROUTES,
    &ratings::ROUTES,
    &collections::ROUTES,
    &shell::ROUTES,
    &letterboxd::ROUTES,
    &ai::ROUTES,
    &discovery::ROUTES,
    &living::ROUTES,
    &auth::ROUTES,
    &seerr::ROUTES,
    &catalog::ROUTES,
    &libraries::ROUTES,
    &media::ROUTES,
    &images::ROUTES,
    &playback::ROUTES,
    &books::ROUTES,
];

fn unrouted(path: &str, segments: &[&str]) -> ApiResponse {
    let allowed = MODULES
        .iter()
        .flat_map(|routes| routes.table)
        .filter(|route| route.matches(segments))
        .map(|route| route.method)
        .collect::<Vec<_>>();
    if allowed.is_empty() {
        return ApiResponse::error(404, format!("unknown endpoint /api/{path}"));
    }
    let mut response = ApiResponse::error(405, format!("/api/{path} does not accept this method"));
    response
        .headers
        .push(("Allow".to_string(), allowed.join(", ")));
    response
}

routes! {
    |services, request|
    GET ["status"] -> AppStatus = Ok(app_status(services)),
    GET ["startup"] -> StartupResponse = Ok(startup(services, request)),
    GET ["companion", "info"] -> CompanionStatus = companion_info(services, false),
    GET ["companion", "update"] -> CompanionUpdate = services
        .companion
        .update()
        .map_err(|error| ApiResponse::from_api_error(&error)),
    POST ["companion", "probe"] -> CompanionStatus = companion_info(services, true),
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
struct AppStatus {
    #[serde(flatten)]
    session: SessionStatus,
    library: LibraryStats,
    syncing: bool,
    last_sync: Option<String>,
    bootstrap: Bootstrap,
    sync_progress: SyncProgress,
}

fn app_status(services: &Services) -> AppStatus {
    let sync = services.sync.status(
        sync::bootstrap_progress(&services.library),
        services.session.generation(),
    );
    AppStatus {
        session: services.session.status(),
        library: services.library.stats(),
        syncing: services.sync.is_running(),
        last_sync: services.library.meta("sync.completed_at").ok().flatten(),
        bootstrap: sync.bootstrap,
        sync_progress: sync.progress,
    }
}

#[derive(Serialize, ts_rs::TS)]
struct StartupResponse {
    status: AppStatus,
    settings: settings::SettingsView,
    viewing: Option<settings::ViewingView>,
    browsing: Option<settings::BrowsingRoutes>,
    home: Option<catalog::HomeResponse>,
    billboard: Option<catalog::Billboard>,
}

fn startup(services: &Arc<Services>, request: &ApiRequest) -> StartupResponse {
    let status = app_status(services);
    let authenticated = status.session.authenticated;
    let want_home = authenticated
        && status.bootstrap == Bootstrap::Ready
        && request.param("home").as_deref() == Some("1");
    let (home, billboard) = if want_home {
        catalog::startup_home_and_billboard(services)
    } else {
        (None, None)
    };
    StartupResponse {
        settings: settings::startup_settings_snapshot(services),
        viewing: startup_part(authenticated, || settings::viewing(services)),
        browsing: startup_part(authenticated, || settings::browsing(services)),
        home,
        billboard,
        status,
    }
}

fn startup_part<T>(wanted: bool, answer: impl FnOnce() -> Result<T, ApiResponse>) -> Option<T> {
    if wanted { answer().ok() } else { None }
}

fn companion_info(services: &Arc<Services>, force: bool) -> Result<CompanionStatus, ApiResponse> {
    match services.companion.probe(force) {
        Ok(_) => Ok(services.companion.status()),
        Err(error) => Err(ApiResponse::from_api_error(&error)),
    }
}

fn page_param(request: &ApiRequest) -> i64 {
    request
        .param("page")
        .and_then(|value| value.parse().ok())
        .unwrap_or(1)
}

fn forget_item(services: &Arc<Services>, scope: &SessionScope, item_id: &str) {
    let forgotten = services.session.commit_if_current(
        scope,
        || (),
        |live| Ok(services.library.forget(live, item_id)),
    );
    let Ok(forgotten) = forgotten else {
        tracing::debug!(
            target: "app.api",
            item_id,
            "kept a cached item: the account changed before the server disowned it"
        );
        return;
    };
    match forgotten {
        Ok(changes) if !changes.is_empty() => {
            tracing::info!(
                target: "app.api",
                item_id,
                "dropped a cached item the server no longer has"
            );
            services.shell.library_changed(changes);
            services.sync.request();
        }
        Ok(_) => {}
        Err(error) => {
            tracing::warn!(target: "app.api", "failed to drop stale item {item_id}: {error}");
        }
    }
}

fn storage_failure(error: &rusqlite::Error) -> ApiResponse {
    tracing::warn!(target: "app.api", "library query failed: {error}");
    ApiResponse::error(500, format!("library query failed: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::services::test_support::TestServices;

    fn get(path: &str) -> ApiResponse {
        handle(&ApiRequest {
            method: "GET".to_string(),
            path: path.to_string(),
            query: String::new(),
            body: RawBody::new(Vec::new()),
            range: None,
            cancelled: Default::default(),
        })
    }

    #[test]
    fn the_shell_is_served_at_the_root_and_for_unknown_routes() {
        for path in ["/", "", "/index.html", "/library", "/item/abc"] {
            let response = get(path);
            assert_eq!(response.status, 200, "path {path}");
            assert!(response.content_type.starts_with("text/html"));
            assert!(String::from_utf8_lossy(&response.body).contains("<!doctype html>"));
        }
    }

    #[test]
    fn hashed_ui_assets_are_immutable_while_html_is_no_store_and_missing_assets_404() {
        let html_resp = get("/index.html");
        assert_eq!(html_resp.status, 200);
        assert_eq!(html_resp.cache_control, NO_STORE);
        assert_eq!(get("/").cache_control, NO_STORE);
        assert_eq!(get("/library").cache_control, NO_STORE);

        let html = String::from_utf8_lossy(&html_resp.body);
        let mut js_paths = Vec::new();
        let mut css_paths = Vec::new();
        for token in html.split('"') {
            if token.starts_with("/assets/") && token.ends_with(".js") {
                js_paths.push(token.to_string());
            } else if token.starts_with("/assets/") && token.ends_with(".css") {
                css_paths.push(token.to_string());
            }
        }
        assert!(
            !js_paths.is_empty(),
            "index.html must reference content-hashed /assets/*.js entry: {html}"
        );
        assert!(
            !css_paths.is_empty(),
            "index.html must reference content-hashed /assets/*.css stylesheet: {html}"
        );

        for path in &js_paths {
            let resp = get(path);
            assert_eq!(resp.status, 200, "asset {path}");
            assert!(resp.content_type.starts_with("text/javascript"), "{path}");
            assert_eq!(resp.cache_control, IMMUTABLE_CACHE, "{path}");
            assert!(matches!(resp.body, ResponseBody::Static(_)), "{path}");
            assert!(
                !String::from_utf8_lossy(&resp.body).contains("data:image/png;base64,"),
                "entry JS must not inline large base64 PNG app icon"
            );
        }
        for path in &css_paths {
            let resp = get(path);
            assert_eq!(resp.status, 200, "asset {path}");
            assert!(resp.content_type.starts_with("text/css"), "{path}");
            assert_eq!(resp.cache_control, IMMUTABLE_CACHE, "{path}");
            assert!(matches!(resp.body, ResponseBody::Static(_)), "{path}");
        }

        assert_eq!(get("/assets/does-not-exist-deadbeef.js").status, 404);
        assert_eq!(get("/assets/../index.html").status, 404);
    }

    pub(super) fn post(path: &str, body: &[u8]) -> ApiRequest {
        ApiRequest {
            method: "POST".to_string(),
            path: path.to_string(),
            query: String::new(),
            body: RawBody::new(body.to_vec()),
            range: None,
            cancelled: Default::default(),
        }
    }

    pub(super) fn send(fixture: &TestServices, request: &ApiRequest) -> ApiResponse {
        dispatch(request, || Ok(fixture.services.clone()))
    }

    #[test]
    fn status_sends_every_field_the_ui_type_declares() {
        let fixture = TestServices::signed_out();
        let response = send(
            &fixture,
            &ApiRequest {
                method: "GET".to_string(),
                path: "/api/status".to_string(),
                query: String::new(),
                body: RawBody::new(Vec::new()),
                range: None,
                cancelled: Default::default(),
            },
        );
        let body: Value = serde_json::from_slice(&response.body).expect("status json");
        for key in [
            "authenticated",
            "bootstrap",
            "deviceId",
            "expired",
            "lastSync",
            "library",
            "serverName",
            "serverUrl",
            "syncProgress",
            "syncing",
            "userId",
            "userName",
        ] {
            assert!(body.get(key).is_some(), "{key}");
        }
        assert_eq!(body["authenticated"], false);
    }

    pub(super) fn error_of(response: &ApiResponse) -> String {
        let body: Value = serde_json::from_slice(&response.body).expect("json error");
        body["error"].as_str().unwrap_or_default().to_string()
    }

    pub(super) fn silent_server() -> std::net::TcpListener {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("listener");
        listener.set_nonblocking(true).expect("nonblocking");
        listener
    }

    pub(super) fn server_url(listener: &std::net::TcpListener) -> String {
        format!("http://{}", listener.local_addr().expect("address"))
    }

    #[test]
    fn malformed_bodies_are_rejected_before_anything_reaches_jellyfin() {
        let server = silent_server();
        let fixture = TestServices::signed_in(&server_url(&server));
        let cases: [(&str, &[u8]); 10] = [
            (
                "/api/item/0a1b2c3d4e5f60718293a4b5c6d7e8f9/played",
                b"not json",
            ),
            ("/api/item/0a1b2c3d4e5f60718293a4b5c6d7e8f9/played", b"{}"),
            (
                "/api/item/0a1b2c3d4e5f60718293a4b5c6d7e8f9/played",
                br#"{"played":"false"}"#,
            ),
            (
                "/api/item/0a1b2c3d4e5f60718293a4b5c6d7e8f9/favorite",
                b"true",
            ),
            ("/api/play", br#"{"resume":true}"#),
            ("/api/play", br#"{"itemId":"item-1","quality":"8k"}"#),
            ("/api/auth/connect", b"{"),
            ("/api/player/command", br#"{"command":"set-mute"}"#),
            ("/api/player/command", br#"{"command":"toggle-shuffle"}"#),
            (
                "/api/player/command",
                br#"{"command":"set-video-aspect","aspect":"5:4"}"#,
            ),
        ];
        for (path, body) in cases {
            let response = send(&fixture, &post(path, body));
            let body = String::from_utf8_lossy(body);
            assert_eq!(response.status, 400, "{path} {body}");
            assert!(
                error_of(&response).starts_with("invalid request body"),
                "{path} {body}: {}",
                error_of(&response)
            );
        }
        assert_eq!(
            server.accept().expect_err("no request").kind(),
            std::io::ErrorKind::WouldBlock
        );
    }

    #[test]
    fn a_well_formed_unwatched_request_clears_the_played_state() {
        use std::io::{BufRead, BufReader, Write};

        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("listener");
        let fixture = TestServices::signed_in(&server_url(&listener));
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            let mut reader = BufReader::new(&mut stream);
            let mut request_line = String::new();
            let _ = reader.read_line(&mut request_line);
            loop {
                let mut line = String::new();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) if line == "\r\n" => break,
                    Ok(_) => {}
                }
            }
            drop(reader);
            let _ = stream.write_all(
                b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            );
            let _ = sender.send(request_line);
        });

        let response = send(
            &fixture,
            &post(
                "/api/item/0a1b2c3d4e5f60718293a4b5c6d7e8f9/played",
                br#"{"played":false}"#,
            ),
        );
        assert_eq!(response.status, 200, "{}", error_of(&response));
        let body: Value = serde_json::from_slice(&response.body).expect("json");
        assert_eq!(body, json!({ "played": false }));
        let request_line = receiver
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("Jellyfin request");
        assert!(
            request_line.starts_with("DELETE /UserPlayedItems/0a1b2c3d4e5f60718293a4b5c6d7e8f9"),
            "{request_line}"
        );
    }

    pub(super) fn read_request_with_headers(stream: &mut std::net::TcpStream) -> (String, String) {
        use std::io::{BufRead, BufReader, Read};

        let mut reader = BufReader::new(stream);
        let mut request_line = String::new();
        let _ = reader.read_line(&mut request_line);
        let mut headers = String::new();
        let mut length = 0;
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) if line == "\r\n" => break,
                Ok(_) => {
                    if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap_or(0);
                    }
                    headers.push_str(&line);
                }
            }
        }
        let mut body = vec![0; length];
        let _ = reader.read_exact(&mut body);
        (request_line, headers)
    }

    pub(super) fn read_request(stream: &mut std::net::TcpStream) -> String {
        read_request_with_headers(stream).0
    }

    pub(super) fn respond(stream: &mut std::net::TcpStream, status: &str, body: &str) {
        use std::io::Write;
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }

    pub(super) fn login_as(
        fixture: &TestServices,
        listener: std::net::TcpListener,
        url: &str,
        user_id: &str,
        name: &str,
    ) {
        let user_id_owned = user_id.to_string();
        let name_owned = name.to_string();
        let server = std::thread::spawn(move || {
            let (mut info, _) = listener.accept().expect("info");
            let _ = read_request_with_headers(&mut info);
            respond(
                &mut info,
                "200 OK",
                r#"{"ServerName":"Server","Version":"12.4.0"}"#,
            );
            let (mut login, _) = listener.accept().expect("login");
            let _ = read_request_with_headers(&mut login);
            let payload = serde_json::json!({
                "AccessToken": format!("{user_id_owned}-token"),
                "ServerId": "server",
                "User": {
                    "Id": user_id_owned,
                    "Name": name_owned,
                    "Policy": { "IsAdministrator": false },
                },
            });
            respond(&mut login, "200 OK", &payload.to_string());
        });
        fixture
            .services
            .session
            .login(url, user_id, "secret")
            .expect("sign in test user");
        server.join().expect("server");
    }

    fn movie_row(fixture: &TestServices, id: &str) {
        let dto = serde_json::from_value(json!({ "Id": id, "Name": "Kept", "Type": "Movie" }))
            .expect("dto");
        fixture
            .services
            .library
            .ingest_page(&crate::jellyfin::session::Live::for_test(), &[dto])
            .expect("ingest");
    }

    #[test]
    fn a_watch_state_answer_after_sign_out_leaves_the_kept_cache_alone() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("listener");
        let fixture = TestServices::signed_in(&server_url(&listener));
        movie_row(&fixture, "f9e8d7c6b5a4938271605f4e3d2c1b0a");
        let (reached_tx, reached_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("write request");
            let request_line = read_request(&mut stream);
            reached_tx.send(()).expect("signal");
            release_rx.recv().expect("release");
            respond(&mut stream, "204 No Content", "");
            request_line
        });
        let services = fixture.services.clone();
        let worker = std::thread::spawn(move || {
            dispatch(
                &post(
                    "/api/item/f9e8d7c6b5a4938271605f4e3d2c1b0a/played",
                    br#"{"played":true}"#,
                ),
                || Ok(services.clone()),
            )
        });
        reached_rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("the write reached the server");
        fixture
            .services
            .session
            .clear_local(false)
            .expect("sign out, keeping the cache");
        release_tx.send(()).expect("release");

        let response = worker.join().expect("worker");
        assert_eq!(response.status, 409);
        let body: serde_json::Value = serde_json::from_slice(&response.body).expect("json");
        assert_eq!(body["accountChanged"], true);
        assert!(
            server
                .join()
                .expect("server")
                .starts_with("POST /UserPlayedItems/f9e8d7c6b5a4938271605f4e3d2c1b0a")
        );
        let row = fixture
            .services
            .library
            .item("f9e8d7c6b5a4938271605f4e3d2c1b0a")
            .expect("item")
            .expect("kept row");
        assert!(!row.summary.played);
    }

    #[test]
    fn a_late_401_from_the_previous_account_does_not_expire_the_next_one() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("listener");
        let url = server_url(&listener);
        let fixture = TestServices::signed_in(&url);
        let (reached_tx, reached_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let server = std::thread::spawn(move || {
            let mut held_stale = Vec::new();
            let mut stale_line = String::new();
            let mut login_line = String::new();
            let mut signaled = false;
            while stale_line.is_empty() || login_line.is_empty() || held_stale.len() < 2 {
                let (mut stream, _) = listener.accept().expect("request");
                let line = read_request(&mut stream);
                if line.starts_with("GET /Items/") && line.contains("/LocalTrailers") {
                    stale_line = line;
                    held_stale.push(stream);
                    if !signaled {
                        signaled = true;
                        reached_tx.send(()).expect("signal");
                    }
                } else if line.starts_with("GET /Items?") {
                    held_stale.push(stream);
                } else if line.starts_with("GET /System/Info/Public") {
                    respond(
                        &mut stream,
                        "200 OK",
                        include_str!("../../../fixtures/jellyfin/public-info/12.4.0.json"),
                    );
                } else if line.starts_with("POST /Users/AuthenticateByName") {
                    login_line = line;
                    respond(
                        &mut stream,
                        "200 OK",
                        r#"{"AccessToken":"bob-token","ServerId":"server","User":{"Id":"bob","Name":"Bob","Policy":{"IsAdministrator":true}}}"#,
                    );
                } else {
                    panic!("unexpected request in test: {line}");
                }
            }
            release_rx.recv().expect("release");
            for mut stream in held_stale {
                respond(&mut stream, "401 Unauthorized", "");
            }
            (stale_line, login_line)
        });
        let services = fixture.services.clone();
        let worker = std::thread::spawn(move || {
            let request = ApiRequest {
                method: "GET".to_string(),
                ..post("/api/item/f9e8d7c6b5a4938271605f4e3d2c1b0a/trailer", b"")
            };
            dispatch(&request, || Ok(services.clone()))
        });
        reached_rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("the stale request reached the server");
        fixture
            .services
            .session
            .login(&url, "bob", "secret")
            .expect("switch to Bob");
        release_tx.send(()).expect("release");

        let response = worker.join().expect("worker");
        assert_eq!(response.status, 409);
        let body: serde_json::Value = serde_json::from_slice(&response.body).expect("json");
        assert_eq!(body["accountChanged"], true);
        let (stale_line, login_line) = server.join().expect("server");
        assert!(
            stale_line.starts_with("GET /Items/f9e8d7c6b5a4938271605f4e3d2c1b0a/LocalTrailers"),
            "{stale_line}"
        );
        assert!(
            login_line.starts_with("POST /Users/AuthenticateByName"),
            "{login_line}"
        );
        let session = &fixture.services.session;
        assert!(session.is_authenticated());
        assert_eq!(session.status().user_id.as_deref(), Some("bob"));
        assert!(!session.status().expired);
    }

    #[test]
    fn player_commands_are_decoded_before_the_player_is_asked() {
        let fixture = TestServices::signed_out();
        let command = |body: &[u8]| send(&fixture, &post("/api/player/command", body));
        let response = command(br#"{"command":"set-mute","mute":true}"#);
        assert_eq!(response.status, 503, "{}", error_of(&response));
        let response = command(br#"{"command":"set-subtitle-track","subtitleTrack":null}"#);
        assert_eq!(response.status, 503, "{}", error_of(&response));
        let response = command(br#"{"command":"set-subtitle-scale","scale":0}"#);
        assert_eq!(response.status, 400);
    }

    #[test]
    fn a_request_without_a_body_takes_the_endpoint_defaults() {
        let _guard = crate::jellyfin::playback_reporter::playstate_test_lock();
        let fixture = TestServices::signed_out();
        let response = send(&fixture, &post("/api/auth/logout", b""));
        assert_eq!(response.status, 200, "{}", error_of(&response));
    }

    #[test]
    fn api_errors_carry_the_session_expiry_flag() {
        use crate::jellyfin::api::ApiError;
        let response = ApiResponse::from_api_error(&ApiError::Unauthorized);
        assert_eq!(response.status, 401);
        let body: serde_json::Value = serde_json::from_slice(&response.body).expect("json");
        assert_eq!(body["expired"], true);

        let response = ApiResponse::from_api_error(&ApiError::Status { status: 404 });
        assert_eq!(response.status, 404);
        let body: serde_json::Value = serde_json::from_slice(&response.body).expect("json");
        assert_eq!(body["expired"], false);
    }
}
