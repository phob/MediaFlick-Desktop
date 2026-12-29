use crate::app::urls::encode_query_component;
use crate::library::ItemDetail;
use crate::shell::cef::api::catalog::still_signed_in;
use crate::shell::cef::bridge::open_external_link;

use super::*;

#[derive(Serialize, ts_rs::TS)]
pub(in super::super) struct TrailerResponse {
    trailer: Option<TrailerSummary>,
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
struct TrailerSummary {
    id: Option<String>,
    name: String,
    embed_url: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize, ts_rs::TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(in super::super) enum TrailerStarted {
    ServerFile { item_id: String },
    Browser { url: String },
}

struct YouTubeTrailer {
    video_id: String,
    name: Option<String>,
}

struct TrailerLookup {
    file: Result<Option<BaseItemDto>, ApiResponse>,
    link: Result<Option<YouTubeTrailer>, ApiResponse>,
}

pub(super) fn preview(
    services: &Arc<Services>,
    item_id: &str,
) -> Result<TrailerResponse, ApiResponse> {
    let scope = session_scope(services)?;
    let found = look_up(services, &scope, item_id);
    let trailer = match found.file? {
        Some(file) => Some(TrailerSummary {
            name: file.display_name().to_string(),
            id: Some(file.id),
            embed_url: None,
        }),
        None => found.link?.map(|link| TrailerSummary {
            id: None,
            embed_url: Some(youtube_embed_url(&link.video_id)),
            name: link.name.unwrap_or_else(|| "Trailer".to_string()),
        }),
    };
    Ok(TrailerResponse { trailer })
}

pub(super) fn watch(
    services: &Arc<Services>,
    item_id: &str,
) -> Result<TrailerStarted, ApiResponse> {
    let item = match services.library.item(item_id) {
        Ok(Some(item)) => item,
        Ok(None) => return Err(ApiResponse::error(404, "no cached item with that id")),
        Err(error) => return Err(storage_failure(&error)),
    };
    let scope = session_scope(services)?;
    let started = choose(services, &scope, &item);
    still_signed_in(services, &scope)?;
    if let TrailerStarted::Browser { url } = &started {
        open_external_link(url);
    }
    Ok(started)
}

fn choose(services: &Arc<Services>, scope: &SessionScope, item: &ItemDetail) -> TrailerStarted {
    let found = look_up(services, scope, &item.summary.id);
    if let Ok(Some(file)) = found.file {
        return TrailerStarted::ServerFile { item_id: file.id };
    }
    let video_id = match found.link {
        Ok(Some(link)) => Some(link.video_id),
        Ok(None) | Err(_) => seerr_video_id(services, scope, item),
    };
    TrailerStarted::Browser {
        url: video_id.map_or_else(
            || youtube_search_url(&item.summary.name, item.summary.year),
            |video_id| format!("https://www.youtube.com/watch?v={video_id}"),
        ),
    }
}

fn look_up(services: &Services, scope: &SessionScope, item_id: &str) -> TrailerLookup {
    std::thread::scope(|threads| {
        let links = threads.spawn(|| {
            fetch_current(services, scope, |client, user_id| {
                items::fetch_remote_trailers(client, user_id, item_id)
            })
        });
        let files = fetch_current(services, scope, |client, user_id| {
            items::fetch_local_trailers(client, user_id, item_id)
        });
        let links = links
            .join()
            .unwrap_or_else(|_| Err(ApiResponse::error(500, "trailer fetch worker failed")));
        TrailerLookup {
            file: files.map(|files| files.into_iter().find(|file| !file.id.trim().is_empty())),
            link: links.map(|links| {
                links.into_iter().find_map(|link| {
                    Some(YouTubeTrailer {
                        video_id: youtube_video_id(&link.url)?.to_string(),
                        name: link.name,
                    })
                })
            }),
        }
    })
}

fn seerr_video_id(services: &Services, scope: &SessionScope, item: &ItemDetail) -> Option<String> {
    let media_type = match item.summary.kind.as_str() {
        "Movie" => "movie",
        "Series" => "tv",
        _ => return None,
    };
    let tmdb_id = item.provider_ids.tmdb.as_deref()?.parse().ok()?;
    let detail = services
        .companion
        .seerr_media(scope, media_type, tmdb_id)
        .inspect_err(|error| {
            tracing::debug!(target: "app.api", "no trailer from Seerr: {error}");
        })
        .ok()?;
    detail["trailer"]["key"]
        .as_str()
        .filter(|key| valid_youtube_id(key))
        .map(str::to_string)
}

fn youtube_video_id(value: &str) -> Option<&str> {
    let value = value.trim();
    let prefixes = [
        "https://www.youtube.com/watch?v=",
        "https://youtube.com/watch?v=",
        "https://m.youtube.com/watch?v=",
        "https://youtu.be/",
        "https://www.youtube.com/embed/",
        "https://www.youtube-nocookie.com/embed/",
    ];
    let remainder = prefixes
        .iter()
        .find_map(|prefix| value.strip_prefix(prefix))?;
    let id = remainder.split(['&', '?', '#', '/']).next()?;
    valid_youtube_id(id).then_some(id)
}

fn valid_youtube_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn youtube_embed_url(video_id: &str) -> String {
    format!(
        "https://www.youtube-nocookie.com/embed/{video_id}?autoplay=1&mute=1&controls=0&disablekb=1&enablejsapi=1&fs=0&iv_load_policy=3&modestbranding=1&playsinline=1&rel=0&showinfo=0&start=5"
    )
}

fn youtube_search_url(title: &str, year: Option<i64>) -> String {
    let query = year.map_or_else(
        || format!("{title} trailer"),
        |year| format!("{title} {year} trailer"),
    );
    format!(
        "https://www.youtube.com/results?search_query={}",
        encode_query_component(&query)
    )
}

#[cfg(test)]
mod tests;
