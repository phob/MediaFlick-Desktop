use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::app::build_info;
use crate::app::urls::{build_query, join_url};
use crate::jellyfin::version::ServerTooOld;

use super::transport::TransportError;

const HTTP_TIMEOUT: Duration = Duration::from_secs(120);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const PLAYSTATE_TIMEOUT: Duration = Duration::from_secs(5);
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const PROBE_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_IDLE_CONNECTIONS: usize = 32;
const MAX_IDLE_CONNECTIONS_PER_HOST: usize = 16;
const MAX_IDLE_AGE: Duration = Duration::from_secs(90);
const MAX_ATTEMPTS: u32 = 3;
const RETRY_BUDGET: Duration = HTTP_TIMEOUT;
const CANCEL_POLL_INTERVAL: Duration = Duration::from_millis(25);
pub const BYTE_RESPONSE_LIMIT: u64 = 64 * 1024 * 1024;

pub const CLIENT_NAME: &str = build_info::APP_NAME;

#[derive(Debug, Clone)]
pub struct ByteResponse {
    pub status: u16,
    pub content_type: String,
    pub content_range: Option<String>,
    pub accept_ranges: Option<String>,
    pub body: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApiError {
    Unauthorized,
    Status { status: u16 },
    RateLimited { retry_after_secs: Option<u64> },
    Remote { status: u16, message: String },
    Transport(TransportError),
    Decode(String),
    Storage(String),
    NotConfigured,
    Cancelled,
    AccountChanged,
    ServerTooOld(ServerTooOld),
    Redirected,
    NotOverHttps(Box<Self>),
}

impl ApiError {
    pub fn is_retryable(&self) -> bool {
        match self {
            Self::Transport(_) | Self::RateLimited { .. } => true,
            Self::Status { status } | Self::Remote { status, .. } => *status >= 500,
            Self::Unauthorized
            | Self::Decode(_)
            | Self::Storage(_)
            | Self::NotConfigured
            | Self::Cancelled
            | Self::AccountChanged
            | Self::ServerTooOld(_)
            | Self::Redirected
            | Self::NotOverHttps(_) => false,
        }
    }

    pub fn retry_after(&self) -> Option<Duration> {
        match self {
            Self::RateLimited {
                retry_after_secs: Some(seconds),
            } => Some(Duration::from_secs(*seconds)),
            _ => None,
        }
    }

    pub fn client_status(&self) -> u16 {
        match self {
            Self::Unauthorized => 401,
            Self::RateLimited { .. } => 429,
            Self::Status { status } | Self::Remote { status, .. } => *status,
            Self::NotConfigured
            | Self::AccountChanged
            | Self::ServerTooOld(_)
            | Self::Redirected => 409,
            Self::Cancelled => 499,
            Self::Transport(_) | Self::Decode(_) | Self::NotOverHttps(_) => 502,
            Self::Storage(_) => 500,
        }
    }
}

impl fmt::Display for ApiError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unauthorized => write!(formatter, "the Jellyfin server rejected the session"),
            Self::Status { status } => write!(formatter, "Jellyfin returned HTTP {status}"),
            Self::RateLimited {
                retry_after_secs: Some(seconds),
            } => write!(
                formatter,
                "Jellyfin rate limited requests; retrying after {seconds} seconds"
            ),
            Self::RateLimited { .. } => write!(formatter, "Jellyfin rate limited requests"),
            Self::Remote { message, .. } => write!(formatter, "{message}"),
            Self::Transport(error) => write!(formatter, "{error}"),
            Self::Decode(message) => {
                write!(formatter, "unexpected Jellyfin response: {message}")
            }
            Self::Storage(message) => write!(formatter, "the local library failed: {message}"),
            Self::NotConfigured => write!(formatter, "no Jellyfin server is configured"),
            Self::Cancelled => write!(formatter, "the request was cancelled"),
            Self::AccountChanged => write!(
                formatter,
                "the Jellyfin account changed while the request was running"
            ),
            Self::ServerTooOld(too_old) => write!(
                formatter,
                "This server runs Jellyfin {}. MediaFlick needs Jellyfin {} or newer.",
                too_old.version, too_old.minimum
            ),
            Self::Redirected => write!(
                formatter,
                "This address redirects to another one, so MediaFlick stopped signing in. Enter the server's final address, usually the one starting with https://."
            ),
            Self::NotOverHttps(error) => {
                match **error {
                    Self::Unauthorized | Self::Status { .. } => write!(
                        formatter,
                        "the site that answers over HTTPS at this address is not a Jellyfin server"
                    )?,
                    _ => write!(formatter, "{error}")?,
                }
                write!(
                    formatter,
                    ". If this server uses HTTP, type http:// before its address."
                )
            }
        }
    }
}

