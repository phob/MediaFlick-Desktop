use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, OnceLock, mpsc};
use std::thread;
use std::time::Duration;

use serde_json::{Map, Value, json};

use super::playstate_outbox::{OutboxEntry, PlaystateOutbox};
use super::session::SessionScope;
use crate::app::{logger, urls};
use crate::playback::{
    HttpHeader, PlaybackRequest, QueueReport, ReportingState, non_empty, query_auth_token,
};

const HTTP_TIMEOUT: Duration = Duration::from_secs(5);

static PLAYSTATE_REPORTER: OnceLock<mpsc::Sender<PlaystateMessage>> = OnceLock::new();

#[derive(Debug, Clone)]
pub struct PlaybackSession {
    base_url: String,
    item_id: String,
    media_source_id: Option<String>,
    play_session_id: Option<String>,
    play_method: String,
    playlist_item_id: Option<String>,
    audio_stream_index: Option<i64>,
    subtitle_stream_index: Option<i64>,
    start_position_ticks: i64,
    runtime_ticks: Option<i64>,
    playback_start_time_ticks: i64,
    auth_headers: Vec<HttpHeader>,
    queue: Option<Value>,
    session_scope: Option<SessionScope>,
    device_id: Option<String>,
    outbox: Option<Arc<PlaystateOutbox>>,
}

pub struct PlaybackReporter {
    pub session: PlaybackSession,
}

struct PlaystateRequest {
    endpoint: &'static str,
    url: String,
    item_id: String,
    play_session_id: Option<String>,
    auth_headers: Vec<HttpHeader>,
    body: Value,
    state: ReportingState,
}

enum PlaystateMessage {
    Report(PlaystateRequest),
    Flush(mpsc::Sender<()>),
}

impl PlaybackReporter {
    pub fn new(session: PlaybackSession) -> Self {
        Self { session }
    }

    pub fn from_launch(launch: &PlaybackRequest) -> Option<Self> {
        PlaybackSession::from_launch(launch).map(Self::new)
    }

    pub fn report_start(&self, state: &ReportingState) {
        let body = playback_progress_body(&self.session, state);
        if let (Some(outbox), Some(scope)) = (&self.session.outbox, &self.session.session_scope) {
            let entry = outbox_entry(&self.session, state, false, body);
            if outbox.enqueue_start_scoped(scope, &entry) {
                self.log_queued_playstate("Sessions/Playing", state, &entry.payload);
            }
            return;
        }
        self.queue_playstate("Sessions/Playing", body, state);
    }

    pub fn report_progress(&self, state: &ReportingState) {
        let body = playback_progress_body(&self.session, state);
        if let (Some(outbox), Some(scope)) = (&self.session.outbox, &self.session.session_scope) {
            let entry = outbox_entry(&self.session, state, false, body);
            if outbox.enqueue_progress_scoped(scope, &entry) {
                self.log_queued_playstate("Sessions/Playing/Progress", state, &entry.payload);
            }
            return;
        }
        self.queue_playstate("Sessions/Playing/Progress", body, state);
    }

    pub fn report_stopped(&self, state: &ReportingState, failed: bool) {
        let body = playback_stop_body(&self.session, state, failed);
        if let (Some(outbox), Some(scope)) = (&self.session.outbox, &self.session.session_scope) {
            let entry = outbox_entry(&self.session, state, failed, body);
            if outbox.enqueue_stopped_scoped(scope, &entry) {
                self.log_queued_playstate("Sessions/Playing/Stopped", state, &entry.payload);
            }
            return;
        }
        self.queue_playstate("Sessions/Playing/Stopped", body, state);
    }

    fn log_queued_playstate(&self, endpoint: &'static str, state: &ReportingState, body: &Value) {
        tracing::trace!(
            target: "jellyfin.playstate",
            endpoint,
            item_id = %self.session.item_id,
            play_session_id = %logger::display_opt(self.session.play_session_id.as_deref()),
            state = %state,
            body = %logger::redacted_json(body),
            "queued Jellyfin playback state"
        );
    }

