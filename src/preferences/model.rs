use serde::de::IntoDeserializer;
use serde::de::value::StrDeserializer;
use serde::{Deserialize, Deserializer, Serialize};

const DEFAULT_WEBUI_WINDOW_WIDTH: i32 = 1280;
const DEFAULT_WEBUI_WINDOW_HEIGHT: i32 = 800;
const MIN_WEBUI_WINDOW_WIDTH: i32 = 640;
const MIN_WEBUI_WINDOW_HEIGHT: i32 = 360;
const DEFAULT_LOG_LEVEL: &str = "debug";
pub const DEFAULT_MARK_WATCHED_NEXT: &str = "w";

fn from_serde_name<T: serde::de::DeserializeOwned>(value: &str) -> Option<T> {
    let name = value.trim().to_ascii_lowercase();
    let deserializer: StrDeserializer<'_, serde::de::value::Error> =
        name.as_str().into_deserializer();
    T::deserialize(deserializer).ok()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    #[serde(default)]
    pub comfort: super::PlayerComfort,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jellyfin_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mpv_path: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_player_backend"
    )]
    pub player_backend: Option<PlayerBackend>,
    #[serde(
        default = "default_log_level_string",
        skip_serializing_if = "is_default_log_level"
    )]
    pub log_level: String,
    #[serde(default, skip_serializing_if = "FullscreenBehavior::is_default")]
    pub default_fullscreen: FullscreenBehavior,
    #[serde(default, skip_serializing_if = "StreamingQuality::is_default")]
    pub streaming_quality: StreamingQuality,
    #[serde(default, skip_serializing_if = "CloseBehavior::is_default")]
    pub close_behavior: CloseBehavior,
    #[serde(default, skip_serializing_if = "is_false")]
    pub show_scrollbars: bool,
    #[serde(default, skip_serializing_if = "WebUiWindowSettings::is_default")]
    pub webui_window: WebUiWindowSettings,
    #[serde(default, skip_serializing_if = "SegmentSkipMode::is_default")]
    pub skip_intro: SegmentSkipMode,
    #[serde(default, skip_serializing_if = "SegmentSkipMode::is_default")]
    pub skip_credits: SegmentSkipMode,
    #[serde(default, skip_serializing_if = "SegmentSkipMode::is_default")]
    pub skip_recap: SegmentSkipMode,
    #[serde(default, skip_serializing_if = "SegmentSkipMode::is_default")]
    pub skip_commercial: SegmentSkipMode,
    #[serde(
        default = "default_mark_watched_next",
        serialize_with = "serialize_binding",
        deserialize_with = "deserialize_binding"
    )]
    pub mark_watched_next: Option<String>,
    #[serde(default, skip_serializing_if = "AppearanceSettings::is_default")]
    pub appearance: AppearanceSettings,
    #[serde(default, skip_serializing_if = "is_false")]
    pub audio_passthrough: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub whats_new_seen: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub whats_new_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppearanceSettings {
    #[serde(default, skip_serializing_if = "AppearanceAccent::is_default")]
    pub accent: AppearanceAccent,
    #[serde(default, skip_serializing_if = "AppearanceDensity::is_default")]
    pub density: AppearanceDensity,
    #[serde(
        default = "default_artwork_intensity",
        skip_serializing_if = "is_default_artwork_intensity"
    )]
    pub artwork_intensity: u8,
    #[serde(
        default = "default_backdrop_intensity",
        skip_serializing_if = "is_default_backdrop_intensity"
    )]
    pub backdrop_intensity: u8,
    #[serde(default, skip_serializing_if = "is_false")]
    pub reduced_motion: bool,
    #[serde(default = "default_card_previews", skip_serializing_if = "is_true")]
    pub card_previews: bool,
    #[serde(default = "default_show_media_info", skip_serializing_if = "is_true")]
    pub show_media_info: bool,
    #[serde(
        default = "default_show_series_status",
        skip_serializing_if = "is_true"
    )]
    pub show_series_status: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rating_sources: Vec<String>,
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            accent: AppearanceAccent::default(),
            density: AppearanceDensity::default(),
            artwork_intensity: default_artwork_intensity(),
            backdrop_intensity: default_backdrop_intensity(),
            reduced_motion: false,
            card_previews: default_card_previews(),
            show_media_info: default_show_media_info(),
            show_series_status: default_show_series_status(),
            rating_sources: Vec::new(),
        }
    }
}

