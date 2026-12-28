use std::fmt;
use std::io::BufReader;
use std::net::IpAddr;
use std::sync::LazyLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub mod anthropic;
pub mod chat;
pub mod gemini;
pub mod responses;
pub mod sse;

#[cfg(test)]
mod tests;

const MAX_KEY_BYTES: usize = 512;
const MAX_MODEL_BYTES: usize = 200;
const MAX_URL_BYTES: usize = 512;
const MAX_LIST_BYTES: u64 = 4 * 1024 * 1024;
const MAX_ERROR_BYTES: u64 = 64 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const LIST_TIMEOUT: Duration = Duration::from_secs(20);
const STREAM_RECV_TIMEOUT: Duration = Duration::from_secs(90);
const STREAM_GLOBAL_TIMEOUT: Duration = Duration::from_secs(480);

pub(crate) static LIST_AGENT: LazyLock<ureq::Agent> = LazyLock::new(|| {
    ureq::Agent::config_builder()
        .timeout_connect(Some(CONNECT_TIMEOUT))
        .timeout_global(Some(LIST_TIMEOUT))
        .max_redirects(0)
        .http_status_as_error(false)
        .user_agent(format!("mediaflick-desktop/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
});

pub(crate) static STREAM_AGENT: LazyLock<ureq::Agent> = LazyLock::new(|| {
    ureq::Agent::config_builder()
        .timeout_connect(Some(CONNECT_TIMEOUT))
        .timeout_recv_body(Some(STREAM_RECV_TIMEOUT))
        .timeout_global(Some(STREAM_GLOBAL_TIMEOUT))
        .max_redirects(0)
        .http_status_as_error(false)
        .user_agent(format!("mediaflick-desktop/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
});

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum ProviderKind {
    Anthropic,
    OpenAi,
    OpenRouter,
    Gemini,
    Custom,
}

impl ProviderKind {
    pub const ALL: [Self; 5] = [
        Self::Anthropic,
        Self::OpenAi,
        Self::OpenRouter,
        Self::Gemini,
        Self::Custom,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::Anthropic => "anthropic",
            Self::OpenAi => "openai",
            Self::OpenRouter => "openrouter",
            Self::Gemini => "gemini",
            Self::Custom => "custom",
        }
    }

    pub fn from_id(value: &str) -> Option<Self> {
        match value {
            "anthropic" => Some(Self::Anthropic),
            "openai" => Some(Self::OpenAi),
            "openrouter" => Some(Self::OpenRouter),
            "gemini" => Some(Self::Gemini),
            "custom" => Some(Self::Custom),
            _ => None,
        }
    }

    pub fn default_model(self) -> &'static str {
        match self {
            Self::Anthropic => "claude-opus-5-6",
            Self::OpenAi => "gpt-5",
            Self::OpenRouter => "anthropic/claude-sonnet-4.5",
            Self::Gemini => "gemini-2.5-pro",
            Self::Custom => "",
        }
    }

    pub fn fixed_origin(self) -> Option<&'static str> {
        match self {
            Self::Anthropic => Some("https://api.anthropic.com"),
            Self::OpenAi => Some("https://api.openai.com"),
            Self::OpenRouter => Some("https://openrouter.ai/api"),
            Self::Gemini => Some("https://generativelanguage.googleapis.com"),
            Self::Custom => None,
        }
    }

    pub fn supports_web_search(self) -> bool {
        matches!(self, Self::Anthropic | Self::OpenAi | Self::OpenRouter)
    }

    pub fn requires_key(self) -> bool {
        !matches!(self, Self::Custom)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderConfig {
    pub kind: ProviderKind,
    pub api_key: Option<String>,
    pub base_url: Option<String>,
    pub model: String,
    pub web_search: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AiModel {
    pub id: String,
    pub label: String,
    pub supports_web_search: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AiSource {
    pub title: String,
    pub url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiError {
    KeyRejected,
    NoCredit,
    Busy,
    Declined,
    ModelNotFound,
    InvalidUrl,
    WebSearchUnsupported,
    Cancelled,
    Unavailable,
}

impl fmt::Display for AiError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::KeyRejected => "The provider did not accept this API key.",
            Self::NoCredit => "This AI account has no credit left.",
            Self::Busy => "The AI provider is busy. Try again in a minute.",
            Self::Declined => "The AI provider declined this request. Try other words.",
            Self::ModelNotFound => "The selected model is not available on this provider.",
            Self::InvalidUrl => {
                "Enter an HTTPS address, or an HTTP address on this computer or local network."
            }
            Self::WebSearchUnsupported => "This model does not support web search.",
            Self::Cancelled => "Discovery stopped.",
            Self::Unavailable => "The AI provider did not answer. Try again.",
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StreamEvent {
    Text(String),
    Searching(String),
    Source(AiSource),
}

pub struct StreamRequest<'a> {
    pub system: &'a str,
    pub user: &'a str,
    pub web_search: bool,
    pub max_tokens: u32,
}

pub fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= MAX_KEY_BYTES && key.bytes().all(|byte| byte.is_ascii_graphic())
}

pub fn valid_model_id(model: &str) -> bool {
    let trimmed = model.trim();
    !trimmed.is_empty()
        && trimmed.len() <= MAX_MODEL_BYTES
        && trimmed
            .bytes()
            .all(|byte| byte >= 0x20 && byte != 0x7f && byte != b'\\')
}

pub fn validate_custom_url(raw: &str) -> Result<String, AiError> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() || trimmed.len() > MAX_URL_BYTES {
        return Err(AiError::InvalidUrl);
    }
    if trimmed
        .bytes()
        .any(|byte| byte <= 0x20 || byte == 0x7f || matches!(byte, b'?' | b'#'))
    {
        return Err(AiError::InvalidUrl);
    }
    let (https, rest) = if let Some(rest) = trimmed.strip_prefix("https://") {
        (true, rest)
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        (false, rest)
    } else {
        return Err(AiError::InvalidUrl);
    };
    let authority = rest.split('/').next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err(AiError::InvalidUrl);
    }
    let host = extract_host(authority).ok_or(AiError::InvalidUrl)?;
    if !https && !is_local_host(host) {
        return Err(AiError::InvalidUrl);
    }
    Ok(trimmed.to_string())
}

fn extract_host(authority: &str) -> Option<&str> {
    if let Some(bracketed) = authority.strip_prefix('[') {
        let end = bracketed.find(']')?;
        let host = &bracketed[..end];
        let tail = &bracketed[end + 1..];
        if !tail.is_empty() && !valid_port(tail) {
            return None;
        }
        return (!host.is_empty()).then_some(host);
    }
    let (host, tail) = match authority.rsplit_once(':') {
        Some((host, port)) if !host.contains(':') => (host, Some(port)),
        _ => (authority, None),
    };
    if let Some(port) = tail
        && (port.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return None;
    }
    (!host.is_empty()).then_some(host)
}

fn valid_port(tail: &str) -> bool {
    tail.strip_prefix(':')
        .is_some_and(|port| !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit()))
}

fn is_local_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    if lower == "localhost" || lower.ends_with(".localhost") || lower.ends_with(".local") {
        return true;
    }
    match lower.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        Ok(IpAddr::V6(ip)) => ip.is_loopback() || (ip.segments()[0] & 0xfe00) == 0xfc00,
        Err(_) => false,
    }
}

