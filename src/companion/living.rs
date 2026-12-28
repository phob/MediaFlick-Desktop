use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use crate::jellyfin::api::ApiError;
use crate::jellyfin::session::SessionScope;
use crate::library::{CatalogKind, Library};

use super::CompanionSession;

pub const LIVING_LIBRARY: &str = "living-library-v1";
pub const MAX_LANDED_IDS: usize = 100;
pub const MAX_LANDED_ID_CHARS: usize = 64;
const LIVING_SERIES_STATUSES: &str = "living-series-statuses-v1";
const UNSUPPORTED: &str = "the MediaFlick Companion plugin does not provide the living library";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub enum LivingArrivalKind {
    Movie,
    Episode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub enum LivingArrivalStatus {
    Downloading,
    Importing,
    Stalled,
    Queued,
    Warning,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, ts_rs::TS)]
pub enum LivingStatusHint {
    #[serde(rename = "Waiting for import")]
    WaitingForImport,
    #[serde(rename = "Import needs review")]
    ImportNeedsReview,
    #[serde(rename = "Download stalled")]
    DownloadStalled,
    #[serde(rename = "Download failed")]
    DownloadFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub enum LivingEpisodeState {
    Available,
    Downloading,
    Importing,
    Stalled,
    Queued,
    Upcoming,
    Missing,
    Unmonitored,
}

#[derive(Debug, Clone, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LivingArrival {
    pub id: String,
    pub kind: LivingArrivalKind,
    pub title: String,
    #[serde(default)]
    pub series_title: Option<String>,
    #[serde(default)]
    pub season_number: Option<i64>,
    #[serde(default)]
    pub episode_number: Option<i64>,
    #[serde(default)]
    pub tmdb_id: Option<i64>,
    #[serde(default)]
    pub tvdb_id: Option<i64>,
    pub status: LivingArrivalStatus,
    pub progress: f64,
    #[serde(default)]
    pub eta_seconds: Option<i64>,
    #[serde(default)]
    pub quality: Option<String>,
    #[serde(default)]
    pub status_hint: Option<LivingStatusHint>,
    #[serde(default)]
    pub poster_path: Option<String>,
    #[serde(default)]
    pub library_item_id: Option<String>,
    #[serde(default)]
    pub series_library_item_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LivingSourceStatus {
    pub enabled: bool,
    pub available: bool,
    pub stale: bool,
    #[serde(default)]
    pub refreshed_at: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LivingArrivalsResponse {
    #[serde(default)]
    pub available: bool,
    pub items: Vec<LivingArrival>,
    #[serde(default)]
    pub refreshed_at: Option<String>,
    #[serde(default)]
    pub sources: BTreeMap<String, LivingSourceStatus>,
}

#[derive(Debug, Clone, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LivingEpisode {
    pub season_number: i64,
    pub episode_number: i64,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub overview: Option<String>,
    #[serde(default)]
    pub air_date: Option<String>,
    #[serde(default)]
    pub air_date_utc: Option<String>,
    pub monitored: bool,
    pub has_file: bool,
    pub state: LivingEpisodeState,
    #[serde(default)]
    pub arrival: Option<LivingArrival>,
}

#[derive(Debug, Clone, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LivingSeason {
    pub season_number: i64,
    pub monitored: bool,
    pub episode_count: i64,
    pub available_count: i64,
    pub downloading_count: i64,
    pub missing_count: i64,
    pub upcoming_count: i64,
    #[serde(default)]
    pub next_air_date_utc: Option<String>,
    pub episodes: Vec<LivingEpisode>,
}