    fn queue_playstate(&self, endpoint: &'static str, body: Value, state: &ReportingState) {
        self.log_queued_playstate(endpoint, state, &body);
        let request = PlaystateRequest {
            endpoint,
            url: urls::join_url(&self.session.base_url, endpoint),
            item_id: self.session.item_id.clone(),
            play_session_id: self.session.play_session_id.clone(),
            auth_headers: self.session.auth_headers.clone(),
            body,
            state: *state,
        };
        if playstate_reporter()
            .send(PlaystateMessage::Report(request))
            .is_err()
        {
            tracing::warn!(
                target: "jellyfin.playstate",
                endpoint,
                item_id = %self.session.item_id,
                "failed to queue Jellyfin playback state"
            );
        }
    }
}

fn playstate_reporter() -> &'static mpsc::Sender<PlaystateMessage> {
    PLAYSTATE_REPORTER.get_or_init(|| {
        let (tx, rx) = mpsc::channel();
        if let Err(error) = thread::Builder::new()
            .name("jellyfin-playstate".to_string())
            .spawn(move || run_playstate_reporter(&rx))
        {
            tracing::warn!(
                target: "jellyfin.playstate",
                "failed to start the Jellyfin playstate reporter thread: {error}"
            );
        }
        tx
    })
}

pub fn flush_playstate_reports(timeout: Duration) -> bool {
    let deadline = std::time::Instant::now() + timeout;
    let legacy_ok = if let Some(sender) = PLAYSTATE_REPORTER.get() {
        let (ack, ack_rx) = mpsc::channel();
        sender.send(PlaystateMessage::Flush(ack)).is_ok() && ack_rx.recv_timeout(timeout).is_ok()
    } else {
        true
    };
    let remaining = deadline.saturating_duration_since(std::time::Instant::now());
    let outbox_ok = super::playstate_outbox::flush_registered(remaining);
    legacy_ok && outbox_ok
}

fn outbox_entry(
    session: &PlaybackSession,
    state: &ReportingState,
    failed: bool,
    payload: Value,
) -> OutboxEntry {
    OutboxEntry {
        item_id: session.item_id.clone(),
        play_session_id: session.play_session_id.clone().unwrap_or_default(),
        position_ticks: state.position_ticks.max(0),
        is_paused: state.pause,
        failed,
        play_method: session.play_method.clone(),
        device_id: session.device_id.clone().unwrap_or_default(),
        payload,
    }
}

fn run_playstate_reporter(rx: &mpsc::Receiver<PlaystateMessage>) {
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(HTTP_TIMEOUT))
        .user_agent(format!("mediaflick-desktop/{}", env!("CARGO_PKG_VERSION")))
        .build();
    let agent: ureq::Agent = config.into();

    let mut pending = VecDeque::new();
    while let Ok(message) = rx.recv() {
        let mut flush = None;
        collect_playstate_message(message, &mut pending, &mut flush);
        while flush.is_none() {
            let Ok(message) = rx.try_recv() else {
                break;
            };
            collect_playstate_message(message, &mut pending, &mut flush);
        }

        while let Some(report) = pending.pop_front() {
            send_playstate_report(&agent, &report);
        }
        if let Some(ack) = flush {
            let _ = ack.send(());
        }
    }
}

fn collect_playstate_message(
    message: PlaystateMessage,
    pending: &mut VecDeque<PlaystateRequest>,
    flush: &mut Option<mpsc::Sender<()>>,
) {
    match message {
        PlaystateMessage::Report(report) => enqueue_playstate_report(pending, report),
        PlaystateMessage::Flush(ack) => *flush = Some(ack),
    }
}

fn enqueue_playstate_report(pending: &mut VecDeque<PlaystateRequest>, report: PlaystateRequest) {
    if report.is_progress() || report.is_stopped() {
        pending.retain(|queued| !(queued.is_progress() && queued.same_session(&report)));
    }
    pending.push_back(report);
}

impl PlaystateRequest {
    fn is_progress(&self) -> bool {
        self.endpoint == "Sessions/Playing/Progress"
    }