impl std::error::Error for ApiError {}

impl From<rusqlite::Error> for ApiError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Storage(error.to_string())
    }
}

#[derive(Clone)]
pub struct JellyfinClient {
    agent: ureq::Agent,
    playstate_agent: ureq::Agent,
    base_url: String,
    device_id: String,
    device_name: String,
    token: Option<String>,
    cancelled: Option<Arc<AtomicBool>>,
    max_attempts: u32,
}

struct SharedAgents {
    core: ureq::Agent,
    playstate: ureq::Agent,
    probe: ureq::Agent,
    sign_in: ureq::Agent,
}

static SHARED_AGENTS: LazyLock<SharedAgents> = LazyLock::new(|| {
    let configure = |global: Duration, connect: Duration| {
        ureq::Agent::config_builder()
            .timeout_global(Some(global))
            .timeout_connect(Some(connect))
            .max_idle_connections(MAX_IDLE_CONNECTIONS)
            .max_idle_connections_per_host(MAX_IDLE_CONNECTIONS_PER_HOST)
            .max_idle_age(MAX_IDLE_AGE)
            .http_status_as_error(false)
            .user_agent(format!("mediaflick-desktop/{}", build_info::APP_VERSION))
    };
    SharedAgents {
        core: configure(HTTP_TIMEOUT, CONNECT_TIMEOUT).build().into(),
        playstate: configure(PLAYSTATE_TIMEOUT, PLAYSTATE_TIMEOUT)
            .build()
            .into(),
        probe: configure(PROBE_TIMEOUT, PROBE_CONNECT_TIMEOUT)
            .max_redirects(0)
            .build()
            .into(),
        sign_in: configure(HTTP_TIMEOUT, CONNECT_TIMEOUT)
            .max_redirects(0)
            .build()
            .into(),
    }
});

pub(in crate::jellyfin) fn shared_playstate_agent() -> &'static ureq::Agent {
    &SHARED_AGENTS.playstate
}

impl JellyfinClient {
    pub fn new(base_url: &str, device_id: &str, token: Option<&str>) -> Self {
        Self {
            agent: SHARED_AGENTS.core.clone(),
            playstate_agent: SHARED_AGENTS.playstate.clone(),
            base_url: base_url.trim_end_matches('/').to_string(),
            device_id: device_id.to_string(),
            device_name: device_name(),
            token: token
                .map(str::trim)
                .filter(|token| !token.is_empty())
                .map(str::to_string),
            cancelled: None,
            max_attempts: MAX_ATTEMPTS,
        }
    }

    pub fn with_cancellation(mut self, cancelled: Arc<AtomicBool>) -> Self {
        self.cancelled = Some(cancelled);
        self
    }

    pub fn probing(mut self) -> Self {
        self.agent = SHARED_AGENTS.probe.clone();
        self.max_attempts = 1;
        self
    }