impl AppearanceSettings {
    pub fn is_default(&self) -> bool {
        self == &Self::default()
    }

    pub fn sanitize(&mut self) {
        self.artwork_intensity = self.artwork_intensity.min(100);
        self.backdrop_intensity = self.backdrop_intensity.min(100);
        let mut seen = std::collections::HashSet::new();
        self.rating_sources = self
            .rating_sources
            .drain(..)
            .filter_map(|source| {
                let source = source.trim().to_ascii_lowercase();
                is_public_rating_source(&source)
                    .then_some(source)
                    .filter(|source| seen.insert(source.clone()))
            })
            .take(64)
            .collect();
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
pub enum AppearanceAccent {
    #[default]
    Signal,
    Cobalt,
    Amber,
    Violet,
}

impl AppearanceAccent {
    pub fn is_default(&self) -> bool {
        self == &Self::default()
    }
    pub fn from_id(value: &str) -> Option<Self> {
        from_serde_name(value)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
pub enum AppearanceDensity {
    Compact,
    #[default]
    Comfortable,
}

impl AppearanceDensity {
    pub fn is_default(&self) -> bool {
        self == &Self::default()
    }
    pub fn from_id(value: &str) -> Option<Self> {
        from_serde_name(value)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
pub enum StreamingQuality {
    #[default]
    #[serde(rename = "original")]
    Original,
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "120_mbps")]
    Mbps120,
    #[serde(rename = "80_mbps")]
    Mbps80,
    #[serde(rename = "60_mbps")]
    Mbps60,
    #[serde(rename = "40_mbps")]
    Mbps40,
    #[serde(rename = "20_mbps")]
    Mbps20,
    #[serde(rename = "10_mbps")]
    Mbps10,
    #[serde(rename = "5_mbps")]
    Mbps5,
    #[serde(rename = "3_mbps")]
    Mbps3,
    #[serde(rename = "1_5_mbps")]
    Mbps1_5,
}

impl StreamingQuality {
    pub fn is_default(&self) -> bool {
        self == &Self::default()
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Original => "original",
            Self::Auto => "auto",
            Self::Mbps120 => "120_mbps",
            Self::Mbps80 => "80_mbps",
            Self::Mbps60 => "60_mbps",
            Self::Mbps40 => "40_mbps",
            Self::Mbps20 => "20_mbps",
            Self::Mbps10 => "10_mbps",
            Self::Mbps5 => "5_mbps",
            Self::Mbps3 => "3_mbps",
            Self::Mbps1_5 => "1_5_mbps",
        }
    }

    pub fn from_id(value: &str) -> Option<Self> {
        from_serde_name(value)
    }

    pub fn allows_transcoding(self) -> bool {
        self != Self::Original
    }

    pub fn max_streaming_bitrate(self) -> Option<u64> {
        match self {
            Self::Original | Self::Auto => None,
            Self::Mbps120 => Some(120_000_000),
            Self::Mbps80 => Some(80_000_000),
            Self::Mbps60 => Some(60_000_000),
            Self::Mbps40 => Some(40_000_000),
            Self::Mbps20 => Some(20_000_000),
            Self::Mbps10 => Some(10_000_000),
            Self::Mbps5 => Some(5_000_000),
            Self::Mbps3 => Some(3_000_000),
            Self::Mbps1_5 => Some(1_500_000),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
pub enum SegmentSkipMode {
    Hidden,
    Disabled,
    #[default]
    Prompt,
    Always,
}

impl SegmentSkipMode {
    pub fn is_default(&self) -> bool {
        self == &Self::default()
    }

    pub fn from_id(value: &str) -> Option<Self> {
        from_serde_name(value)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlayerPreferences {
    pub segment_skip: SegmentSkipConfig,
    pub subtitles: SubtitleAppearance,
    pub mark_watched_next: Option<String>,
    pub audio_passthrough: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SubtitleAppearance {
    pub size: u16,
    pub outline: u8,
    pub background: u8,
    pub position: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SegmentSkipConfig {
    pub intro: SegmentSkipMode,
    pub credits: SegmentSkipMode,
    pub recap: SegmentSkipMode,
    pub commercial: SegmentSkipMode,
}

impl Default for SegmentSkipConfig {
    fn default() -> Self {
        Self {
            intro: SegmentSkipMode::Prompt,
            credits: SegmentSkipMode::Prompt,
            recap: SegmentSkipMode::Prompt,
            commercial: SegmentSkipMode::Prompt,
        }
    }
}

impl SegmentSkipConfig {
    pub fn all_hidden(self) -> bool {
        self.intro == SegmentSkipMode::Hidden
            && self.credits == SegmentSkipMode::Hidden
            && self.recap == SegmentSkipMode::Hidden
            && self.commercial == SegmentSkipMode::Hidden
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
pub enum PlayerBackend {
    #[default]
    Libmpv,
    Mpv,
}

impl PlayerBackend {
    pub fn platform_default() -> Self {
        if cfg!(any(target_os = "windows", target_os = "linux")) {
            Self::Libmpv
        } else {
            Self::Mpv
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Libmpv => "libmpv",
            Self::Mpv => "mpv",
        }
    }

    pub fn from_id(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "built_in" | "builtin" => Some(Self::Libmpv),
            name => from_serde_name(name),
        }
    }
}

fn deserialize_player_backend<'de, D>(deserializer: D) -> Result<Option<PlayerBackend>, D::Error>
where
    D: Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(rename_all = "snake_case")]
    enum SavedPlayerBackend {
        Libmpv,
        Mpv,
        Mpchc,
    }

    Ok(
        Option::<SavedPlayerBackend>::deserialize(deserializer)?.map(|saved| match saved {
            SavedPlayerBackend::Libmpv | SavedPlayerBackend::Mpchc => PlayerBackend::Libmpv,
            SavedPlayerBackend::Mpv => PlayerBackend::Mpv,
        }),
    )
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
pub enum FullscreenBehavior {
    #[default]
    Fullscreen,
    Windowed,
}

impl FullscreenBehavior {
    pub fn is_default(&self) -> bool {
        self == &Self::default()
    }

    pub fn fullscreen_arg(self) -> &'static str {
        match self {
            Self::Fullscreen => "yes",
            Self::Windowed => "no",
        }
    }

    pub fn from_id(value: &str) -> Option<Self> {
        from_serde_name(value)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
pub enum CloseBehavior {
    #[default]
    ExitApp,
    MinimizeWindow,
}

impl CloseBehavior {
    pub fn is_default(&self) -> bool {
        self == &Self::default()
    }

    pub fn from_id(value: &str) -> Option<Self> {
        from_serde_name(value)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebUiWindowPosition {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebUiWindowSettings {
    #[serde(default = "default_webui_window_width")]
    pub width: i32,
    #[serde(default = "default_webui_window_height")]
    pub height: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<WebUiWindowPosition>,
    #[serde(default)]
    pub maximized: bool,
}

impl Default for WebUiWindowSettings {
    fn default() -> Self {
        Self {
            width: DEFAULT_WEBUI_WINDOW_WIDTH,
            height: DEFAULT_WEBUI_WINDOW_HEIGHT,
            position: None,
            maximized: false,
        }
    }
}

impl WebUiWindowSettings {
    pub fn size(self) -> (i32, i32) {
        (self.width, self.height)
    }

    pub fn position(self) -> Option<(i32, i32)> {
        self.position.map(|position| (position.x, position.y))
    }

    pub fn record_bounds(&mut self, x: i32, y: i32, width: i32, height: i32, maximized: bool) {
        self.maximized = maximized;
        if !maximized {
            self.width = width;
            self.height = height;
            self.position = Some(WebUiWindowPosition { x, y });
            self.sanitize();
        }
    }

    fn sanitize(&mut self) {
        if self.width < MIN_WEBUI_WINDOW_WIDTH || self.height < MIN_WEBUI_WINDOW_HEIGHT {
            self.width = DEFAULT_WEBUI_WINDOW_WIDTH;
            self.height = DEFAULT_WEBUI_WINDOW_HEIGHT;
        }
    }

    fn is_default(&self) -> bool {
        self == &Self::default()
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            comfort: super::PlayerComfort::default(),
            jellyfin_url: None,
            mpv_path: None,
            player_backend: None,
            log_level: DEFAULT_LOG_LEVEL.to_string(),
            default_fullscreen: FullscreenBehavior::default(),
            streaming_quality: StreamingQuality::default(),
            close_behavior: CloseBehavior::default(),
            show_scrollbars: false,
            webui_window: WebUiWindowSettings::default(),
            skip_intro: SegmentSkipMode::default(),
            skip_credits: SegmentSkipMode::default(),
            skip_recap: SegmentSkipMode::default(),
            skip_commercial: SegmentSkipMode::default(),
            mark_watched_next: default_mark_watched_next(),
            appearance: AppearanceSettings::default(),
            audio_passthrough: false,
            whats_new_seen: false,
            language: None,
            whats_new_version: None,
        }
    }
}

impl AppSettings {
    pub fn fresh() -> Self {
        Self {
            whats_new_version: Some(env!("CARGO_PKG_VERSION").to_string()),
            ..Self::default()
        }
    }

    pub fn effective_backend(&self) -> PlayerBackend {
        self.player_backend.unwrap_or_else(|| {
            if self.mpv_path.is_some() {
                PlayerBackend::Mpv
            } else {
                PlayerBackend::platform_default()
            }
        })
    }

    pub fn player_path(&self) -> Option<&str> {
        let path = match self.effective_backend() {
            PlayerBackend::Libmpv => None,
            PlayerBackend::Mpv => self.mpv_path.as_deref(),
        };
        path.map(str::trim).filter(|value| !value.is_empty())
    }

    pub fn segment_skip_config(&self) -> SegmentSkipConfig {
        SegmentSkipConfig {
            intro: self.skip_intro,
            credits: self.skip_credits,
            recap: self.skip_recap,
            commercial: self.skip_commercial,
        }
    }

    pub fn player_preferences(&self) -> PlayerPreferences {
        PlayerPreferences {
            segment_skip: self.segment_skip_config(),
            subtitles: SubtitleAppearance {
                size: self.comfort.subtitle_size,
                outline: self.comfort.subtitle_outline,
                background: self.comfort.subtitle_background,
                position: self.comfort.subtitle_position,
            },
            mark_watched_next: self.mark_watched_next.clone(),
            audio_passthrough: self.audio_passthrough,
        }
    }

    pub fn sanitize(&mut self) {
        self.jellyfin_url = self.jellyfin_url.as_deref().and_then(normalize_server_url);
        self.mpv_path = self
            .mpv_path
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        self.log_level = self.log_level.trim().to_string();
        if self.log_level.is_empty() {
            self.log_level = DEFAULT_LOG_LEVEL.to_string();
        }
        if self.comfort.validate().is_err() {
            self.comfort = super::PlayerComfort::default();
        }
        self.mark_watched_next = clean_binding(self.mark_watched_next.as_deref());
        self.language = self.language.as_deref().and_then(normalize_language);
        self.webui_window.sanitize();
        self.appearance.sanitize();
    }
}

pub fn clean_binding(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn serialize_binding<S>(value: &Option<String>, serializer: S) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    serializer.serialize_str(value.as_deref().unwrap_or(""))
}

fn deserialize_binding<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    Ok(clean_binding(
        Option::<String>::deserialize(deserializer)?.as_deref(),
    ))
}

fn default_mark_watched_next() -> Option<String> {
    Some(DEFAULT_MARK_WATCHED_NEXT.to_string())
}

fn default_log_level_string() -> String {
    DEFAULT_LOG_LEVEL.to_string()
}

fn is_default_log_level(value: &str) -> bool {
    value == DEFAULT_LOG_LEVEL
}

fn is_false(value: &bool) -> bool {
    !*value
}

fn is_true(value: &bool) -> bool {
    *value
}

fn is_public_rating_source(value: &str) -> bool {
    matches!(
        value,
        "mdblist_score"
            | "mdblist_score_average"
            | "imdb"
            | "trakt"
            | "tmdb"
            | "letterboxd"
            | "tomatoes"
            | "popcorn"
            | "metacritic"
            | "metacriticuser"
            | "rogerebert"
            | "myanimelist"
    )
}

fn default_artwork_intensity() -> u8 {
    100
}

fn default_backdrop_intensity() -> u8 {
    100
}

fn default_show_media_info() -> bool {
    true
}

fn default_show_series_status() -> bool {
    true
}

fn default_card_previews() -> bool {
    true
}

fn is_default_artwork_intensity(value: &u8) -> bool {
    *value == default_artwork_intensity()
}

fn is_default_backdrop_intensity(value: &u8) -> bool {
    *value == default_backdrop_intensity()
}

fn default_webui_window_width() -> i32 {
    DEFAULT_WEBUI_WINDOW_WIDTH
}

fn default_webui_window_height() -> i32 {
    DEFAULT_WEBUI_WINDOW_HEIGHT
}

const SUPPORTED_LANGUAGES: &[&str] = &["en"];

pub fn normalize_language(value: &str) -> Option<String> {
    let trimmed = value.trim();
    SUPPORTED_LANGUAGES
        .iter()
        .find(|candidate| candidate.eq_ignore_ascii_case(trimmed))
        .map(|candidate| (*candidate).to_string())
}

pub fn normalize_server_url(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }

    (has_http_scheme(trimmed) || !has_explicit_scheme(trimmed)).then(|| trimmed.to_string())
}

pub fn default_to_https(server_url: &str) -> String {
    if has_http_scheme(server_url) {
        server_url.to_string()
    } else {
        format!("https://{server_url}")
    }
}

pub fn has_http_scheme(server_url: &str) -> bool {
    let lower = server_url.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

fn has_explicit_scheme(value: &str) -> bool {
    let Some((scheme, rest)) = value.split_once(':') else {
        return false;
    };
    let mut chars = scheme.chars();
    let valid_scheme = chars.next().is_some_and(|ch| ch.is_ascii_alphabetic())
        && chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '+' | '-' | '.'));
    if !valid_scheme {
        return false;
    }
    !rest.chars().next().is_some_and(|ch| ch.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::{
        AppSettings, AppearanceAccent, PlayerBackend, WebUiWindowPosition, WebUiWindowSettings,
        default_to_https, normalize_server_url,
    };

    #[test]
    fn the_watched_binding_is_stored_with_blank_meaning_disabled() {
        let disabled = AppSettings {
            mark_watched_next: None,
            ..AppSettings::default()
        };
        let stored = serde_json::to_value(&disabled).expect("serialize");
        assert_eq!(stored["mark_watched_next"], "");
        let restored: AppSettings = serde_json::from_value(stored).expect("deserialize");
        assert_eq!(restored.mark_watched_next, None);
        assert_eq!(
            AppSettings::default().mark_watched_next.as_deref(),
            Some("w")
        );
    }

    #[test]
    fn a_server_address_without_a_scheme_defaults_to_https() {
        for (typed, url) in [
            (" localhost:8096 ", "https://localhost:8096"),
            ("media.example.com", "https://media.example.com"),
            ("http://localhost:8096", "http://localhost:8096"),
            ("HTTPS://media.example.com", "HTTPS://media.example.com"),
        ] {
            let kept = normalize_server_url(typed).expect("usable address");
            assert_eq!(kept, typed.trim());
            assert_eq!(default_to_https(&kept), url);
        }
    }

    #[test]
    fn rejects_non_http_schemes() {
        assert_eq!(normalize_server_url("file:///etc/passwd"), None);
        assert_eq!(normalize_server_url("data:text/html,<h1>x</h1>"), None);
        assert_eq!(normalize_server_url("about:blank"), None);
        assert_eq!(normalize_server_url("javascript:alert(1)"), None);
    }

    #[cfg(any(target_os = "windows", target_os = "linux"))]
    #[test]
    fn pathless_settings_use_bundled_libmpv_by_default() {
        let settings: AppSettings = serde_json::from_str("{}").expect("fresh settings");

        assert_eq!(settings.player_backend, None);
        assert_eq!(settings.effective_backend(), PlayerBackend::Libmpv);
    }

    #[test]
    fn legacy_mpv_path_keeps_external_mpv_selected() {
        let settings: AppSettings =
            serde_json::from_str(r#"{"mpv_path":"C:/mpv/mpv.exe"}"#).expect("legacy settings");

        assert_eq!(settings.player_backend, None);
        assert_eq!(settings.effective_backend(), PlayerBackend::Mpv);
        assert_eq!(settings.player_path(), Some("C:/mpv/mpv.exe"));
    }

    #[test]
    fn settings_saved_before_the_series_status_option_show_it() {
        let settings: AppSettings =
            serde_json::from_str(r#"{"appearance":{"accent":"amber","card_previews":false}}"#)
                .expect("older settings.json");

        assert!(!settings.appearance.card_previews);
        assert!(settings.appearance.show_series_status);
    }

    #[test]
    fn a_saved_mpchc_backend_selects_the_built_in_player() {
        for document in [
            r#"{"player_backend":"mpchc"}"#,
            r#"{"mpv_path":"/usr/bin/mpv","player_backend":"mpchc","mpchc_path":"C:\\mpc-hc64.exe"}"#,
        ] {
            let backend = serde_json::from_str::<AppSettings>(document)
                .map(|settings| (settings.player_backend, settings.effective_backend()))
                .map_err(|error| error.to_string());
            assert_eq!(
                backend,
                Ok((Some(PlayerBackend::Libmpv), PlayerBackend::Libmpv)),
                "{document}"
            );
        }
    }

    #[test]
    fn an_unknown_saved_backend_is_still_rejected() {
        for value in ["vlc", "mpc-hc", "built_in", "", "MPCHC"] {
            let document = serde_json::json!({ "player_backend": value });
            assert!(
                serde_json::from_value::<AppSettings>(document).is_err(),
                "{value:?} must be rejected"
            );
        }
    }

    #[test]
    fn a_legacy_color_theme_is_ignored_on_load() {
        let settings: AppSettings = serde_json::from_value(serde_json::json!({
            "appearance": { "theme": "light", "accent": "violet" }
        }))
        .expect("legacy appearance settings");

        assert_eq!(settings.appearance.accent, AppearanceAccent::Violet);
    }

    #[test]
    fn recording_maximized_window_keeps_restored_size() {
        let mut window = WebUiWindowSettings {
            width: 1440,
            height: 900,
            position: Some(WebUiWindowPosition { x: 80, y: 120 }),
            maximized: false,
        };
        window.record_bounds(0, 0, 3840, 2160, true);
        assert_eq!(window.size(), (1440, 900));
        assert_eq!(window.position(), Some((80, 120)));
        assert!(window.maximized);
    }

    #[test]
    fn default_settings_omit_language_and_sanitize_normalizes_or_clears_it() {
        let serialized = serde_json::to_value(AppSettings::default()).expect("serialize");
        assert!(serialized.get("language").is_none());

        assert_eq!(super::normalize_language("en"), Some("en".to_string()));
        assert_eq!(super::normalize_language(" EN "), Some("en".to_string()));
        for invalid in ["", "   ", "fr", "xx", "../en", "zh-CN"] {
            assert_eq!(super::normalize_language(invalid), None, "{invalid:?}");
        }

        let mut valid = AppSettings {
            language: Some(" EN ".to_string()),
            ..AppSettings::default()
        };
        valid.sanitize();
        assert_eq!(valid.language.as_deref(), Some("en"));

        let mut unsupported = AppSettings {
            language: Some("fr".to_string()),
            ..AppSettings::default()
        };
        unsupported.sanitize();
        assert_eq!(unsupported.language, None);
    }
}
