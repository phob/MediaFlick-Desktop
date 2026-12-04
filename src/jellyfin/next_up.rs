use crate::app::services::Services;
use crate::library::{ItemSummary, SeriesNextUp, resolve_series_next_up, series_sequential_target};
use crate::preferences::EpisodeOrder;

use super::api::{ApiError, items};
use super::session::SessionScope;

pub enum SeriesNextUpError {
    AccountChanged,
    Storage(rusqlite::Error),
}

pub fn resolve_for_scope(
    services: &Services,
    scope: &SessionScope,
    series_id: &str,
) -> Result<SeriesNextUp, SeriesNextUpError> {
    let order = services
        .accounts
        .viewing(scope.account())
        .series_next_up_order;
    let episodes = services
        .library
        .series_episodes(series_id)
        .map_err(SeriesNextUpError::Storage)?;
    let need_server =
        order == EpisodeOrder::Unwatched || series_sequential_target(&episodes).is_none();
    let server_next_up = if need_server {
        match services.session.fetch_current(scope, |client, user_id| {
            items::fetch_next_up(client, user_id, Some(series_id), 1)
        }) {
            Ok(response) => response.items.first().map(ItemSummary::from_dto),
            Err(ApiError::AccountChanged) => return Err(SeriesNextUpError::AccountChanged),
            Err(error) => {
                tracing::debug!(target: "app.api", "Next Up unavailable for {series_id}: {error}");
                None
            }
        }
    } else {
        None
    };
    if !services.session.scope_is_current(scope) {
        return Err(SeriesNextUpError::AccountChanged);
    }
    Ok(resolve_series_next_up(&episodes, server_next_up, order))
}

pub fn resolve_for_services(
    services: &Services,
    series_id: &str,
) -> Result<SeriesNextUp, SeriesNextUpError> {
    match services.session.scope() {
        Ok(scope) => resolve_for_scope(services, &scope, series_id),
        Err(_) => {
            let episodes = services
                .library
                .series_episodes(series_id)
                .map_err(SeriesNextUpError::Storage)?;
            Ok(resolve_series_next_up(
                &episodes,
                None,
                EpisodeOrder::Unwatched,
            ))
        }
    }
}