    pub fn refusing_redirects(mut self) -> Self {
        self.agent = SHARED_AGENTS.sign_in.clone();
        self
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled
            .as_deref()
            .is_some_and(|flag| flag.load(Ordering::Relaxed))
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    #[cfg(test)]
    pub fn token(&self) -> Option<&str> {
        self.token.as_deref()
    }

    pub fn authorization_header(&self) -> String {
        let mut header = format!(
            "MediaBrowser Client=\"{}\", Device=\"{}\", DeviceId=\"{}\", Version=\"{}\"",
            quote(CLIENT_NAME),
            quote(&self.device_name),
            quote(&self.device_id),
            quote(build_info::APP_VERSION)
        );
        if let Some(token) = &self.token {
            header.push_str(&format!(", Token=\"{}\"", quote(token)));
        }
        header
    }

    pub fn auth_headers(&self) -> Vec<crate::playback::HttpHeader> {
        let mut headers = vec![crate::playback::HttpHeader {
            name: "Authorization".to_string(),
            value: self.authorization_header(),
        }];
        if let Some(token) = &self.token {
            headers.push(crate::playback::HttpHeader {
                name: "X-Emby-Token".to_string(),
                value: token.clone(),
            });
        }
        headers
    }

    pub fn url(&self, path: &str, query: &[(&str, String)]) -> String {
        let url = join_url(&self.base_url, path);
        if query.is_empty() {
            url
        } else {
            format!("{url}?{}", build_query(query))
        }
    }

    pub fn get_json<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, String)],
    ) -> Result<T, ApiError> {
        let url = self.url(path, query);
        let response = self.core_send(path, || self.json(self.agent.get(&url)).call())?;
        read_json(response, Diagnostics::Relayed)
    }

    pub fn get_bytes(
        &self,
        path: &str,
        query: &[(&str, String)],
    ) -> Result<(Vec<u8>, String), ApiError> {
        let response = self.get_bytes_range(path, query, None, BYTE_RESPONSE_LIMIT)?;
        Ok((response.body, response.content_type))
    }

    pub fn get_bytes_range(
        &self,
        path: &str,
        query: &[(&str, String)],
        range: Option<&str>,
        limit: u64,
    ) -> Result<ByteResponse, ApiError> {
        let url = self.url(path, query);
        let mut response = self.core_send(path, || {
            let mut request = self
                .agent
                .get(url.as_str())
                .header("Authorization", self.authorization_header());
            if let Some(range) = range {
                request = request.header("Range", range);
            }
            request.call()
        })?;
        let status = response.status().as_u16();
        let content_type = header(&response, "content-type")
            .unwrap_or_else(|| "application/octet-stream".to_string());
        let content_range = header(&response, "content-range");
        let accept_ranges = header(&response, "accept-ranges");
        let body = read_bytes(&mut response, limit)?;
        Ok(ByteResponse {
            status,
            content_type,
            content_range,
            accept_ranges,
            body,
        })
    }

    pub fn post_json<B: Serialize, T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, String)],
        body: &B,
    ) -> Result<T, ApiError> {
        let url = self.url(path, query);
        let response = self.core_send(path, || {
            self.json(self.agent.post(url.as_str())).send_json(body)
        })?;
        read_json(response, Diagnostics::Relayed)
    }

    pub fn post_empty<B: Serialize>(
        &self,
        path: &str,
        query: &[(&str, String)],
        body: &B,
    ) -> Result<(), ApiError> {
        let url = self.url(path, query);
        self.core_send(path, || {
            self.json(self.agent.post(url.as_str())).send_json(body)
        })
        .map(|_| ())
    }

    pub fn delete(&self, path: &str, query: &[(&str, String)]) -> Result<(), ApiError> {
        let url = self.url(path, query);
        self.core_send(path, || self.json(self.agent.delete(url.as_str())).call())
            .map(|_| ())
    }

    pub fn post_playstate_once(
        &self,
        path: &str,
        body: &serde_json::Value,
    ) -> Result<u16, ApiError> {
        if self.is_cancelled() {
            return Err(ApiError::Cancelled);
        }
        let url = self.url(path, &[]);
        let response = self
            .json(self.playstate_agent.post(url.as_str()))
            .send_json(body)
            .map_err(|error| transport_error(&error))?;
        playstate_response(response).map(|ok| ok.status().as_u16())
    }

    pub fn delete_playstate_once(
        &self,
        path: &str,
        query: &[(&str, String)],
    ) -> Result<u16, ApiError> {
        if self.is_cancelled() {
            return Err(ApiError::Cancelled);
        }
        let url = self.url(path, query);
        let response = self
            .json(self.playstate_agent.delete(url.as_str()))
            .call()
            .map_err(|error| transport_error(&error))?;
        playstate_response(response).map(|ok| ok.status().as_u16())
    }

    pub fn companion_get_json<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, String)],
    ) -> Result<T, ApiError> {
        let url = self.url(path, query);
        let response =
            self.companion_send(path, Attempts::Retried, Diagnostics::Relayed, || {
                self.json(self.agent.get(url.as_str())).call()
            })?;
        read_json(response, Diagnostics::Relayed)
    }

    pub fn companion_get_bytes(
        &self,
        path: &str,
        query: &[(&str, String)],
    ) -> Result<(Vec<u8>, String), ApiError> {
        let url = self.url(path, query);
        let mut response =
            self.companion_send(path, Attempts::Retried, Diagnostics::Relayed, || {
                self.agent
                    .get(url.as_str())
                    .header("Authorization", self.authorization_header())
                    .call()
            })?;
        let content_type = header(&response, "content-type")
            .unwrap_or_else(|| "application/octet-stream".to_string());
        Ok((read_bytes(&mut response, 12 * 1024 * 1024)?, content_type))
    }

    pub fn companion_post_json_once<B: Serialize, T: DeserializeOwned>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<T, ApiError> {
        let url = self.url(path, &[]);
        let response = self.companion_send(path, Attempts::Once, Diagnostics::Relayed, || {
            self.json(self.agent.post(url.as_str())).send_json(body)
        })?;
        read_json(response, Diagnostics::Relayed)
    }

    pub fn companion_post_ratings_json_once<B: Serialize, T: DeserializeOwned>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<T, ApiError> {
        let url = self.url(path, &[]);
        let response = self.companion_send(path, Attempts::Once, Diagnostics::Withheld, || {
            self.json(self.agent.post(url.as_str())).send_json(body)
        })?;
        read_json(response, Diagnostics::Withheld)
    }

    pub fn companion_get_info_json<T: DeserializeOwned>(&self, path: &str) -> Result<T, ApiError> {
        let url = self.url(path, &[]);
        let response =
            self.companion_send(path, Attempts::Retried, Diagnostics::Withheld, || {
                self.json(self.agent.get(url.as_str())).call()
            })?;
        read_json(response, Diagnostics::Withheld)
    }

    pub fn companion_delete_once(&self, path: &str) -> Result<(), ApiError> {
        let url = self.url(path, &[]);
        self.companion_send(path, Attempts::Once, Diagnostics::Relayed, || {
            self.json(self.agent.delete(url.as_str())).call()
        })
        .map(|_| ())
    }

    fn json<B>(&self, request: ureq::RequestBuilder<B>) -> ureq::RequestBuilder<B> {
        request
            .header("Accept", "application/json")
            .header("Authorization", self.authorization_header())
    }

    fn core_send(
        &self,
        path: &str,
        send: impl Fn() -> Result<Response, ureq::Error>,
    ) -> Result<Response, ApiError> {
        self.with_retry(path, || {
            let response = send().map_err(|error| transport_error(&error))?;
            if response.status().is_redirection() && self.agent.config().max_redirects() == 0 {
                return Err(ApiError::Redirected);
            }
            core_response(response)
        })
    }

    fn companion_send(
        &self,
        path: &str,
        attempts: Attempts,
        diagnostics: Diagnostics,
        send: impl Fn() -> Result<Response, ureq::Error>,
    ) -> Result<Response, ApiError> {
        let attempt = || {
            let response = send().map_err(|error| match diagnostics {
                Diagnostics::Relayed => transport_error(&error),
                Diagnostics::Withheld => ApiError::Transport(TransportError::other(
                    "could not reach the MediaFlick Companion plugin",
                )),
            })?;
            companion_response(response, diagnostics)
        };
        match attempts {
            Attempts::Retried => self.with_retry(path, attempt),
            Attempts::Once => {
                if self.is_cancelled() {
                    Err(ApiError::Cancelled)
                } else {
                    attempt()
                }
            }
        }
    }

    fn sleep_backoff(&self, duration: Duration) -> bool {
        let Some(flag) = &self.cancelled else {
            std::thread::sleep(duration);
            return false;
        };
        let deadline = Instant::now() + duration;
        loop {
            if flag.load(Ordering::Relaxed) {
                return true;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return false;
            }
            std::thread::sleep(remaining.min(CANCEL_POLL_INTERVAL));
        }
    }

    fn with_retry<T>(
        &self,
        path: &str,
        mut call: impl FnMut() -> Result<T, ApiError>,
    ) -> Result<T, ApiError> {
        let deadline = Instant::now() + RETRY_BUDGET;
        let mut attempt = 0;
        loop {
            if self.is_cancelled() {
                return Err(ApiError::Cancelled);
            }
            attempt += 1;
            match call() {
                Ok(value) => return Ok(value),
                Err(error) if error.is_retryable() && attempt < self.max_attempts => {
                    if self.is_cancelled() {
                        return Err(ApiError::Cancelled);
                    }
                    let backoff = error
                        .retry_after()
                        .unwrap_or_else(|| Duration::from_millis(250 * (1u64 << (attempt - 1))));
                    if deadline.saturating_duration_since(Instant::now()) <= backoff {
                        tracing::debug!(
                            target: "jellyfin.api",
                            path,
                            attempt,
                            "giving up on the Jellyfin request, the retry budget is spent: {error}"
                        );
                        return Err(error);
                    }
                    tracing::debug!(
                        target: "jellyfin.api",
                        path,
                        attempt,
                        "retrying Jellyfin request after {error}"
                    );
                    if self.sleep_backoff(backoff) {
                        return Err(ApiError::Cancelled);
                    }
                }
                Err(error) => {
                    if error == ApiError::Unauthorized {
                        tracing::warn!(target: "jellyfin.api", path, "Jellyfin rejected the session token");
                    } else {
                        tracing::debug!(target: "jellyfin.api", path, "Jellyfin request failed: {error}");
                    }
                    return Err(error);
                }
            }
        }
    }
}