#[derive(Debug, Clone, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LivingSeriesResponse {
    pub tracked: bool,
    #[serde(default)]
    pub tmdb_id: Option<i64>,
    #[serde(default)]
    pub tvdb_id: Option<i64>,
    #[serde(default)]
    pub series_status: Option<String>,
    #[serde(default)]
    pub next_airing_utc: Option<String>,
    pub seasons: Vec<LivingSeason>,
    #[serde(default)]
    pub refreshed_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LivingNextSeason {
    pub season_number: i64,
    #[serde(default)]
    pub air_date_utc: Option<String>,
    pub monitored: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SonarrSeriesStatus {
    #[serde(default)]
    tvdb_id: Option<i64>,
    #[serde(default)]
    tmdb_id: Option<i64>,
    status: String,
    #[serde(default)]
    next_airing_utc: Option<String>,
    #[serde(default)]
    next_season: Option<LivingNextSeason>,
}

#[derive(Debug, Deserialize)]
struct SonarrSeriesStatuses {
    items: Vec<SonarrSeriesStatus>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LivingSeriesStatus {
    pub library_item_id: String,
    pub status: String,
    pub next_airing_utc: Option<String>,
    pub next_season: Option<LivingNextSeason>,
}

#[derive(Debug, Clone, Serialize, ts_rs::TS)]
pub struct LivingSeriesStatusesResponse {
    pub items: Vec<LivingSeriesStatus>,
}

#[derive(Debug, Clone, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LivingMovieResponse {
    pub tracked: bool,
    #[serde(default)]
    pub tmdb_id: Option<i64>,
    pub monitored: bool,
    pub has_file: bool,
    #[serde(default)]
    pub release_status: Option<String>,
    #[serde(default)]
    pub in_cinemas: Option<String>,
    #[serde(default)]
    pub digital_release: Option<String>,
    #[serde(default)]
    pub physical_release: Option<String>,
    #[serde(default)]
    pub arrival: Option<LivingArrival>,
    #[serde(default)]
    pub refreshed_at: Option<String>,
    #[serde(default)]
    pub library_item_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LivingLanded {
    pub id: String,
    pub library_item_id: String,
    pub series_library_item_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, ts_rs::TS)]
pub struct LivingLandedResponse {
    pub items: Vec<LivingLanded>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Identity {
    kind: LivingArrivalKind,
    tmdb_id: Option<i64>,
    tvdb_id: Option<i64>,
    season: Option<i64>,
    episode: Option<i64>,
}

impl Identity {
    fn of(arrival: &LivingArrival) -> Self {
        Self {
            kind: arrival.kind,
            tmdb_id: arrival.tmdb_id,
            tvdb_id: arrival.tvdb_id,
            season: arrival.season_number,
            episode: arrival.episode_number,
        }
    }

    fn parse(id: &str) -> Option<Self> {
        let number = |text: &str| text.parse::<i64>().ok().filter(|value| *value > 0);
        let parts = id.split(':').collect::<Vec<_>>();
        match parts.as_slice() {
            ["radarr", "movie", tmdb] => Some(Self {
                kind: LivingArrivalKind::Movie,
                tmdb_id: Some(number(tmdb)?),
                tvdb_id: None,
                season: None,
                episode: None,
            }),
            ["sonarr", "ep", tvdb, season, episode] => Some(Self {
                kind: LivingArrivalKind::Episode,
                tmdb_id: None,
                tvdb_id: Some(number(tvdb)?),
                season: Some(season.strip_prefix('s')?.parse::<i64>().ok()?),
                episode: Some(number(episode.strip_prefix('e')?)?),
            }),
            _ => None,
        }
    }
}

type Resolved = (Option<String>, Option<String>);

fn provider_ids(identities: &[Identity], pick: impl Fn(&Identity) -> Option<i64>) -> Vec<String> {
    let mut ids = identities
        .iter()
        .filter_map(pick)
        .map(|id| id.to_string())
        .collect::<Vec<_>>();
    ids.sort_unstable();
    ids.dedup();
    ids
}

fn resolve(library: &Library, identities: &[Identity]) -> Result<Vec<Resolved>, ApiError> {
    let movie = |identity: &Identity| identity.kind == LivingArrivalKind::Movie;
    let episode = |identity: &Identity| identity.kind == LivingArrivalKind::Episode;
    let movies = library.ids_by_tmdb(
        CatalogKind::Movie,
        &provider_ids(identities, |identity| {
            identity.tmdb_id.filter(|_| movie(identity))
        }),
    )?;
    let series_by_tvdb = library.ids_by_tvdb(
        CatalogKind::Series,
        &provider_ids(identities, |identity| {
            identity.tvdb_id.filter(|_| episode(identity))
        }),
    )?;
    let series_by_tmdb = library.ids_by_tmdb(
        CatalogKind::Series,
        &provider_ids(identities, |identity| {
            identity.tmdb_id.filter(|_| episode(identity))
        }),
    )?;
    let series = identities
        .iter()
        .map(|identity| {
            episode(identity)
                .then(|| {
                    identity
                        .tvdb_id
                        .and_then(|id| series_by_tvdb.get(&id.to_string()))
                        .or_else(|| {
                            identity
                                .tmdb_id
                                .and_then(|id| series_by_tmdb.get(&id.to_string()))
                        })
                        .cloned()
                })
                .flatten()
        })
        .collect::<Vec<_>>();
    let mut series_ids = series.iter().flatten().cloned().collect::<Vec<_>>();
    series_ids.sort_unstable();
    series_ids.dedup();
    let episodes: HashMap<(String, i64, i64), String> =
        library.episode_ids_by_number(&series_ids)?;
    Ok(identities
        .iter()
        .zip(series)
        .map(|(identity, series_id)| {
            if movie(identity) {
                let item = identity
                    .tmdb_id
                    .and_then(|id| movies.get(&id.to_string()).cloned());
                return (item, None);
            }
            let item = series_id.as_ref().and_then(|series_id| {
                episodes
                    .get(&(series_id.clone(), identity.season?, identity.episode?))
                    .cloned()
            });
            (item, series_id)
        })
        .collect())
}

pub(crate) fn join_arrivals(
    library: &Library,
    arrivals: &mut [LivingArrival],
) -> Result<(), ApiError> {
    let identities = arrivals.iter().map(Identity::of).collect::<Vec<_>>();
    for (arrival, (item, series)) in arrivals.iter_mut().zip(resolve(library, &identities)?) {
        arrival.progress = arrival.progress.clamp(0.0, 1.0);
        arrival.library_item_id = item;
        arrival.series_library_item_id = series;
    }
    Ok(())
}

pub fn landed_items(library: &Library, ids: &[String]) -> Result<LivingLandedResponse, ApiError> {
    let parsed = ids
        .iter()
        .filter_map(|id| Identity::parse(id).map(|identity| (id.clone(), identity)))
        .collect::<Vec<_>>();
    let identities = parsed
        .iter()
        .map(|(_, identity)| identity.clone())
        .collect::<Vec<_>>();
    let items = parsed
        .into_iter()
        .zip(resolve(library, &identities)?)
        .filter_map(|((id, _), (item, series))| {
            Some(LivingLanded {
                id,
                library_item_id: item?,
                series_library_item_id: series,
            })
        })
        .collect();
    Ok(LivingLandedResponse { items })
}

fn join_series_statuses(
    library: &Library,
    statuses: &[SonarrSeriesStatus],
) -> Result<LivingSeriesStatusesResponse, ApiError> {
    let mut by_tvdb = HashMap::new();
    let mut by_tmdb = HashMap::new();
    for entry in statuses {
        if let Some(id) = entry.tmdb_id {
            by_tmdb.insert(id.to_string(), entry);
        }
        if let Some(id) = entry.tvdb_id {
            by_tvdb.insert(id.to_string(), entry);
        }
    }
    let items = library
        .series_provider_ids()?
        .into_iter()
        .filter_map(|series| {
            let entry = series
                .tvdb_id
                .and_then(|id| by_tvdb.get(&id))
                .or_else(|| series.tmdb_id.and_then(|id| by_tmdb.get(&id)))?;
            Some(LivingSeriesStatus {
                library_item_id: series.item_id,
                status: entry.status.clone(),
                next_airing_utc: entry.next_airing_utc.clone(),
                next_season: entry.next_season.clone(),
            })
        })
        .collect();
    Ok(LivingSeriesStatusesResponse { items })
}

impl CompanionSession {
    pub fn living_arrivals(
        &self,
        scope: &SessionScope,
    ) -> Result<LivingArrivalsResponse, ApiError> {
        let _ = self.probe(false);
        if !self.supports(LIVING_LIBRARY) {
            return Ok(LivingArrivalsResponse::default());
        }
        let mut response: LivingArrivalsResponse = self.fetch(scope, |client, _| {
            client.companion_get_json("/MediaFlick/living/arrivals", &[])
        })?;
        response.available = true;
        join_arrivals(&self.library, &mut response.items)?;
        Ok(response)
    }

    pub fn living_series(
        &self,
        scope: &SessionScope,
        tvdb_id: Option<i64>,
        tmdb_id: Option<i64>,
    ) -> Result<LivingSeriesResponse, ApiError> {
        self.require_capability(LIVING_LIBRARY, UNSUPPORTED)?;
        let query = [("tvdbId", tvdb_id), ("tmdbId", tmdb_id)]
            .into_iter()
            .filter_map(|(name, id)| id.map(|id| (name, id.to_string())))
            .collect::<Vec<_>>();
        self.fetch(scope, |client, _| {
            client.companion_get_json("/MediaFlick/living/series", &query)
        })
    }

    pub fn living_series_statuses(
        &self,
        scope: &SessionScope,
    ) -> Result<LivingSeriesStatusesResponse, ApiError> {
        self.require_capability(LIVING_SERIES_STATUSES, UNSUPPORTED)?;
        let response: SonarrSeriesStatuses = self.fetch(scope, |client, _| {
            client.companion_get_json("/MediaFlick/living/series-statuses", &[])
        })?;
        join_series_statuses(&self.library, &response.items)
    }

    pub fn living_movie(
        &self,
        scope: &SessionScope,
        tmdb_id: i64,
    ) -> Result<LivingMovieResponse, ApiError> {
        self.require_capability(LIVING_LIBRARY, UNSUPPORTED)?;
        let mut response: LivingMovieResponse = self.fetch(scope, |client, _| {
            client.companion_get_json(
                "/MediaFlick/living/movie",
                &[("tmdbId", tmdb_id.to_string())],
            )
        })?;
        join_arrivals(&self.library, response.arrival.as_mut_slice())?;
        response.library_item_id = self
            .library
            .ids_by_tmdb(CatalogKind::Movie, &[tmdb_id.to_string()])?
            .remove(&tmdb_id.to_string());
        Ok(response)
    }
}

#[cfg(test)]
mod tests;