pub fn safe_source_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.len() > 2048 || trimmed.bytes().any(|byte| byte <= 0x20 || byte == 0x7f) {
        return None;
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        Some(trimmed.to_string())
    } else {
        None
    }
}

pub fn resolve_base_url(kind: ProviderKind, base_url: Option<&str>) -> Result<String, AiError> {
    match kind.fixed_origin() {
        Some(origin) => Ok(origin.to_string()),
        None => validate_custom_url(base_url.unwrap_or_default()),
    }
}

pub fn list_models(
    kind: ProviderKind,
    key: Option<&str>,
    base_url: Option<&str>,
) -> Result<Vec<AiModel>, AiError> {
    let base = resolve_base_url(kind, base_url)?;
    let key = checked_key(kind, key)?;
    match kind {
        ProviderKind::Anthropic => anthropic::list_models(&base, key.unwrap_or_default()),
        ProviderKind::OpenAi => responses::list_models(&base, key.unwrap_or_default()),
        ProviderKind::OpenRouter => chat::list_models(&base, key, true),
        ProviderKind::Gemini => gemini::list_models(&base, key.unwrap_or_default()),
        ProviderKind::Custom => chat::list_models(&base, key, false),
    }
}

pub fn verify_config(config: &ProviderConfig) -> Result<Vec<AiModel>, AiError> {
    if !valid_model_id(&config.model) {
        return Err(AiError::ModelNotFound);
    }
    let base = resolve_base_url(config.kind, config.base_url.as_deref())?;
    let key = checked_key(config.kind, config.api_key.as_deref())?;
    match config.kind {
        ProviderKind::Anthropic => {
            let api_key = key.unwrap_or_default();
            let models = anthropic::list_models(&base, api_key)?;
            if !models.is_empty() && !models.iter().any(|model| model.id == config.model) {
                anthropic::check_model(&base, api_key, &config.model)?;
            }
            Ok(models)
        }
        ProviderKind::OpenAi => {
            let models = responses::list_models(&base, key.unwrap_or_default())?;
            Ok(models)
        }
        ProviderKind::OpenRouter => chat::list_models(&base, key, true),
        ProviderKind::Gemini => {
            let models = gemini::list_models(&base, key.unwrap_or_default())?;
            if !models.is_empty() && !models.iter().any(|model| model.id == config.model) {
                return Err(AiError::ModelNotFound);
            }
            Ok(models)
        }
        ProviderKind::Custom => chat::list_models(&base, key, false),
    }
}