type Response = ureq::http::Response<ureq::Body>;

#[derive(Debug, Clone, Copy)]
enum Attempts {
    Retried,
    Once,
}

#[derive(Debug, Clone, Copy)]
enum Diagnostics {
    Relayed,
    Withheld,
}

fn transport_error(error: &ureq::Error) -> ApiError {
    ApiError::Transport(error.into())
}

fn status_response(
    response: Response,
    forbidden_is_unauthorized: bool,
) -> Result<Response, ApiError> {
    let status = response.status().as_u16();
    match status {
        200..=399 => Ok(response),
        401 => Err(ApiError::Unauthorized),
        403 if forbidden_is_unauthorized => Err(ApiError::Unauthorized),
        429 => {
            let retry_after_secs = response
                .headers()
                .get("retry-after")
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.trim().parse::<u64>().ok());
            Err(ApiError::RateLimited { retry_after_secs })
        }
        _ => Err(ApiError::Status { status }),
    }
}

fn core_response(response: Response) -> Result<Response, ApiError> {
    status_response(response, true)
}

fn playstate_response(response: Response) -> Result<Response, ApiError> {
    status_response(response, false)
}

fn companion_response(
    mut response: Response,
    diagnostics: Diagnostics,
) -> Result<Response, ApiError> {
    let status = response.status().as_u16();
    match (status, diagnostics) {
        (401, _) => Err(ApiError::Unauthorized),
        (400.., Diagnostics::Relayed) => Err(companion_status_error(&mut response, status)),
        (400.., Diagnostics::Withheld) => Err(ApiError::Status { status }),
        _ => Ok(response),
    }
}

