use crate::playback::{AudioStart, PlayerSnapshot};
use crate::preferences::EpisodeOrder;

use super::catalog::still_signed_in;
use super::*;

routes! {
    |services, request|
    POST ["play"] (body: PlayBody) -> PlayStarted = play_item(services, body),
    POST ["play", "queue"] (body: PlayQueueBody) -> PlayStarted = play_queue(services, body),
    POST ["play", "next"] (body: ItemBody) -> PlayStarted = play_next(services, body),
    POST ["play", "previous"] (body: ItemBody) -> PlayStarted = play_previous(services, body),
    POST ["play", "neighbors"] (body: ItemBody) -> PlaybackNeighbors =
        playback_neighbors(services, body),
    GET ["player", "state"] -> PlayerSnapshot = Ok(player_state(services)),
    POST ["player", "command"] (body: PlayerCommandBody) -> PlayerCommandAccepted =
        player_command(services, body),
    POST ["sync"] -> SyncRequested = Ok(request_sync(services)),
}

#[derive(Serialize, ts_rs::TS)]
pub(super) struct SyncRequested {
    requested: bool,
}

fn request_sync(services: &Arc<Services>) -> SyncRequested {
    services.sync.request();
    SyncRequested { requested: true }
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct PlayStarted {
    started: bool,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    item_id: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    play_method: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    media_source: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    start_ticks: Option<i64>,
}

impl PlayStarted {
    const NOT_STARTED: Self = Self {
        started: false,
        item_id: None,
        play_method: None,
        media_source: None,
        start_ticks: None,
    };
}

#[derive(Serialize, ts_rs::TS)]
pub(super) struct PlaybackNeighbors {
    previous: Option<ItemSummary>,
    next: Option<ItemSummary>,
}

#[derive(Serialize, ts_rs::TS)]
pub(super) struct PlayerCommandAccepted {
    accepted: bool,
}

#[derive(Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields)]
pub(super) struct PlayBody {
    item_id: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    resume: bool,
    start_ticks: Option<i64>,
    media_source_id: Option<String>,
    media_source_index: Option<usize>,
    audio_stream_index: Option<i64>,
    subtitle_stream_index: Option<i64>,
    quality: Option<StreamingQuality>,
}

#[derive(Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields)]
pub(super) struct PlayQueueBody {
    parent_id: String,
    start_item_id: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    shuffle: bool,
}

#[derive(Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename = "PlaybackItemBody")]
pub(super) struct ItemBody {
    item_id: String,
}

fn item_id_of(body: Body<'_, ItemBody>) -> Result<String, ApiResponse> {
    let body = body.decode()?;
    if body.item_id.is_empty() {
        return Err(ApiResponse::error(400, "itemId is required"));
    }
    Ok(body.item_id)
}

fn play_item(
    services: &Arc<Services>,
    body: Body<'_, PlayBody>,
) -> Result<PlayStarted, ApiResponse> {
    let body = body.decode()?;
    if body.item_id.is_empty() {
        return Err(ApiResponse::error(400, "itemId is required"));
    }
    let scope = session_scope(services)?;
    if let Some(audio_item) = fetch_audio_item(services, &scope, &body.item_id)? {
        let start = match (body.start_ticks, body.resume) {
            (Some(ticks), _) => AudioStart::At(ticks),
            (None, true) => AudioStart::Default,
            (None, false) => AudioStart::Beginning,
        };
        let ask = play::QueueAsk {
            parent_id: body.item_id.clone(),
            start_item_id: None,
            shuffle: false,
            start,
        };
        return start_audio_with_item(services, &scope, &body.item_id, &ask, &audio_item);
    }
    let options = PlayOptions {
        item_id: body.item_id,
        resume: body.resume,
        start_ticks: body.start_ticks,
        media_source_id: body.media_source_id,
        media_source_index: body.media_source_index,
        audio_stream_index: body.audio_stream_index,
        subtitle_stream_index: body.subtitle_stream_index,
        quality: body.quality,
        ..Default::default()
    };
    start_playback_in_scope(services, &scope, &options)
}

fn play_queue(
    services: &Arc<Services>,
    body: Body<'_, PlayQueueBody>,
) -> Result<PlayStarted, ApiResponse> {
    let body = body.decode()?;
    if body.parent_id.is_empty() || body.start_item_id.as_deref() == Some("") {
        return Err(ApiResponse::error(400, "parentId is required"));
    }
    let scope = session_scope(services)?;
    let ask = play::QueueAsk {
        parent_id: body.parent_id.clone(),
        start_item_id: body.start_item_id,
        shuffle: body.shuffle,
        start: AudioStart::Default,
    };
    start_audio(services, &scope, &body.parent_id, &ask)
}

fn fetch_audio_item(
    services: &Services,
    scope: &SessionScope,
    item_id: &str,
) -> Result<Option<crate::jellyfin::api::model::BaseItemDto>, ApiResponse> {
    if services
        .library
        .catalog_kind(item_id)
        .ok()
        .flatten()
        .is_some()
    {
        return Ok(None);
    }
    let item = services
        .session
        .fetch_current(scope, |client, user_id| {
            items::fetch_item(client, user_id, item_id)
        })
        .map_err(|error| ApiResponse::from_api_error(&error))?;
    Ok(item.filter(|dto| play::audio_kind(dto.item_type.as_deref()).is_some()))
}

fn start_audio(
    services: &Arc<Services>,
    scope: &SessionScope,
    item_id: &str,
    ask: &play::QueueAsk,
) -> Result<PlayStarted, ApiResponse> {
    finish_audio_start(
        services,
        scope,
        item_id,
        play::start_queue(services, scope, ask),
    )
}

fn start_audio_with_item(
    services: &Arc<Services>,
    scope: &SessionScope,
    item_id: &str,
    ask: &play::QueueAsk,
    item: &crate::jellyfin::api::model::BaseItemDto,
) -> Result<PlayStarted, ApiResponse> {
    finish_audio_start(
        services,
        scope,
        item_id,
        play::start_queue_with_item(services, scope, ask, item),
    )
}

fn finish_audio_start(
    services: &Arc<Services>,
    scope: &SessionScope,
    item_id: &str,
    result: Result<String, play::StartError>,
) -> Result<PlayStarted, ApiResponse> {
    match result {
        Ok(first) => Ok(PlayStarted {
            started: true,
            item_id: Some(first),
            play_method: None,
            media_source: None,
            start_ticks: None,
        }),
        Err(error) => Err(start_failure(services, scope, item_id, error)),
    }
}

fn play_next(
    services: &Arc<Services>,
    body: Body<'_, ItemBody>,
) -> Result<PlayStarted, ApiResponse> {
    let item_id = item_id_of(body)?;
    let scope = session_scope(services)?;
    let order = services
        .accounts
        .viewing(scope.account())
        .playback_episode_order;
    let next = match services.library.next_episode_with_order(&item_id, order) {
        Ok(Some(next)) => next,
        Ok(None) => {
            still_signed_in(services, &scope)?;
            return Ok(PlayStarted::NOT_STARTED);
        }
        Err(error) => return Err(storage_failure(&error)),
    };
    still_signed_in(services, &scope)?;
    start_playback_in_scope(
        services,
        &scope,
        &PlayOptions {
            item_id: next.id,
            resume: true,
            ..Default::default()
        },
    )
}

fn play_previous(
    services: &Arc<Services>,
    body: Body<'_, ItemBody>,
) -> Result<PlayStarted, ApiResponse> {
    let item_id = item_id_of(body)?;
    let previous = match services.library.previous_episode(&item_id) {
        Ok(Some(previous)) => previous,
        Ok(None) => return Ok(PlayStarted::NOT_STARTED),
        Err(error) => return Err(storage_failure(&error)),
    };
    start_playback(
        services,
        &PlayOptions {
            item_id: previous.id,
            resume: true,
            ..Default::default()
        },
    )
}

fn playback_neighbors(
    services: &Arc<Services>,
    body: Body<'_, ItemBody>,
) -> Result<PlaybackNeighbors, ApiResponse> {
    let item_id = item_id_of(body)?;
    let scope = services.session.scope().ok();
    let order = scope.as_ref().map_or(EpisodeOrder::Sequential, |scope| {
        services
            .accounts
            .viewing(scope.account())
            .playback_episode_order
    });
    let previous = match services.library.previous_episode(&item_id) {
        Ok(previous) => previous,
        Err(error) => return Err(storage_failure(&error)),
    };
    let next = match services.library.next_episode_with_order(&item_id, order) {
        Ok(next) => next,
        Err(error) => return Err(storage_failure(&error)),
    };
    if let Some(scope) = scope.as_ref() {
        still_signed_in(services, scope)?;
    }
    Ok(PlaybackNeighbors { previous, next })
}

fn start_playback(
    services: &Arc<Services>,
    options: &PlayOptions,
) -> Result<PlayStarted, ApiResponse> {
    let scope = session_scope(services)?;
    start_playback_in_scope(services, &scope, options)
}

fn start_playback_in_scope(
    services: &Arc<Services>,
    scope: &SessionScope,
    options: &PlayOptions,
) -> Result<PlayStarted, ApiResponse> {
    match play::start(services, scope, options, "own UI") {
        Ok(prepared) => Ok(PlayStarted {
            started: true,
            item_id: Some(options.item_id.clone()),
            play_method: Some(prepared.play_method),
            media_source: Some(prepared.media_source_name),
            start_ticks: Some(prepared.request.start_time_ticks.unwrap_or(0)),
        }),
        Err(error) => Err(start_failure(services, scope, &options.item_id, error)),
    }
}

fn start_failure(
    services: &Arc<Services>,
    scope: &SessionScope,
    item_id: &str,
    error: play::StartError,
) -> ApiResponse {
    match error {
        play::StartError::NoPlayer => ApiResponse::error(
            409,
            "No media player is configured. Open Settings to set up the built-in player or mpv.",
        ),
        play::StartError::NotReady => {
            ApiResponse::error(503, "the playback coordinator is not ready yet")
        }
        play::StartError::AccountChanged => stale_account_response(),
        play::StartError::Rejected(reason) => ApiResponse::error(400, reason),
        play::StartError::Api(error) => {
            if matches!(error, ApiError::Status { status: 404 }) {
                forget_item(services, scope, item_id);
            }
            ApiResponse::from_api_error(&error)
        }
    }
}

fn player_state(services: &Arc<Services>) -> PlayerSnapshot {
    services
        .playback()
        .map(|playback| playback.snapshot())
        .unwrap_or_default()
}

#[derive(Deserialize, ts_rs::TS)]
#[serde(
    tag = "command",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub(super) enum PlayerCommandBody {
    Pause,
    Resume,
    TogglePause,
    Seek { position_ms: f64 },
    SetVolume { volume: f64 },
    SetMute { mute: bool },
    SetAudioDelay { delay_seconds: f64 },
    SetSubtitleDelay { delay_seconds: f64 },
    SetSubtitleScale { scale: f64 },
    SetVideoFit { fit: VideoFitBody },
    SetVideoAspect { aspect: VideoAspectBody },
    SetDeinterlace { enabled: bool },
    SetToneMapping { mode: ToneMappingBody },
    SetAudioTrack { audio_track: i64 },
    SetSubtitleTrack { subtitle_track: Option<i64> },
    ToggleSubtitles,
    ToggleFullscreen,
    Stop,
    MarkWatchedNext,
    NextTrack,
    PreviousTrack,
}

#[derive(Deserialize, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub(super) enum VideoFitBody {
    Fit,
    Fill,
}

