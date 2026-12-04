use std::io;

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};

use crate::library::libraries::{LibraryId, LibraryKind, LibraryRegistry, MediaLibrary};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum NextEpisode {
    Off,
    Ask,
    #[default]
    Auto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum EpisodeOrder {
    Sequential,
    Unwatched,
}

const fn default_playback_episode_order() -> EpisodeOrder {
    EpisodeOrder::Sequential
}

const fn is_default_playback_episode_order(order: &EpisodeOrder) -> bool {
    matches!(order, EpisodeOrder::Sequential)
}

const fn default_series_next_up_order() -> EpisodeOrder {
    EpisodeOrder::Unwatched
}

const fn is_default_series_next_up_order(order: &EpisodeOrder) -> bool {
    matches!(order, EpisodeOrder::Unwatched)
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum SubtitleMode {
    #[default]
    Server,
    Off,
    Forced,
    Always,
    ForeignAudio,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StartupDestination {
    #[default]
    Home,
    #[serde(rename = "movies")]
    LegacyMovies,
    #[serde(rename = "series")]
    LegacySeries,
    Calendar,
    Last,
    Library(LibraryId),
}

impl StartupDestination {
    pub fn is_legacy(&self) -> bool {
        matches!(self, Self::LegacyMovies | Self::LegacySeries)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum StartupView {
    Home,
    Calendar,
    Last,
    Library(LibraryId),
}

pub fn startup_view(stored: &StartupDestination, registry: &LibraryRegistry) -> StartupView {
    let first_of = |libraries: &[MediaLibrary], kind| {
        libraries
            .iter()
            .find(|library| library.kind() == kind)
            .map_or(StartupView::Home, |library| {
                StartupView::Library(library.id.clone())
            })
    };
    match (stored, registry) {
        (StartupDestination::Home, _) => StartupView::Home,
        (StartupDestination::Calendar, _) => StartupView::Calendar,
        (StartupDestination::Last, _) => StartupView::Last,
        (
            StartupDestination::LegacyMovies | StartupDestination::LegacySeries,
            LibraryRegistry::Unknown,
        ) => StartupView::Home,
        (StartupDestination::LegacyMovies, LibraryRegistry::Known(libraries)) => {
            first_of(libraries, LibraryKind::Movies)
        }
        (StartupDestination::LegacySeries, LibraryRegistry::Known(libraries)) => {
            first_of(libraries, LibraryKind::Shows)
        }
        (StartupDestination::Library(id), LibraryRegistry::Known(libraries))
            if !libraries.iter().any(|library| library.id == *id) =>
        {
            StartupView::Home
        }
        (StartupDestination::Library(id), _) => StartupView::Library(id.clone()),
    }
}

pub struct ViewingWrite {
    settings: ViewingSettings,
    startup_destination: Option<StartupDestination>,
}

impl<'de> Deserialize<'de> for ViewingWrite {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let body = serde_json::Value::deserialize(deserializer)?;
        let startup_destination = body
            .get("startupDestination")
            .map(StartupDestination::deserialize)
            .transpose()
            .map_err(D::Error::custom)?;
        if startup_destination
            .as_ref()
            .is_some_and(StartupDestination::is_legacy)
        {
            return Err(D::Error::custom(
                "choose a library instead of Movies or Series as the startup destination",
            ));
        }
        let settings = ViewingSettings::deserialize(body).map_err(D::Error::custom)?;
        Ok(Self {
            settings,
            startup_destination,
        })
    }
}

impl ViewingWrite {
    pub fn apply(self, stored: StartupDestination) -> ViewingSettings {
        ViewingSettings {
            startup_destination: self.startup_destination.unwrap_or(stored),
            ..self.settings
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct ViewingSettings {
    pub spoiler_protection: bool,
    pub next_episode: NextEpisode,
    pub countdown_seconds: u8,
    pub episode_limit: u8,
    pub audio_languages: Vec<String>,
    pub subtitle_languages: Vec<String>,
    pub prefer_original_audio: bool,
    pub subtitle_mode: SubtitleMode,
    pub resume_rewind_seconds: u8,
    pub text_scale: u16,
    pub poster_size: u16,
    pub preview_delay_ms: u16,
    pub startup_destination: StartupDestination,
    pub remember_filters: bool,
    pub hide_watched: bool,
    #[serde(
        default = "default_playback_episode_order",
        skip_serializing_if = "is_default_playback_episode_order"
    )]
    pub playback_episode_order: EpisodeOrder,
    #[serde(
        default = "default_series_next_up_order",
        skip_serializing_if = "is_default_series_next_up_order"
    )]
    pub series_next_up_order: EpisodeOrder,
}

impl Default for ViewingSettings {
    fn default() -> Self {
        Self {
            spoiler_protection: false,
            next_episode: NextEpisode::Auto,
            countdown_seconds: 10,
            episode_limit: 0,
            audio_languages: Vec::new(),
            subtitle_languages: Vec::new(),
            prefer_original_audio: false,
            subtitle_mode: SubtitleMode::Server,
            resume_rewind_seconds: 0,
            text_scale: 100,
            poster_size: 168,
            preview_delay_ms: 550,
            startup_destination: StartupDestination::Home,
            remember_filters: true,
            hide_watched: false,
            playback_episode_order: default_playback_episode_order(),
            series_next_up_order: default_series_next_up_order(),
        }
    }
}

impl ViewingSettings {
    pub fn validate(&self) -> io::Result<()> {
        if self.subtitle_mode == SubtitleMode::ForeignAudio && self.audio_languages.is_empty() {
            return Err(io::Error::other(
                "choose a preferred audio language for conditional subtitles",
            ));
        }
        if !(3..=60).contains(&self.countdown_seconds)
            || self.episode_limit > 20
            || ![0, 5, 10, 30].contains(&self.resume_rewind_seconds)
            || !(80..=150).contains(&self.text_scale)
            || !(120..=240).contains(&self.poster_size)
            || !(200..=2000).contains(&self.preview_delay_ms)
        {
            return Err(io::Error::other(
                "viewing setting is outside its supported range",
            ));
        }
        for languages in [&self.audio_languages, &self.subtitle_languages] {
            if languages.len() > 8
                || languages.iter().any(|language| {
                    !(2..=12).contains(&language.len())
                        || !language
                            .bytes()
                            .all(|byte| byte.is_ascii_alphabetic() || byte == b'-')
                })
            {
                return Err(io::Error::other(
                    "use up to eight language codes, such as en, eng, or de",
                ));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct PlayerComfort {
    pub subtitle_size: u16,
    pub subtitle_outline: u8,
    pub subtitle_background: u8,
    pub subtitle_position: u8,
    pub seek_back_seconds: u8,
    pub seek_forward_seconds: u8,
    pub pause_key: String,
    pub mute_key: String,
    pub fullscreen_key: String,
    pub seek_back_key: String,
    pub seek_forward_key: String,
    pub stop_key: String,
    pub subtitles_key: String,
    pub seek_back_thirty_key: String,
    pub seek_forward_thirty_key: String,
}

impl Default for PlayerComfort {
    fn default() -> Self {
        Self {
            subtitle_size: 100,
            subtitle_outline: 3,
            subtitle_background: 0,
            subtitle_position: 100,
            seek_back_seconds: 10,
            seek_forward_seconds: 30,
            pause_key: "k".into(),
            mute_key: "m".into(),
            fullscreen_key: "f".into(),
            seek_back_key: "j".into(),
            seek_forward_key: "l".into(),
            stop_key: "q".into(),
            subtitles_key: "v".into(),
            seek_back_thirty_key: "DOWN".into(),
            seek_forward_thirty_key: "UP".into(),
        }
    }
}

impl PlayerComfort {
    fn shortcut_keys(&self) -> [&str; 9] {
        [
            &self.pause_key,
            &self.mute_key,
            &self.fullscreen_key,
            &self.seek_back_key,
            &self.seek_forward_key,
            &self.stop_key,
            &self.subtitles_key,
            &self.seek_back_thirty_key,
            &self.seek_forward_thirty_key,
        ]
    }

    pub fn validate_watched_next(&self, binding: Option<&str>) -> io::Result<()> {
        let Some(binding) = binding.filter(|binding| !binding.trim().is_empty()) else {
            return Ok(());
        };
        let normalized = super::shortcuts::normalize(binding)
            .ok_or_else(|| io::Error::other("unsupported built-in player shortcut"))?;
        if super::shortcuts::reserved(&normalized)
            || self
                .shortcut_keys()
                .iter()
                .any(|key| super::shortcuts::normalize(key).as_ref() == Some(&normalized))
        {
            return Err(io::Error::other(
                "player shortcut conflicts with the mark-watched-next key",
            ));
        }
        Ok(())
    }

    pub fn validate(&self) -> io::Result<()> {
        let keys = self.shortcut_keys().map(super::shortcuts::normalize);
        if !(50..=200).contains(&self.subtitle_size)
            || self.subtitle_outline > 8
            || self.subtitle_background > 100
            || self.subtitle_position > 100
            || !(1..=120).contains(&self.seek_back_seconds)
            || !(1..=120).contains(&self.seek_forward_seconds)
            || keys
                .iter()
                .any(|key| key.as_deref().is_none_or(super::shortcuts::reserved))
            || keys
                .iter()
                .enumerate()
                .any(|(index, key)| key.as_deref() != Some("") && keys[..index].contains(key))
        {
            return Err(io::Error::other(
                "invalid player comfort settings or conflicting shortcut keys",
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{
        EpisodeOrder, PlayerComfort, StartupDestination, StartupView, ViewingSettings,
        ViewingWrite, startup_view,
    };
    use crate::jellyfin::api::model::UserViewDto;
    use crate::library::libraries::{LibraryId, LibraryRegistry, MediaLibrary};

    const MOVIES_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const MOVIES_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const SHOWS: &str = "cccccccccccccccccccccccccccccccc";
    const MIXED: &str = "dddddddddddddddddddddddddddddddd";
    const GONE: &str = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

    fn known(views: &[(&str, Option<&str>)]) -> LibraryRegistry {
        LibraryRegistry::Known(
            views
                .iter()
                .filter_map(|(id, collection_type)| {
                    MediaLibrary::from_view(&UserViewDto {
                        id: (*id).into(),
                        collection_type: collection_type.map(str::to_string),
                        ..Default::default()
                    })
                })
                .collect(),
        )
    }

    fn library_id(id: &str) -> LibraryId {
        LibraryId::parse(id).expect("test id")
    }

    fn library(id: &str) -> StartupDestination {
        StartupDestination::Library(library_id(id))
    }

    fn library_view(id: &str) -> StartupView {
        StartupView::Library(library_id(id))
    }

    #[test]
    fn legacy_destinations_open_the_first_library_of_their_kind_in_server_order() {
        let registry = known(&[
            (MIXED, None),
            (SHOWS, Some("tvshows")),
            (MOVIES_A, Some("movies")),
            (MOVIES_B, Some("movies")),
        ]);
        assert_eq!(
            startup_view(&StartupDestination::LegacyMovies, &registry),
            library_view(MOVIES_A)
        );
        assert_eq!(
            startup_view(&StartupDestination::LegacySeries, &registry),
            library_view(SHOWS)
        );
    }

    #[test]
    fn legacy_destinations_open_home_without_a_library_of_their_kind_or_a_known_list() {
        let shows_only = known(&[(MIXED, None), (SHOWS, Some("tvshows"))]);
        assert_eq!(
            startup_view(&StartupDestination::LegacyMovies, &shows_only),
            StartupView::Home
        );
        assert_eq!(
            startup_view(&StartupDestination::LegacySeries, &known(&[])),
            StartupView::Home
        );
        for legacy in [
            StartupDestination::LegacyMovies,
            StartupDestination::LegacySeries,
        ] {
            assert_eq!(
                startup_view(&legacy, &LibraryRegistry::Unknown),
                StartupView::Home
            );
        }
    }

    #[test]
    fn a_library_destination_opens_home_only_when_a_known_list_lacks_it() {
        let registry = known(&[(SHOWS, Some("tvshows"))]);
        assert_eq!(
            startup_view(&library(SHOWS), &registry),
            library_view(SHOWS)
        );
        assert_eq!(startup_view(&library(GONE), &registry), StartupView::Home);
        assert_eq!(
            startup_view(&library(GONE), &LibraryRegistry::Unknown),
            library_view(GONE)
        );
    }

    #[test]
    fn other_destinations_pass_through() {
        for registry in [LibraryRegistry::Unknown, known(&[(SHOWS, Some("tvshows"))])] {
            for (destination, view) in [
                (StartupDestination::Home, StartupView::Home),
                (StartupDestination::Calendar, StartupView::Calendar),
                (StartupDestination::Last, StartupView::Last),
            ] {
                assert_eq!(startup_view(&destination, &registry), view);
            }
        }
    }

    fn write(body: &str) -> Result<ViewingWrite, serde_json::Error> {
        serde_json::from_str(body)
    }

    #[test]
    fn a_write_without_a_startup_destination_keeps_the_stored_one() -> Result<(), serde_json::Error>
    {
        for stored in [
            StartupDestination::Home,
            StartupDestination::LegacyMovies,
            StartupDestination::LegacySeries,
            StartupDestination::Calendar,
            StartupDestination::Last,
            library(GONE),
        ] {
            let saved = write(r#"{"previewDelayMs":900}"#)?.apply(stored.clone());
            assert_eq!(saved.startup_destination, stored);
            assert_eq!(saved.preview_delay_ms, 900);
        }
        Ok(())
    }

    #[test]
    fn a_write_stores_the_startup_destination_it_names() -> Result<(), serde_json::Error> {
        let cases = [
            (r#""home""#.to_string(), StartupDestination::Home),
            (r#""calendar""#.to_string(), StartupDestination::Calendar),
            (r#""last""#.to_string(), StartupDestination::Last),
            (format!(r#"{{"library":"{GONE}"}}"#), library(GONE)),
        ];
        for (destination, expected) in cases {
            for stored in [StartupDestination::LegacyMovies, library(SHOWS)] {
                let saved = write(&format!(
                    r#"{{"startupDestination":{destination},"textScale":120}}"#
                ))?
                .apply(stored);
                assert_eq!(saved.startup_destination, expected);
                assert_eq!(saved.text_scale, 120);
            }
        }
        Ok(())
    }

    #[test]
    fn a_write_rejects_a_legacy_null_or_malformed_startup_destination() {
        for destination in [
            r#""movies""#.to_string(),
            r#""series""#.to_string(),
            "null".to_string(),
            format!(r#"{{"library":"{}"}}"#, SHOWS.to_uppercase()),
            r#"{"library":"../etc"}"#.to_string(),
        ] {
            assert!(write(&format!(r#"{{"startupDestination":{destination}}}"#)).is_err());
        }
        assert!(write(r#"{"previewDelay":900}"#).is_err());
    }

    #[test]
    fn startup_destination_wire_forms() -> Result<(), serde_json::Error> {
        let parse = |destination: &str| {
            serde_json::from_str::<ViewingSettings>(&format!(
                r#"{{"startupDestination":{destination}}}"#
            ))
            .map(|settings| settings.startup_destination)
        };
        assert_eq!(parse(r#""movies""#)?, StartupDestination::LegacyMovies);
        assert_eq!(parse(r#""series""#)?, StartupDestination::LegacySeries);
        assert_eq!(
            parse(&format!(r#"{{"library":"{SHOWS}"}}"#))?,
            library(SHOWS)
        );
        assert!(parse(&format!(r#"{{"library":"{}"}}"#, SHOWS.to_uppercase())).is_err());
        assert!(parse(&format!(r#"{{"library":" {SHOWS}"}}"#)).is_err());
        assert!(parse(r#"{"library":"../etc"}"#).is_err());
        assert!(parse(r#"{"library":""}"#).is_err());
        assert_eq!(
            serde_json::to_value(library(SHOWS))?,
            serde_json::json!({ "library": SHOWS })
        );
        Ok(())
    }

    #[test]
    fn combinations_allow_disabling_and_reject_equivalent_conflicts() {
        let mut comfort = PlayerComfort {
            pause_key: "Ctrl+Shift+p".into(),
            mute_key: String::new(),
            stop_key: String::new(),
            ..Default::default()
        };
        assert!(comfort.validate().is_ok());
        assert!(
            comfort
                .validate_watched_next(Some("shift+control+p"))
                .is_err()
        );
        assert!(comfort.validate_watched_next(Some("Meta+p")).is_ok());
        comfort.stop_key = "Ctrl+P".into();
        assert!(comfort.validate().is_err());
        comfort.stop_key = "SPACE".into();
        assert!(comfort.validate().is_err());
    }

    #[test]
    fn remember_filters_defaults_to_true_while_explicit_false_is_preserved()
    -> Result<(), serde_json::Error> {
        assert!(ViewingSettings::default().remember_filters);
        assert!(serde_json::from_str::<ViewingSettings>("{}")?.remember_filters);
        assert!(
            !serde_json::from_str::<ViewingSettings>(r#"{"rememberFilters":false}"#)?
                .remember_filters
        );
        Ok(())
    }

    #[test]
    fn episode_order_defaults_are_omitted_and_non_defaults_round_trip()
    -> Result<(), serde_json::Error> {
        let defaults = ViewingSettings::default();
        assert_eq!(defaults.playback_episode_order, EpisodeOrder::Sequential);
        assert_eq!(defaults.series_next_up_order, EpisodeOrder::Unwatched);
        let serialized_defaults = serde_json::to_value(&defaults)?;
        assert!(serialized_defaults.get("playbackEpisodeOrder").is_none());
        assert!(serialized_defaults.get("seriesNextUpOrder").is_none());

        let parsed_empty = serde_json::from_str::<ViewingSettings>("{}")?;
        assert_eq!(
            parsed_empty.playback_episode_order,
            EpisodeOrder::Sequential
        );
        assert_eq!(parsed_empty.series_next_up_order, EpisodeOrder::Unwatched);

        let custom = ViewingSettings {
            playback_episode_order: EpisodeOrder::Unwatched,
            series_next_up_order: EpisodeOrder::Sequential,
            ..ViewingSettings::default()
        };
        let serialized_custom = serde_json::to_value(&custom)?;
        assert_eq!(serialized_custom["playbackEpisodeOrder"], "unwatched");
        assert_eq!(serialized_custom["seriesNextUpOrder"], "sequential");
        let reparsed: ViewingSettings = serde_json::from_value(serialized_custom)?;
        assert_eq!(reparsed, custom);

        assert!(
            serde_json::from_str::<ViewingSettings>(r#"{"playbackEpisodeOrder":"random"}"#)
                .is_err()
        );
        assert!(
            serde_json::from_str::<ViewingSettings>(r#"{"seriesNextUpOrder":"newest"}"#).is_err()
        );
        Ok(())
    }
}
