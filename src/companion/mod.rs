use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::app::services::ShellBridge;
use crate::collections::{ProviderReadiness, ProviderResult};
use crate::jellyfin::api::auth;
use crate::jellyfin::api::items;
use crate::jellyfin::api::{ApiError, JellyfinClient};
use crate::jellyfin::session::{Live, Scoped, Session, SessionScope, Stale};
use crate::jellyfin::version::{ServerTooOld, ServerVersion};
use crate::library::{CatalogKind, Library};

#[cfg(test)]
mod answers;
mod features;
mod living;
mod manifest;
mod seerr;
mod status;
pub use features::CompanionFeature;
use features::MINIMUM_COMPANION;
pub use living::{
    LivingArrivalsResponse, LivingLandedResponse, LivingMovieResponse, LivingSeriesResponse,
    LivingSeriesStatusesResponse, MAX_LANDED_ID_CHARS, MAX_LANDED_IDS, landed_items,
};
pub use seerr::{MAX_COMPANY_QUERY_CHARS, SeerrCompanyPage, SeerrNetworkList};
pub use status::{CompanionInfo, CompanionStatus, CompanionUpdate};
use status::{MAX_API_VERSION, MIN_API_VERSION, ReportedInfo};

const FAILED_PROBE_RETRY: Duration = Duration::from_secs(30);
const SUCCESSFUL_PROBE_REUSE: Duration = Duration::from_secs(5 * 60);
pub const MINIMUM_SERVER: ServerVersion = ServerVersion::new(12, 0, 0);

#[derive(Debug, Clone, Default)]
struct ProbeState {
    checked: bool,
    info: Option<CompanionInfo>,
    error: Option<String>,
    server_too_old: Option<ServerTooOld>,
    checked_at: Option<Instant>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct CollectionCapabilities {
    readiness: ProviderReadiness,
    franchises: bool,
    reachable: bool,
}

impl CollectionCapabilities {
    const fn any_provider(&self) -> bool {
        self.readiness.tmdb || self.readiness.mdblist || self.franchises
    }

    const fn improved_over(&self, previous: &Self) -> bool {
        if !self.reachable || !self.any_provider() {
            return false;
        }
        !previous.reachable
            || (self.readiness.tmdb && !previous.readiness.tmdb)
            || (self.readiness.mdblist && !previous.readiness.mdblist)
            || (self.franchises && !previous.franchises)
    }
}

impl ProbeState {
    fn collection_capabilities(&self) -> CollectionCapabilities {
        let Some(info) = self.info.as_ref() else {
            return CollectionCapabilities::default();
        };
        let collection_experience = info.supports(CompanionFeature::CollectionExperienceV1);
        let readiness = if collection_experience {
            ProviderReadiness {
                tmdb: info.services.get("tmdb").copied().unwrap_or(false),
                mdblist: info.services.get("mdblist").copied().unwrap_or(false),
            }
        } else {
            ProviderReadiness::default()
        };
        CollectionCapabilities {
            readiness,
            franchises: collection_experience
                && info.supports(CompanionFeature::FranchiseMembershipsV1),
            reachable: self.error.is_none() && info.is_compatible(),
        }
    }

    fn reusable(&self) -> bool {
        if !self.checked {
            return false;
        }
        let lifetime = if self.error.is_some() {
            FAILED_PROBE_RETRY
        } else {
            SUCCESSFUL_PROBE_REUSE
        };
        self.checked_at
            .is_some_and(|checked_at| checked_at.elapsed() < lifetime)
    }
}

pub struct CompanionSession {
    session: Arc<Session>,
    library: Arc<Library>,
    shell: Arc<ShellBridge>,
    state: RwLock<ProbeState>,
    probe_running: Mutex<bool>,
    probe_finished: Condvar,
}

impl CompanionSession {
    pub fn new(session: Arc<Session>, library: Arc<Library>, shell: Arc<ShellBridge>) -> Self {
        Self {
            session,
            library,
            shell,
            state: RwLock::new(ProbeState::default()),
            probe_running: Mutex::new(false),
            probe_finished: Condvar::new(),
        }
    }

