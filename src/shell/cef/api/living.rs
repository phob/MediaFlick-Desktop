use super::seerr::companion_call;
use super::*;
use crate::companion::{
    LivingArrivalsResponse, LivingLandedResponse, LivingMovieResponse, LivingSeriesResponse,
    LivingSeriesStatusesResponse, MAX_LANDED_ID_CHARS, MAX_LANDED_IDS, landed_items,
};

routes! {
    |services, request|
    GET ["living", "arrivals"] -> LivingArrivalsResponse =
        companion_call(services, |scope| services.companion.living_arrivals(scope)),
    GET ["living", "landed"] -> LivingLandedResponse = living_landed(services, request),
    GET ["living", "series"] -> LivingSeriesResponse = living_series(services, request),
    GET ["living", "series-statuses"] -> LivingSeriesStatusesResponse =
        companion_call(services, |scope| services.companion.living_series_statuses(scope)),
    GET ["living", "movie"] -> LivingMovieResponse = living_movie(services, request),
}

fn positive_param(request: &ApiRequest, name: &str) -> Result<Option<i64>, ApiResponse> {
    request.param(name).map_or(Ok(None), |value| {
        value
            .parse::<i64>()
            .ok()
            .filter(|id| *id > 0)
            .map(Some)
            .ok_or_else(|| ApiResponse::error(400, format!("{name} must be a positive id")))
    })
}

fn living_landed(
    services: &Arc<Services>,
    request: &ApiRequest,
) -> Result<LivingLandedResponse, ApiResponse> {
    let ids = request
        .param("ids")
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .collect::<Vec<_>>();
    if ids.len() > MAX_LANDED_IDS {
        return Err(ApiResponse::error(
            400,
            format!("at most {MAX_LANDED_IDS} ids can be checked at once"),
        ));
    }
    if ids
        .iter()
        .any(|id| id.chars().count() > MAX_LANDED_ID_CHARS)
    {
        return Err(ApiResponse::error(
            400,
            format!("an arrival id is at most {MAX_LANDED_ID_CHARS} characters"),
        ));
    }
    landed_items(&services.library, &ids).map_err(|error| ApiResponse::from_api_error(&error))
}

fn living_series(
    services: &Arc<Services>,
    request: &ApiRequest,
) -> Result<LivingSeriesResponse, ApiResponse> {
    let tvdb_id = positive_param(request, "tvdbId")?;
    let tmdb_id = positive_param(request, "tmdbId")?;
    if tvdb_id.is_none() && tmdb_id.is_none() {
        return Err(ApiResponse::error(400, "a tvdbId or tmdbId is required"));
    }
    companion_call(services, |scope| {
        services.companion.living_series(scope, tvdb_id, tmdb_id)
    })
}

fn living_movie(
    services: &Arc<Services>,
    request: &ApiRequest,
) -> Result<LivingMovieResponse, ApiResponse> {
    let Some(tmdb_id) = positive_param(request, "tmdbId")? else {
        return Err(ApiResponse::error(400, "a tmdbId is required"));
    };
    companion_call(services, |scope| {
        services.companion.living_movie(scope, tmdb_id)
    })
}