    fn is_stopped(&self) -> bool {
        self.endpoint == "Sessions/Playing/Stopped"
    }

    fn same_session(&self, other: &Self) -> bool {
        self.item_id == other.item_id && self.play_session_id == other.play_session_id
    }
}

fn send_playstate_report(agent: &ureq::Agent, report: &PlaystateRequest) {
    tracing::trace!(
        target: "jellyfin.playstate",
        endpoint = report.endpoint,
        item_id = %report.item_id,
        play_session_id = %logger::display_opt(report.play_session_id.as_deref()),
        state = %report.state,
        "sending queued Jellyfin playback state"
    );
    let mut request = agent
        .post(report.url.as_str())
        .header("Accept", "application/json");
    for header in &report.auth_headers {
        request = request.header(header.name.as_str(), header.value.as_str());
    }

    match request.send_json(&report.body) {
        Ok(response) => tracing::trace!(
            target: "jellyfin.playstate",
            endpoint = report.endpoint,
            item_id = %report.item_id,
            status = response.status().as_u16(),
            "sent Jellyfin playback state"
        ),
        Err(error) => tracing::warn!(
            target: "jellyfin.playstate",
            endpoint = report.endpoint,
            item_id = %report.item_id,
            state = %report.state,
            "failed to report Jellyfin playback state: {error}"
        ),
    }
}

impl PlaybackSession {
    pub fn from_launch(launch: &PlaybackRequest) -> Option<Self> {
        let item_id = non_empty(launch.item_id.as_deref())?.to_string();
        let base_url = server_base_url(&launch.media_url)?;
        let auth_headers = playback_auth_headers(launch);
        if auth_headers.is_empty() {
            tracing::warn!(
                target: "jellyfin.playstate",
                item_id,
                "cannot report Jellyfin playback state: missing auth token"
            );
            return None;
        }

        Some(Self {
            base_url,
            item_id,
            media_source_id: non_empty(launch.media_source_id.as_deref()).map(str::to_string),
            play_session_id: non_empty(launch.play_session_id.as_deref()).map(str::to_string),
            play_method: non_empty(launch.play_method.as_deref())
                .unwrap_or("DirectPlay")
                .to_string(),
            playlist_item_id: launch
                .queue
                .as_ref()
                .map(|queue| queue.current.as_str().to_string()),
            audio_stream_index: launch.audio_stream_index,
            subtitle_stream_index: launch.subtitle_stream_index,
            start_position_ticks: launch.start_time_ticks.unwrap_or(0).max(0),
            runtime_ticks: launch.runtime_ticks.filter(|ticks| *ticks > 0),
            playback_start_time_ticks: unix_now_ticks(),
            auth_headers,
            queue: launch.queue.as_ref().map(now_playing_queue),
            session_scope: launch.session_scope.clone(),
            device_id: non_empty(launch.device_id.as_deref()).map(str::to_string),
            outbox: launch.playstate_outbox.clone(),
        })
    }

    pub(crate) fn base_url(&self) -> &str {
        &self.base_url
    }

    pub(crate) fn item_id(&self) -> &str {
        &self.item_id
    }

    pub(crate) fn media_source_id(&self) -> Option<&str> {
        self.media_source_id.as_deref()
    }

    pub(crate) fn auth_headers(&self) -> &[HttpHeader] {
        &self.auth_headers
    }
}

fn now_playing_queue(queue: &QueueReport) -> Value {
    Value::Array(
        queue
            .entries
            .iter()
            .map(|entry| json!({ "Id": entry.item_id, "PlaylistItemId": entry.playlist_item_id.as_str() }))
            .collect(),
    )
}

pub fn playback_progress_body(session: &PlaybackSession, state: &ReportingState) -> Value {
    let mut body = Map::new();
    insert_common_body_fields(&mut body, session, state);
    body.insert(
        "PlaybackStartTimeTicks".to_string(),
        json!(session.playback_start_time_ticks),
    );
    Value::Object(body)
}