    pub fn probe(&self, force: bool) -> Result<Option<CompanionInfo>, ApiError> {
        let mut running = self
            .probe_running
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        while *running {
            running = self
                .probe_finished
                .wait(running)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
        }
        *running = true;
        drop(running);
        let result = self.probe_inner(force);
        *self
            .probe_running
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = false;
        self.probe_finished.notify_all();
        result
    }

    fn probe_inner(&self, force: bool) -> Result<Option<CompanionInfo>, ApiError> {
        if !force {
            let state = self.read();
            if state.reusable() {
                return Ok(state.info);
            }
        }

        if !self.session.is_authenticated() {
            self.replace(ProbeState {
                checked: true,
                info: None,
                error: None,
                server_too_old: None,
                checked_at: Some(Instant::now()),
            });
            return Ok(None);
        }

        let scope = self.session.scope()?;
        match scope
            .fetch(|client, _| client.companion_get_info_json::<ReportedInfo>("/MediaFlick/info"))
        {
            Ok(info) => {
                let info = self.replace_scoped(&scope, |live| {
                    let info: CompanionInfo = live
                        .open(info)
                        .map_err(|Stale| ApiError::AccountChanged)?
                        .into();
                    let compatible = info.is_compatible();
                    let state = ProbeState {
                        checked: true,
                        error: (!compatible).then(|| {
                            format!(
                                "the MediaFlick Companion {} (API {}) does not work with this app, which needs {MINIMUM_COMPANION} or newer and API {MIN_API_VERSION}–{MAX_API_VERSION}",
                                info.plugin_version, info.api_version
                            )
                        }),
                        info: Some(info.clone()),
                        server_too_old: None,
                        checked_at: Some(Instant::now()),
                    };
                    Ok((state, info))
                })?;
                tracing::info!(
                    target: "companion",
                    plugin_version = %info.plugin_version,
                    api_version = info.api_version,
                    compatible = info.is_compatible(),
                    "probed the MediaFlick Companion plugin"
                );
                Ok(Some(info))
            }
            Err(ApiError::Status { status: 404 } | ApiError::Remote { status: 404, .. }) => {
                let server = scope
                    .fetch(|client, _| auth::public_system_info(client))
                    .inspect_err(|error| {
                        tracing::debug!(target: "companion", "could not read the server version: {error}");
                    });
                self.replace_scoped(&scope, |live| {
                    let server_too_old = match server {
                        Ok(server) => live
                            .open(server)
                            .map_err(|Stale| ApiError::AccountChanged)?
                            .version
                            .and_then(|version| version.short_of(MINIMUM_SERVER)),
                        Err(_) => None,
                    };
                    let state = ProbeState {
                        checked: true,
                        info: None,
                        error: None,
                        server_too_old,
                        checked_at: Some(Instant::now()),
                    };
                    Ok((state, ()))
                })?;
                tracing::debug!(target: "companion", "the server has no companion plugin");
                Ok(None)
            }
            Err(error) => {
                let previous = self.read();
                self.replace_scoped(&scope, |_live| {
                    let state = ProbeState {
                        checked: true,
                        info: previous.info,
                        error: Some(
                            "the MediaFlick Companion plugin could not be reached".to_string(),
                        ),
                        server_too_old: previous.server_too_old,
                        checked_at: Some(Instant::now()),
                    };
                    Ok((state, ()))
                })?;
                Err(self.session.scoped_error(&scope, error))
            }
        }
    }

    pub fn clear(&self) {
        self.replace(ProbeState::default());
    }

    pub fn supports(&self, feature: CompanionFeature) -> bool {
        self.read()
            .info
            .as_ref()
            .is_some_and(|info| info.supports(feature))
    }

    pub fn status(&self) -> CompanionStatus {
        let state = self.read();
        CompanionStatus::new(state.checked, state.info, state.error, state.server_too_old)
    }