fn read_json<T: DeserializeOwned>(
    mut response: Response,
    diagnostics: Diagnostics,
) -> Result<T, ApiError> {
    response
        .body_mut()
        .read_json::<T>()
        .map_err(|error| match diagnostics {
            Diagnostics::Relayed => ApiError::Decode(error.to_string()),
            Diagnostics::Withheld => {
                ApiError::Decode("the companion returned an invalid response".to_string())
            }
        })
}

fn read_bytes(response: &mut Response, limit: u64) -> Result<Vec<u8>, ApiError> {
    response
        .body_mut()
        .with_config()
        .limit(limit)
        .read_to_vec()
        .map_err(|error| transport_error(&error))
}

fn header(response: &Response, name: &str) -> Option<String> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

fn companion_status_error(response: &mut Response, status: u16) -> ApiError {
    let message = response
        .body_mut()
        .read_json::<serde_json::Value>()
        .ok()
        .and_then(|body| body["error"].as_str().map(str::to_string))
        .filter(|message| !message.trim().is_empty())
        .unwrap_or_else(|| format!("the companion returned HTTP {status}"));
    ApiError::Remote { status, message }
}

fn device_name() -> String {
    for variable in ["COMPUTERNAME", "HOSTNAME", "HOST"] {
        if let Some(value) = std::env::var_os(variable)
            && let Some(value) = value.to_str()
            && !value.trim().is_empty()
        {
            return value.trim().to_string();
        }
    }
    "Desktop".to_string()
}