#[derive(Deserialize, ts_rs::TS)]
pub(super) enum VideoAspectBody {
    #[serde(rename = "source")]
    Source,
    #[serde(rename = "4:3")]
    Ratio4x3,
    #[serde(rename = "16:9")]
    Ratio16x9,
    #[serde(rename = "21:9")]
    Ratio21x9,
}

#[derive(Deserialize, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub(super) enum ToneMappingBody {
    Auto,
    Clip,
    Mobius,
    Reinhard,
    Hable,
    #[serde(rename = "bt.2390")]
    Bt2390,
}

impl PlayerCommandBody {
    fn into_command(self) -> Option<crate::playback::PlayerCommand> {
        use crate::playback::{PlayerCommand, ToneMapping, VideoAspect, VideoFit};

        Some(match self {
            Self::Pause => PlayerCommand::SetPause(true),
            Self::Resume => PlayerCommand::SetPause(false),
            Self::TogglePause => PlayerCommand::TogglePause,
            Self::Seek { position_ms } => PlayerCommand::SeekMilliseconds(position_ms),
            Self::SetVolume { volume } => PlayerCommand::SetVolume(volume),
            Self::SetMute { mute } => PlayerCommand::SetMute(mute),
            Self::SetAudioDelay { delay_seconds } => PlayerCommand::SetAudioDelay(delay_seconds),
            Self::SetSubtitleDelay { delay_seconds } => {
                PlayerCommand::SetSubtitleDelay(delay_seconds)
            }
            Self::SetSubtitleScale { scale } if scale > 0.0 => {
                PlayerCommand::SetSubtitleScale(scale)
            }
            Self::SetSubtitleScale { .. } => return None,
            Self::SetVideoFit { fit } => PlayerCommand::SetVideoFit(match fit {
                VideoFitBody::Fit => VideoFit::Fit,
                VideoFitBody::Fill => VideoFit::Fill,
            }),
            Self::SetVideoAspect { aspect } => PlayerCommand::SetVideoAspect(match aspect {
                VideoAspectBody::Source => VideoAspect::Source,
                VideoAspectBody::Ratio4x3 => VideoAspect::Ratio4x3,
                VideoAspectBody::Ratio16x9 => VideoAspect::Ratio16x9,
                VideoAspectBody::Ratio21x9 => VideoAspect::Ratio21x9,
            }),
            Self::SetDeinterlace { enabled } => PlayerCommand::SetDeinterlace(enabled),
            Self::SetToneMapping { mode } => PlayerCommand::SetToneMapping(match mode {
                ToneMappingBody::Auto => ToneMapping::Auto,
                ToneMappingBody::Clip => ToneMapping::Clip,
                ToneMappingBody::Mobius => ToneMapping::Mobius,
                ToneMappingBody::Reinhard => ToneMapping::Reinhard,
                ToneMappingBody::Hable => ToneMapping::Hable,
                ToneMappingBody::Bt2390 => ToneMapping::Bt2390,
            }),
            Self::SetAudioTrack { audio_track } if audio_track > 0 => {
                PlayerCommand::SetAudioTrack(audio_track)
            }
            Self::SetAudioTrack { .. } => return None,
            Self::SetSubtitleTrack { subtitle_track } => {
                PlayerCommand::SetSubtitleTrack(subtitle_track.filter(|track| *track > 0))
            }
            Self::ToggleSubtitles => PlayerCommand::ToggleSubtitleVisibility,
            Self::ToggleFullscreen => PlayerCommand::ToggleFullscreen,
            Self::Stop => PlayerCommand::Stop,
            Self::MarkWatchedNext => PlayerCommand::MarkWatchedAndPlayNext,
            Self::NextTrack => PlayerCommand::NextTrack,
            Self::PreviousTrack => PlayerCommand::PreviousTrack,
        })
    }
}

fn player_command(
    services: &Arc<Services>,
    body: Body<'_, PlayerCommandBody>,
) -> Result<PlayerCommandAccepted, ApiResponse> {
    let body = body.decode()?;
    let Some(command) = body.into_command() else {
        return Err(ApiResponse::error(400, "unsupported player command"));
    };
    let Some(playback) = services.playback() else {
        return Err(ApiResponse::error(
            503,
            "the playback coordinator is not ready yet",
        ));
    };
    playback.control(command);
    Ok(PlayerCommandAccepted { accepted: true })
}

#[cfg(test)]
mod tests;