    pub fn update(&self) -> Result<CompanionUpdate, ApiError> {
        let Some(info) = self.probe(false)? else {
            return Ok(CompanionUpdate::Unknown);
        };
        let scope = self.session.scope()?;
        let server = self.fetch(&scope, |client, _| auth::public_system_info(client))?;
        let Some(server) = server.version else {
            return Ok(CompanionUpdate::Unknown);
        };
        let newest = manifest::newest_for(&server.to_string()).unwrap_or_else(|error| {
            tracing::warn!(target: "companion", "could not check for a newer MediaFlick Companion: {error}");
            None
        });
        Ok(CompanionUpdate::from_newest(&info.plugin_version, newest))
    }

    pub fn ratings_v1(
        &self,
        scope: &SessionScope,
        body: &Value,
    ) -> Result<Scoped<Value>, ApiError> {
        let _ = self.probe(false);
        if !self.supports(CompanionFeature::RatingsV1) {
            return Err(ApiError::NotConfigured);
        }
        scope.fetch(|client, _| {
            client.companion_post_ratings_json_once("/MediaFlick/ratings/v1/batch", body)
        })
    }

    pub fn calendar(
        &self,
        scope: &SessionScope,
        start: &str,
        end: &str,
    ) -> Result<Value, ApiError> {
        let _ = self.probe(false);
        if self.supports(CompanionFeature::Calendar) {
            let mut value: Value = self.fetch(scope, |client, _| {
                client.companion_get_json(
                    "/MediaFlick/calendar",
                    &[("start", start.to_string()), ("end", end.to_string())],
                )
            })?;
            join_calendar(&self.library, &mut value)?;
            return Ok(value);
        }
        self.fallback_calendar(scope, start, end)
    }

    pub fn collection_readiness(&self, force: bool) -> ProviderReadiness {
        if self.probe(force).is_err() {
            return ProviderReadiness::default();
        }
        self.cached_collection_readiness()
    }

    pub fn cached_collection_readiness(&self) -> ProviderReadiness {
        let info = self.read().info;
        let Some(info) =
            info.filter(|info| info.supports(CompanionFeature::CollectionExperienceV1))
        else {
            return ProviderReadiness::default();
        };
        ProviderReadiness {
            tmdb: info.services.get("tmdb").copied().unwrap_or(false),
            mdblist: info.services.get("mdblist").copied().unwrap_or(false),
        }
    }

    pub fn preview_collection(
        &self,
        scope: &SessionScope,
        body: &Value,
    ) -> Result<ProviderResult, ApiError> {
        self.collection_operation(scope, "preview", body)
    }

    pub fn refresh_collection(
        &self,
        scope: &SessionScope,
        body: &Value,
    ) -> Result<ProviderResult, ApiError> {
        self.collection_operation(scope, "results", body)
    }

    pub fn resolve_franchises(
        &self,
        scope: &SessionScope,
        tmdb_ids: &[u64],
        collection_ids: &[u64],
    ) -> Result<Value, ApiError> {
        self.require_collection_experience()?;
        self.require_capability(
            CompanionFeature::FranchiseMembershipsV1,
            "MediaFlick Companion does not provide movie franchise membership refresh",
        )?;
        self.fetch(scope, |client, _| {
            client.companion_post_json_once(
                "/MediaFlick/collection-experience/v1/franchises",
                &json!({ "tmdbIds": tmdb_ids, "collectionIds": collection_ids }),
            )
        })
    }

    pub fn search_public_lists(
        &self,
        scope: &SessionScope,
        query: &str,
    ) -> Result<Value, ApiError> {
        self.collection_json_operation(scope, "mdblist/search", &json!({ "query": query }))
    }

    pub fn validate_public_list(
        &self,
        scope: &SessionScope,
        selector: &str,
    ) -> Result<Value, ApiError> {
        self.collection_json_operation(scope, "mdblist/validate", &json!({ "selector": selector }))
    }

    pub fn resolve_collection_identities(
        &self,
        scope: &SessionScope,
        items: &Value,
    ) -> Result<Value, ApiError> {
        self.collection_json_operation(scope, "identities", &json!({ "items": items }))
    }