pub fn playback_stop_body(
    session: &PlaybackSession,
    state: &ReportingState,
    failed: bool,
) -> Value {
    let mut body = Map::new();
    insert_stop_body_fields(&mut body, session, state);
    body.insert("Failed".to_string(), json!(failed));
    Value::Object(body)
}

fn insert_common_body_fields(
    body: &mut Map<String, Value>,
    session: &PlaybackSession,
    state: &ReportingState,
) {
    body.insert("ItemId".to_string(), json!(session.item_id));
    insert_string_opt(body, "MediaSourceId", session.media_source_id.as_deref());
    insert_string_opt(body, "PlaySessionId", session.play_session_id.as_deref());
    insert_string_opt(body, "PlaylistItemId", session.playlist_item_id.as_deref());
    insert_i64_opt(body, "AudioStreamIndex", session.audio_stream_index);
    insert_i64_opt(body, "SubtitleStreamIndex", session.subtitle_stream_index);
    if let Some(queue) = &session.queue {
        body.insert("NowPlayingQueue".to_string(), queue.clone());
    }
    body.insert(
        "PositionTicks".to_string(),
        json!(state.position_ticks.max(0)),
    );
    body.insert(
        "PlaybackStartPositionTicks".to_string(),
        json!(session.start_position_ticks),
    );
    body.insert("CanSeek".to_string(), json!(can_seek(session, state)));
    body.insert("IsPaused".to_string(), json!(state.pause));
    body.insert("IsMuted".to_string(), json!(state.mute.unwrap_or(false)));
    body.insert("PlayMethod".to_string(), json!(session.play_method));
    body.insert(
        "VolumeLevel".to_string(),
        json!(state.volume.unwrap_or(100)),
    );
    body.insert("RepeatMode".to_string(), json!("RepeatNone"));
    body.insert("BufferedRanges".to_string(), json!([]));
}

fn insert_stop_body_fields(
    body: &mut Map<String, Value>,
    session: &PlaybackSession,
    state: &ReportingState,
) {
    body.insert("ItemId".to_string(), json!(session.item_id));
    insert_string_opt(body, "MediaSourceId", session.media_source_id.as_deref());
    insert_string_opt(body, "PlaySessionId", session.play_session_id.as_deref());
    insert_string_opt(body, "PlaylistItemId", session.playlist_item_id.as_deref());
    if let Some(queue) = &session.queue {
        body.insert("NowPlayingQueue".to_string(), queue.clone());
    }
    body.insert(
        "PositionTicks".to_string(),
        json!(state.position_ticks.max(0)),
    );
}

fn insert_string_opt(body: &mut Map<String, Value>, key: &str, value: Option<&str>) {
    if let Some(value) = non_empty(value) {
        body.insert(key.to_string(), json!(value));
    }
}

fn insert_i64_opt(body: &mut Map<String, Value>, key: &str, value: Option<i64>) {
    if let Some(value) = value {
        body.insert(key.to_string(), json!(value));
    }
}

fn can_seek(session: &PlaybackSession, state: &ReportingState) -> bool {
    state.duration_ticks.unwrap_or(0) > 0 || session.runtime_ticks.unwrap_or(0) > 0
}

fn playback_auth_headers(launch: &PlaybackRequest) -> Vec<HttpHeader> {
    let token = token_from_launch(launch);
    let mut headers = Vec::new();
    let mut seen = HashSet::<String>::new();

    for header in &launch.headers {
        let Some(name) = non_empty(Some(header.name.as_str())) else {
            continue;
        };
        if !is_forwardable_auth_header(name) {
            continue;
        }
        let Some(value) = non_empty(Some(header.value.as_str())) else {
            continue;
        };
        push_unique_header(&mut headers, &mut seen, name, value);
    }

    if let Some(token) = non_empty(token.as_deref()) {
        if !has_auth_header(&headers) {
            let authorization = minimal_authorization_header(token);
            push_unique_header(&mut headers, &mut seen, "Authorization", &authorization);
        }
        if !has_token_header(&headers) {
            push_unique_header(&mut headers, &mut seen, "X-Emby-Token", token);
        }
    }

    headers
}