pub fn stream(
    config: &ProviderConfig,
    request: &StreamRequest<'_>,
    cancel: &AtomicBool,
    on_event: &mut dyn FnMut(StreamEvent),
) -> Result<(), AiError> {
    if cancel.load(Ordering::Relaxed) {
        return Err(AiError::Cancelled);
    }
    let base = resolve_base_url(config.kind, config.base_url.as_deref())?;
    let key = checked_key(config.kind, config.api_key.as_deref())?;
    let effective = StreamRequest {
        system: request.system,
        user: request.user,
        web_search: request.web_search && config.kind.supports_web_search(),
        max_tokens: request.max_tokens,
    };
    match config.kind {
        ProviderKind::Anthropic => anthropic::stream(
            &base,
            key.unwrap_or_default(),
            &config.model,
            &effective,
            cancel,
            on_event,
        ),
        ProviderKind::OpenAi => responses::stream(
            &base,
            key.unwrap_or_default(),
            &config.model,
            &effective,
            cancel,
            on_event,
        ),
        ProviderKind::OpenRouter => chat::stream(
            &base,
            key,
            &config.model,
            true,
            &effective,
            cancel,
            on_event,
        ),
        ProviderKind::Gemini => gemini::stream(
            &base,
            key.unwrap_or_default(),
            &config.model,
            &effective,
            cancel,
            on_event,
        ),
        ProviderKind::Custom => chat::stream(
            &base,
            key,
            &config.model,
            false,
            &effective,
            cancel,
            on_event,
        ),
    }
}

fn checked_key(kind: ProviderKind, key: Option<&str>) -> Result<Option<&str>, AiError> {
    let trimmed = key.map(str::trim).filter(|value| !value.is_empty());
    if let Some(value) = trimmed {
        if !valid_key(value) {
            return Err(AiError::KeyRejected);
        }
        return Ok(Some(value));
    }
    if kind.requires_key() {
        Err(AiError::KeyRejected)
    } else {
        Ok(None)
    }
}

pub(crate) fn read_json_response(
    provider: &str,
    response: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
) -> Result<Vec<u8>, AiError> {
    let mut response = response.map_err(|error| {
        tracing::warn!(target: "ai", provider, "could not reach provider: {error}");
        AiError::Unavailable
    })?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        let body = read_error_text(response.body_mut());
        return Err(classify_http_error(provider, status, &body));
    }
    response
        .body_mut()
        .with_config()
        .limit(MAX_LIST_BYTES)
        .read_to_vec()
        .map_err(|_| AiError::Unavailable)
}

pub(crate) fn open_stream_response(
    provider: &str,
    response: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
) -> Result<BufReader<ureq::BodyReader<'static>>, AiError> {
    let mut response = response.map_err(|error| {
        tracing::warn!(target: "ai", provider, "could not open AI stream: {error}");
        AiError::Unavailable
    })?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        let body = read_error_text(response.body_mut());
        return Err(classify_http_error(provider, status, &body));
    }
    Ok(BufReader::new(response.into_body().into_reader()))
}

fn read_error_text(body: &mut ureq::Body) -> String {
    body.with_config()
        .limit(MAX_ERROR_BYTES)
        .read_to_vec()
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .unwrap_or_default()
}

pub(crate) fn classify_http_error(provider: &str, status: u16, body: &str) -> AiError {
    let lower = body.to_ascii_lowercase();
    tracing::warn!(target: "ai", provider, status, "provider refused request");
    if status == 400
        && (lower.contains("web_search") || lower.contains("tool") && lower.contains("not support"))
    {
        return AiError::WebSearchUnsupported;
    }
    if status == 404 || (status == 400 && lower.contains("model") && lower.contains("not found")) {
        return AiError::ModelNotFound;
    }
    match status {
        401 | 403 => AiError::KeyRejected,
        402 => AiError::NoCredit,
        429 | 529 => AiError::Busy,
        _ => AiError::Unavailable,
    }
}