    pub fn collection_artwork(
        &self,
        scope: &SessionScope,
        size: &str,
        path: &str,
    ) -> Result<(Vec<u8>, String), ApiError> {
        self.require_collection_experience()?;
        self.fetch(scope, |client, _| {
            client.companion_get_bytes(
                "/MediaFlick/collection-experience/v1/artwork",
                &[("size", size.to_string()), ("path", path.to_string())],
            )
        })
    }

    fn collection_operation(
        &self,
        scope: &SessionScope,
        operation: &str,
        body: &Value,
    ) -> Result<ProviderResult, ApiError> {
        let value = self.collection_json_operation(scope, operation, body)?;
        serde_json::from_value(value).map_err(|error| {
            ApiError::Decode(format!("invalid collection provider response: {error}"))
        })
    }

    fn collection_json_operation(
        &self,
        scope: &SessionScope,
        operation: &str,
        body: &Value,
    ) -> Result<Value, ApiError> {
        self.require_collection_experience()?;
        self.fetch(scope, |client, _| {
            client.companion_post_json_once(
                &format!("/MediaFlick/collection-experience/v1/{operation}"),
                body,
            )
        })
    }

    fn require_collection_experience(&self) -> Result<(), ApiError> {
        self.probe(false)?;
        if self.supports(CompanionFeature::CollectionExperienceV1) {
            Ok(())
        } else {
            Err(ApiError::NotConfigured)
        }
    }

    fn fallback_calendar(
        &self,
        scope: &SessionScope,
        start: &str,
        end: &str,
    ) -> Result<Value, ApiError> {
        let response = self.fetch(scope, |client, user_id| {
            items::fetch_upcoming(client, user_id, 500)
        })?;
        let cached_kind = |item_id: &str| {
            self.library.catalog_kind(item_id).unwrap_or_else(|error| {
                tracing::warn!(target: "companion", item_id, "could not read a cached item kind: {error}");
                None
            })
        };
        let entries = response
            .items
            .iter()
            .filter_map(|item| {
                let date = item.premiere_date.as_deref()?.get(..10)?;
                if date < start || date > end {
                    return None;
                }
                let library_item_id = cached_kind(&item.id).is_some().then(|| item.id.clone());
                let series_library_item_id = item.series_id.as_ref().and_then(|series_id| {
                    matches!(cached_kind(series_id), Some(CatalogKind::Series))
                        .then(|| series_id.clone())
                });
                Some(json!({
                    "kind": "episode",
                    "date": date,
                    "dateKind": "air",
                    "title": item.display_name(),
                    "seriesTitle": item.series_name,
                    "season": item.parent_index_number,
                    "episode": item.index_number,
                    "tmdbId": item.provider_id("Tmdb").and_then(|id| id.parse::<i64>().ok()),
                    "tvdbId": item.provider_id("Tvdb").and_then(|id| id.parse::<i64>().ok()),
                    "seriesTmdbId": Value::Null,
                    "seriesTvdbId": Value::Null,
                    "monitored": true,
                    "hasFile": library_item_id.is_some(),
                    "posterPath": Value::Null,
                    "libraryItemId": library_item_id,
                    "seriesLibraryItemId": series_library_item_id,
                }))
            })
            .collect::<Vec<_>>();
        Ok(json!({
            "entries": entries,
            "refreshedAt": Value::Null,
            "sources": {
                "jellyfin": {
                    "enabled": true,
                    "available": true,
                    "stale": false,
                    "refreshedAt": Value::Null,
                    "error": Value::Null,
                }
            },
            "windowStart": start,
            "windowEnd": end,
            "provider": "metadata",
        }))
    }