fn quote(value: &str) -> String {
    value
        .chars()
        .filter(|ch| !matches!(ch, '"' | '\r' | '\n' | '\0'))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{ApiError, JellyfinClient};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::thread;

    #[test]
    fn quotes_and_newlines_cannot_escape_a_header_parameter() {
        let client = JellyfinClient::new(
            "http://server",
            "evil\", Token=\"stolen\"\r\nX-Injected: 1",
            Some("secret"),
        );
        let header = client.authorization_header();
        assert!(!header.contains(['\r', '\n']), "{header}");
        assert_eq!(header.matches("Token=\"").count(), 1, "{header}");
        assert!(header.ends_with("Token=\"secret\""), "{header}");
    }

    fn read_request(stream: &mut TcpStream) -> String {
        let mut reader = BufReader::new(stream);
        let mut request_line = String::new();
        reader.read_line(&mut request_line).expect("request line");
        let mut length = 0;
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).expect("header") == 0 || line == "\r\n" {
                break;
            }
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                length = value.trim().parse().expect("content length");
            }
        }
        reader.read_exact(&mut vec![0; length]).expect("body");
        request_line.trim_end().to_string()
    }

    fn serve(responses: Vec<&'static str>) -> (String, thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = format!("http://{}", listener.local_addr().expect("address"));
        let server = thread::spawn(move || {
            responses
                .into_iter()
                .map(|response| {
                    let (mut stream, _) = listener.accept().expect("accept");
                    let request_line = read_request(&mut stream);
                    stream.write_all(response.as_bytes()).expect("response");
                    request_line
                })
                .collect()
        });
        (address, server)
    }

    const FORBIDDEN: &str =
        "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    const UNAVAILABLE: &str =
        "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

    #[test]
    fn companion_permissions_do_not_expire_the_jellyfin_session() {
        let (address, server) = serve(vec![FORBIDDEN]);
        let client = JellyfinClient::new(&address, "device", Some("token"));
        assert_eq!(
            client.companion_get_info_json::<serde_json::Value>("/MediaFlick/info"),
            Err(ApiError::Status { status: 403 })
        );
        server.join().expect("server");
    }

    #[test]
    fn companion_writes_run_once() {
        let (address, server) = serve(vec![UNAVAILABLE]);
        let client = JellyfinClient::new(&address, "device", Some("token"));
        let error = client
            .companion_post_json_once::<_, serde_json::Value>("/MediaFlick/seerr/request", &())
            .expect_err("one attempt");
        assert!(
            matches!(error, ApiError::Remote { status: 503, .. }),
            "{error:?}"
        );
        server.join().expect("server");
    }

    #[test]
    fn retry_after_seconds_are_preserved_for_background_scheduling() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = listener.local_addr().expect("address");
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            read_request(&mut stream);
            write!(
                stream,
                "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 600\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .expect("response");
        });
        let client = JellyfinClient::new(&format!("http://{address}"), "device", Some("token"));

        let error = client
            .get_json::<serde_json::Value>("/Items", &[])
            .expect_err("rate limit");

        assert_eq!(
            error,
            ApiError::RateLimited {
                retry_after_secs: Some(600)
            }
        );
        server.join().expect("server");
    }

    #[test]
    fn companion_byte_requests_reject_error_bodies() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = listener.local_addr().expect("address");
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            read_request(&mut stream);
            let body = r#"{"error":"Artwork not available"}"#;
            write!(
                stream,
                "HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .expect("response");
        });
        let client = JellyfinClient::new(&format!("http://{address}"), "device", Some("token"));

        let error = client
            .companion_get_bytes("/MediaFlick/artwork", &[])
            .expect_err("error body");

        assert_eq!(
            error,
            ApiError::Remote {
                status: 404,
                message: "Artwork not available".to_string()
            }
        );
        server.join().expect("server");
    }

    #[test]
    fn get_bytes_range_allows_exact_limit_and_rejects_one_byte_over() {
        let cases: &[(u64, &[u8], bool, bool)] = &[
            (0, b"", false, true),
            (0, b"x", false, false),
            (5, b"hello", false, true),
            (5, b"hello!", false, false),
            (5, b"hello", true, true),
            (5, b"hello!", true, false),
        ];
        for &(limit, payload, chunked, should_succeed) in cases {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
            let address = listener.local_addr().expect("address");
            let body = payload.to_vec();
            let server = thread::spawn(move || {
                let (mut stream, _) = listener.accept().expect("accept");
                read_request(&mut stream);
                if chunked {
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(&body);
                    let _ = stream.write_all(b"\r\n0\r\n\r\n");
                } else {
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(&body);
                }
            });
            let client = JellyfinClient::new(&format!("http://{address}"), "device", Some("token"));
            let result = client.get_bytes_range("/Items/1/File", &[], Some("bytes=0-4"), limit);
            if should_succeed {
                let response = result.expect("exact limit should succeed");
                assert_eq!(response.body, payload);
            } else {
                let error = result.expect_err("over limit should fail");
                assert!(matches!(error, ApiError::Transport(_)), "{error:?}");
            }
            server.join().expect("server");
        }
    }
}