fn token_from_launch(launch: &PlaybackRequest) -> Option<String> {
    for header_name in ["X-Emby-Token", "X-MediaBrowser-Token"] {
        if let Some(value) = header_value(launch, header_name) {
            return Some(value);
        }
    }

    if let Some(value) = header_value(launch, "Authorization")
        && let Some(token) = token_from_authorization(&value)
    {
        return Some(token);
    }

    query_auth_token(&launch.media_url)
}

fn token_from_authorization(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.len() >= 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
        return non_empty(Some(&trimmed[7..])).map(str::to_string);
    }
    auth_parameter(trimmed, "Token")
}

fn auth_parameter(value: &str, key: &str) -> Option<String> {
    let lower = value.to_ascii_lowercase();
    let needle = format!("{}=", key.to_ascii_lowercase());
    let index = lower.find(&needle)? + needle.len();
    let rest = value[index..].trim_start();
    if let Some(rest) = rest.strip_prefix('"') {
        let end = rest.find('"').unwrap_or(rest.len());
        return non_empty(Some(&rest[..end])).map(str::to_string);
    }
    let end = rest
        .find(|ch: char| ch == ',' || ch.is_ascii_whitespace())
        .unwrap_or(rest.len());
    non_empty(Some(&rest[..end])).map(str::to_string)
}

fn header_value(launch: &PlaybackRequest, name: &str) -> Option<String> {
    launch.headers.iter().find_map(|header| {
        header
            .name
            .eq_ignore_ascii_case(name)
            .then(|| header.value.trim().to_string())
            .filter(|value| !value.is_empty())
    })
}

fn has_auth_header(headers: &[HttpHeader]) -> bool {
    headers.iter().any(|header| {
        header.name.eq_ignore_ascii_case("Authorization")
            || header.name.eq_ignore_ascii_case("X-Emby-Authorization")
    })
}

fn has_token_header(headers: &[HttpHeader]) -> bool {
    headers.iter().any(|header| {
        header.name.eq_ignore_ascii_case("X-Emby-Token")
            || header.name.eq_ignore_ascii_case("X-MediaBrowser-Token")
    })
}

fn minimal_authorization_header(token: &str) -> String {
    format!("MediaBrowser Token=\"{}\"", sanitize_auth_value(token))
}

fn push_unique_header(
    headers: &mut Vec<HttpHeader>,
    seen: &mut HashSet<String>,
    name: &str,
    value: &str,
) {
    let name = sanitize_header_name(name);
    let value = sanitize_header_value(value);
    if name.is_empty() || value.is_empty() {
        return;
    }
    if seen.insert(name.to_ascii_lowercase()) {
        headers.push(HttpHeader { name, value });
    }
}

fn is_forwardable_auth_header(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "authorization"
            | "x-emby-authorization"
            | "x-emby-token"
            | "x-mediabrowser-token"
            | "cookie"
    )
}

fn sanitize_header_name(value: &str) -> String {
    value
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'))
        .collect()
}

fn sanitize_header_value(value: &str) -> String {
    value
        .trim()
        .chars()
        .filter(|ch| !matches!(ch, '\0' | '\r' | '\n'))
        .collect()
}

fn sanitize_auth_value(value: &str) -> String {
    value
        .chars()
        .filter(|ch| !matches!(ch, '\0' | '\r' | '\n' | '"'))
        .collect()
}

fn server_base_url(media_url: &str) -> Option<String> {
    let (scheme, _) = media_url.split_once("://")?;
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let scheme_end = scheme.len() + 3;
    let after_scheme = &media_url[scheme_end..];
    let host_end = after_scheme.find('/').unwrap_or(after_scheme.len());
    if host_end == 0 {
        return None;
    }

    let origin_end = scheme_end + host_end;
    let origin = &media_url[..origin_end];
    let path = &media_url[origin_end..];
    let lower_path = path.to_ascii_lowercase();
    let base_path_end = lower_path
        .find("/videos/")
        .or_else(|| lower_path.find("/audio/"))
        .unwrap_or(0);
    let base_path = path[..base_path_end].trim_end_matches('/');

    Some(format!("{origin}{base_path}"))
}