    fn read(&self) -> ProbeState {
        self.state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    fn replace(&self, state: ProbeState) {
        *self
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = state;
    }

    fn replace_scoped<T>(
        &self,
        scope: &SessionScope,
        build: impl FnOnce(&Live) -> Result<(ProbeState, T), ApiError>,
    ) -> Result<T, ApiError> {
        let (changed, answer) = self.session.commit_if_current(
            scope,
            || ApiError::AccountChanged,
            |live| {
                let (state, answer) = build(live)?;
                let previous = self.read().collection_capabilities();
                let next = state.collection_capabilities();
                self.replace(state);
                let improved = next.improved_over(&previous);
                if improved
                    && let Err(error) =
                        crate::collections::snapshots::SnapshotRepository::new(&self.library)
                            .clear_failure_backoff(live.account())
                {
                    tracing::warn!(
                        target: "companion",
                        "could not clear collection refresh backoff after probe update: {error}"
                    );
                }
                Ok((previous.readiness != next.readiness || improved, answer))
            },
        )?;
        if changed {
            self.shell.collections_changed();
        }
        Ok(answer)
    }

    fn fetch<T>(
        &self,
        scope: &SessionScope,
        call: impl FnOnce(&JellyfinClient, &str) -> Result<T, ApiError>,
    ) -> Result<T, ApiError> {
        self.session.fetch_current(scope, call)
    }

    fn require_capability(&self, feature: CompanionFeature, message: &str) -> Result<(), ApiError> {
        self.probe(false)?;
        if self.supports(feature) {
            return Ok(());
        }
        Err(ApiError::Remote {
            status: 409,
            message: message.to_string(),
        })
    }
}

fn join_calendar(library: &Library, value: &mut Value) -> Result<(), ApiError> {
    let Some(entries) = value["entries"].as_array_mut() else {
        return Ok(());
    };
    let kinds = entries.iter().map(calendar_kind).collect::<Vec<_>>();
    let mut tmdb_by_kind: HashMap<CatalogKind, Vec<String>> = HashMap::new();
    let mut tvdb_by_kind: HashMap<CatalogKind, Vec<String>> = HashMap::new();
    for (entry, kind) in entries.iter().zip(&kinds) {
        let Some(kind) = *kind else {
            continue;
        };
        if let Some(id) = entry["tmdbId"].as_i64() {
            tmdb_by_kind.entry(kind).or_default().push(id.to_string());
        }
        if let Some(id) = entry["tvdbId"].as_i64() {
            tvdb_by_kind.entry(kind).or_default().push(id.to_string());
        }
        if kind == CatalogKind::Episode {
            if let Some(id) = entry["seriesTmdbId"].as_i64() {
                tmdb_by_kind
                    .entry(CatalogKind::Series)
                    .or_default()
                    .push(id.to_string());
            }
            if let Some(id) = entry["seriesTvdbId"].as_i64() {
                tvdb_by_kind
                    .entry(CatalogKind::Series)
                    .or_default()
                    .push(id.to_string());
            }
        }
    }
    let mut resolved: HashMap<(CatalogKind, String), String> = HashMap::new();
    for kind in [
        CatalogKind::Movie,
        CatalogKind::Episode,
        CatalogKind::Series,
    ] {
        for (id, item) in
            library.ids_by_tmdb(kind, tmdb_by_kind.get(&kind).map_or(&[], Vec::as_slice))?
        {
            resolved.insert((kind, format!("tmdb:{id}")), item);
        }
        for (id, item) in
            library.ids_by_tvdb(kind, tvdb_by_kind.get(&kind).map_or(&[], Vec::as_slice))?
        {
            resolved.insert((kind, format!("tvdb:{id}")), item);
        }
    }
    let find = |kind: CatalogKind, tmdb: &Value, tvdb: &Value| {
        tmdb.as_i64()
            .and_then(|id| resolved.get(&(kind, format!("tmdb:{id}"))))
            .or_else(|| {
                tvdb.as_i64()
                    .and_then(|id| resolved.get(&(kind, format!("tvdb:{id}"))))
            })
            .cloned()
    };
    for (entry, kind) in entries.iter_mut().zip(kinds) {
        let item = kind.and_then(|kind| find(kind, &entry["tmdbId"], &entry["tvdbId"]));
        let series_item = (kind == Some(CatalogKind::Episode))
            .then(|| {
                find(
                    CatalogKind::Series,
                    &entry["seriesTmdbId"],
                    &entry["seriesTvdbId"],
                )
            })
            .flatten();
        entry["libraryItemId"] = item.map_or(Value::Null, Value::String);
        entry["seriesLibraryItemId"] = series_item.map_or(Value::Null, Value::String);
    }
    Ok(())
}

fn calendar_kind(entry: &Value) -> Option<CatalogKind> {
    match entry["kind"].as_str()? {
        "movie" => Some(CatalogKind::Movie),
        "episode" => Some(CatalogKind::Episode),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use super::{CompanionFeature, CompanionSession, MINIMUM_SERVER, ProbeState, join_calendar};
    use crate::jellyfin::api::model::BaseItemDto;
    use crate::jellyfin::session::Session;
    use crate::jellyfin::version::ServerVersion;
    use crate::library::Library;
    use serde_json::json;

    #[test]
    fn minimum_server_is_the_jellyfin_the_plugin_builds_against() {
        let project = include_str!(
            "../../plugin/src/Jellyfin.Plugin.MediaFlick/Jellyfin.Plugin.MediaFlick.csproj"
        );
        let controller = project
            .split(r#"Include="Jellyfin.Controller" Version=""#)
            .nth(1)
            .and_then(|rest| rest.split('"').next());
        assert_eq!(
            controller.and_then(ServerVersion::parse),
            Some(MINIMUM_SERVER)
        );
    }

    fn companion_at(server_url: String) -> (Arc<Session>, CompanionSession) {
        let library = Arc::new(Library::open_in_memory().expect("library"));
        let mut credentials = library.credentials();
        credentials.server_url = Some(server_url);
        credentials.server_id = Some("server".to_string());
        credentials.user_id = Some("user".to_string());
        credentials.token = Some("token".to_string());
        library.save_credentials(&credentials).expect("credentials");
        let session = Arc::new(Session::restore(library.clone(), Arc::default()));
        let companion = CompanionSession::new(session.clone(), library, Arc::default());
        (session, companion)
    }

    struct ScriptedServer {
        url: String,
        routes: Arc<Mutex<Vec<Route>>>,
        paths: Arc<Mutex<Vec<String>>>,
        stop: Arc<AtomicBool>,
    }

    type Route = (&'static str, u16, String);

    impl ScriptedServer {
        fn start(status: u16, body: &str) -> Self {
            Self::serve(vec![("/", status, body.to_string())])
        }

        fn serve(routes: Vec<Route>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").expect("listener");
            listener
                .set_nonblocking(true)
                .expect("nonblocking listener");
            let server = Self {
                url: format!("http://{}", listener.local_addr().expect("address")),
                routes: Arc::new(Mutex::new(routes)),
                paths: Arc::default(),
                stop: Arc::default(),
            };
            let (routes, paths, stop) = (
                server.routes.clone(),
                server.paths.clone(),
                server.stop.clone(),
            );
            std::thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    let Ok((mut stream, _)) = listener.accept() else {
                        std::thread::sleep(Duration::from_millis(5));
                        continue;
                    };
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let mut reader = BufReader::new(&mut stream);
                    let mut line = String::new();
                    let _ = reader.read_line(&mut line);
                    let path = line.split(' ').nth(1).unwrap_or("").to_string();
                    line.clear();
                    while reader.read_line(&mut line).is_ok_and(|read| read > 0) && line != "\r\n" {
                        line.clear();
                    }
                    drop(reader);
                    let (_, status, body) = routes
                        .lock()
                        .expect("routes")
                        .iter()
                        .find(|(prefix, ..)| path.starts_with(prefix))
                        .cloned()
                        .unwrap_or(("/", 404, String::new()));
                    paths.lock().expect("paths").push(path);
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {status} Scripted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                }
            });
            server
        }

        fn respond(&self, status: u16, body: &str) {
            *self.routes.lock().expect("routes") = vec![("/", status, body.to_string())];
        }

        fn requests(&self) -> usize {
            self.paths.lock().expect("paths").len()
        }

        fn was_asked_for(&self, prefix: &str) -> bool {
            let paths = self.paths.lock().expect("paths");
            paths.iter().any(|path| path.starts_with(prefix))
        }
    }

    impl Drop for ScriptedServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
        }
    }

    fn age_last_probe(companion: &CompanionSession, by: Duration) {
        let state = companion.read();
        companion.replace(ProbeState {
            checked_at: state.checked_at.and_then(|at| at.checked_sub(by)),
            ..state
        });
    }

    #[test]
    fn failed_probes_are_retried_and_successes_refreshed_after_a_while() {
        const MUCH_LATER: Duration = Duration::from_secs(10 * 60);
        let server = ScriptedServer::start(503, "");
        let (session, companion) = companion_at(server.url.clone());

        assert!(companion.probe(false).is_err());
        let requests = server.requests();
        assert!(requests > 0);
        let _ = companion.probe(false);
        assert_eq!(server.requests(), requests);
        assert!(session.is_authenticated());

        server.respond(
            200,
            r#"{"pluginVersion":"0.2.3","apiVersion":1,"capabilities":["calendar"]}"#,
        );
        age_last_probe(&companion, MUCH_LATER);
        assert!(companion.probe(false).expect("retried probe").is_some());
        assert!(companion.supports(CompanionFeature::Calendar));
        let requests = server.requests();
        assert!(companion.probe(false).expect("reused probe").is_some());
        assert_eq!(server.requests(), requests);

        server.respond(404, "");
        age_last_probe(&companion, MUCH_LATER);
        assert!(companion.probe(false).expect("refreshed probe").is_none());
        assert!(!companion.supports(CompanionFeature::Calendar));
    }