fn unix_now_ticks() -> i64 {
    i64::try_from(crate::app::clock::since_epoch().as_nanos() / 100).unwrap_or(i64::MAX)
}

#[cfg(test)]
pub(crate) fn playstate_test_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg(test)]
pub(crate) struct TestHttpRequest {
    pub(crate) request_line: String,
    pub(crate) token: Option<String>,
    pub(crate) body: String,
}

#[cfg(test)]
pub(crate) fn read_test_http_request(stream: &mut std::net::TcpStream) -> TestHttpRequest {
    use std::io::Read;

    let mut raw = Vec::new();
    let mut chunk = [0u8; 1024];
    let mut header_end = None;
    let mut content_length = 0usize;
    while let Ok(read) = stream.read(&mut chunk) {
        if read == 0 {
            break;
        }
        raw.extend_from_slice(&chunk[..read]);
        if header_end.is_none()
            && let Some(pos) = raw.windows(4).position(|window| window == b"\r\n\r\n")
        {
            let end = pos + 4;
            header_end = Some(end);
            let head = String::from_utf8_lossy(&raw[..pos]);
            for header in head.lines().skip(1) {
                if let Some((name, value)) = header.split_once(':')
                    && name.eq_ignore_ascii_case("content-length")
                {
                    content_length = value.trim().parse().unwrap_or(0);
                }
            }
        }
        if let Some(end) = header_end
            && raw.len() >= end + content_length
        {
            break;
        }
    }

    let Some(end) = header_end else {
        return TestHttpRequest {
            request_line: String::new(),
            token: None,
            body: String::new(),
        };
    };
    let head = String::from_utf8_lossy(&raw[..end - 4]);
    let mut lines = head.lines();
    let request_line = lines.next().unwrap_or_default().trim().to_string();
    let mut token = None;
    for header in lines {
        let Some((name, value)) = header.split_once(':') else {
            continue;
        };
        if name.eq_ignore_ascii_case("x-emby-token") {
            token = Some(value.trim().to_string());
            break;
        }
        if name.eq_ignore_ascii_case("authorization")
            && let Some((_, tail)) = value.split_once("Token=\"")
            && let Some((parsed, _)) = tail.split_once('"')
        {
            token = Some(parsed.to_string());
        }
    }
    let body_end = (end + content_length).min(raw.len());
    let body = String::from_utf8_lossy(&raw[end..body_end]).into_owned();
    TestHttpRequest {
        request_line,
        token,
        body,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        PlaybackSession, ReportingState, playback_progress_body, playback_stop_body,
        server_base_url,
    };
    use crate::playback::{HttpHeader, PlaybackRequest};

    #[test]
    fn extracts_server_base_with_subpath() {
        assert_eq!(
            server_base_url("https://example.test/jellyfin/Videos/abc/stream.mkv?api_key=x")
                .as_deref(),
            Some("https://example.test/jellyfin")
        );
    }

    #[test]
    fn playback_bodies_carry_the_session_and_the_resume_position() {
        let mut launch = PlaybackRequest::new("https://example.test/Videos/item/stream.mkv");
        launch.item_id = Some("item".to_string());
        launch.play_session_id = Some("session".to_string());
        launch.headers = vec![HttpHeader {
            name: "X-Emby-Token".to_string(),
            value: "secret".to_string(),
        }];
        launch.runtime_ticks = Some(120_000_000);

        let session = PlaybackSession::from_launch(&launch).expect("session");
        let state = ReportingState {
            position_ticks: 10_000_000,
            pause: true,
            duration_ticks: Some(120_000_000),
            volume: Some(77),
            mute: Some(true),
            eof_reached: false,
        };
        let progress = playback_progress_body(&session, &state);
        assert_eq!(progress["ItemId"], "item");
        assert_eq!(progress["PlaySessionId"], "session");

        let stopped = playback_stop_body(&session, &state, true);
        assert_eq!(stopped["PositionTicks"], 10_000_000);
    }
}