    #[test]
    fn a_limited_account_gets_jellyfins_calendar_even_from_a_companion_that_would_answer() {
        for (limited, provider, title) in [
            (false, "plugin", "Server-wide film"),
            (true, "metadata", "Visible episode"),
        ] {
            let server = ScriptedServer::serve(vec![
                (
                    "/MediaFlick/info",
                    200,
                    json!({
                        "pluginVersion": "0.2.3",
                        "apiVersion": 1,
                        "capabilities": ["calendar"],
                        "services": { "radarr": true },
                        "livingLibraryRestricted": limited
                    })
                    .to_string(),
                ),
                (
                    "/MediaFlick/calendar",
                    200,
                    json!({
                        "entries": [{ "kind": "movie", "date": "2026-08-02", "title": "Server-wide film" }],
                        "provider": "plugin"
                    })
                    .to_string(),
                ),
                (
                    "/Shows/Upcoming",
                    200,
                    json!({ "Items": [{
                        "Id": "episode-1",
                        "Name": "Visible episode",
                        "Type": "Episode",
                        "PremiereDate": "2026-08-03T00:00:00Z"
                    }] })
                    .to_string(),
                ),
            ]);
            let (session, companion) = companion_at(server.url.clone());
            let scope = session.scope().expect("scope");

            let calendar = companion
                .calendar(&scope, "2026-08-01", "2026-08-31")
                .expect("calendar");

            assert_eq!(calendar["provider"], provider);
            assert_eq!(calendar["entries"].as_array().map(Vec::len), Some(1));
            assert_eq!(calendar["entries"][0]["title"], title);
            assert_eq!(server.was_asked_for("/MediaFlick/calendar"), !limited);
        }
    }

    #[test]
    fn calendar_join_keeps_episode_and_series_library_identity() {
        let library = Library::open_in_memory().expect("library");
        let items = [
            serde_json::from_str::<BaseItemDto>(
                r#"{"Id":"series-1","Name":"Severance","Type":"Series","ProviderIds":{"Tvdb":"371980"}}"#,
            )
            .expect("series"),
            serde_json::from_str::<BaseItemDto>(
                r#"{"Id":"episode-1","Name":"The We We Are","Type":"Episode","SeriesId":"series-1","ProviderIds":{"Tvdb":"1234"}}"#,
            )
            .expect("episode"),
        ];
        library
            .upsert_page(&crate::jellyfin::session::Live::for_test(), &items)
            .expect("seed");
        let mut calendar = json!({
            "entries": [{
                "kind": "episode",
                "tvdbId": 1234,
                "seriesTvdbId": 371980
            }]
        });

        join_calendar(&library, &mut calendar).expect("join");

        assert_eq!(calendar["entries"][0]["libraryItemId"], "episode-1");
        assert_eq!(calendar["entries"][0]["seriesLibraryItemId"], "series-1");
    }
}
