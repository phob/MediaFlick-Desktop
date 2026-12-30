use std::collections::BTreeMap;

use crate::library::libraries::LibraryRegistry;
use crate::maintenance::highlights::ReleaseHighlights;
use crate::maintenance::updates;
use crate::preferences::{
    EpisodeOrder, NextEpisode, StartupView, SubtitleMode, ViewingSettings, ViewingWrite,
    startup_view,
};

use super::catalog::still_signed_in;

use super::*;

routes! {
    |services, request|
    GET ["settings"] -> SettingsView = Ok(settings_snapshot(services)),
    GET ["settings", "viewing"] -> ViewingView = viewing(services),
    PATCH ["settings", "viewing"] (body: ViewingSettingsWrite) -> ViewingView =
        save_viewing(services, body),
    GET ["settings", "browsing"] -> BrowsingRoutes = browsing(services),
    PATCH ["settings", "browsing"] (body: BrowsingBody) -> BrowsingSaved =
        save_browsing(services, request, body),
    PATCH ["settings", "client", "player"] (body: PlayerSettingsPatch) -> SettingsView =
        patch_player_settings(services, body),
    PATCH ["settings", "client", "playback"] (body: PlaybackSettingsPatch) -> SettingsView =
        patch_playback_settings(services, body),
    PATCH ["settings", "client", "application"] (body: ApplicationSettingsPatch) -> SettingsView =
        patch_application_settings(services, body),
    PATCH ["settings", "appearance"] (body: AppearanceSettingsPatch) -> SettingsView =
        patch_appearance_settings(services, body),
    GET ["settings", "whats-new"] -> WhatsNew = Ok(whats_new(services)),
    POST ["settings", "whats-new", "seen"] (body: WhatsNewSeenBody) -> WhatsNew =
        mark_whats_new_seen(services, body),
}

#[derive(Serialize, ts_rs::TS)]
pub(super) struct WhatsNew {
    version: &'static str,
    releases: Vec<ReleaseHighlights>,
}

#[derive(Deserialize, ts_rs::TS)]
pub(super) struct WhatsNewSeenBody {
    version: String,
}

fn whats_new(services: &Services) -> WhatsNew {
    WhatsNew {
        version: env!("CARGO_PKG_VERSION"),
        releases: services.preferences.whats_new(),
    }
}

fn mark_whats_new_seen(
    services: &Services,
    body: Body<'_, WhatsNewSeenBody>,
) -> Result<WhatsNew, ApiResponse> {
    let WhatsNewSeenBody { version } = body.decode()?;
    if version != env!("CARGO_PKG_VERSION") && !updates::status().offers(&version) {
        return Err(ApiResponse::error(400, "no such release was shown"));
    }
    services
        .preferences
        .mark_whats_new_seen(version)
        .map_err(|error| ApiResponse::error(500, error.to_string()))?;
    Ok(whats_new(services))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum VersionProbe {
    Full,
    CachedOnly,
}

pub(super) fn settings_snapshot(services: &Services) -> SettingsView {
    settings_view_for(
        services,
        &services.preferences.snapshot(),
        VersionProbe::Full,
    )
}

pub(super) fn startup_settings_snapshot(services: &Services) -> SettingsView {
    settings_view_for(
        services,
        &services.preferences.snapshot(),
        VersionProbe::CachedOnly,
    )
}

fn active_recoveries(services: &Services) -> Vec<Recovery> {
    let mut recoveries = Vec::new();
    push_recovery(
        &mut recoveries,
        "Application settings",
        crate::preferences::store::device_recovery_notice(),
    );
    push_recovery(
        &mut recoveries,
        "Account settings",
        services.accounts.recovery_notice(),
    );
    push_recovery(
        &mut recoveries,
        "Playback preferences",
        services.playback_preferences.recovery_notice(),
    );
    push_recovery(
        &mut recoveries,
        "Reading places and reader appearance",
        services.reader.recovery_notice(),
    );
    push_recovery(
        &mut recoveries,
        "Discovery settings",
        services.discovery.recovery_notice(),
    );
    push_recovery(
        &mut recoveries,
        "Saved discoveries",
        services.discoveries.recovery_notice(),
    );
    push_recovery(
        &mut recoveries,
        "Deletion journal",
        services.pending_deletions.recovery_notice(),
    );
    recoveries
}

fn settings_view_for(
    services: &Services,
    settings: &AppSettings,
    probe: VersionProbe,
) -> SettingsView {
    settings_view(
        settings,
        active_recoveries(services),
        services.preferences.restart_required(settings),
        probe,
    )
}

fn push_recovery(
    recoveries: &mut Vec<Recovery>,
    area: &'static str,
    notice: Option<crate::preferences::RecoveryNotice>,
) {
    if let Some(notice) = notice {
        recoveries.push(Recovery {
            area,
            restored_backup: notice.restored_backup,
        });
    }
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct SettingsView {
    client: ClientView,
    appearance: AppearanceView,
    defaults: SettingsDefaults,
    capabilities: Capabilities,
    recoveries: Vec<Recovery>,
    restart_required: crate::preferences::RestartRequired,
    server_url: Option<String>,
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
struct SettingsDefaults {
    client: ClientDefaults,
    appearance: AppearanceView,
}

#[derive(Serialize, ts_rs::TS)]
struct ClientDefaults {
    player: PlayerDefaults,
    playback: PlaybackView,
    application: ApplicationView,
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
struct PlayerDefaults {
    player_backend: crate::preferences::PlayerBackend,
    mpv_path: Option<String>,
    default_fullscreen: crate::preferences::FullscreenBehavior,
    mark_watched_next: Option<String>,
    comfort: crate::preferences::PlayerComfort,
    audio_passthrough: bool,
    sdr_to_hdr: bool,
}

#[derive(Serialize, ts_rs::TS)]
struct ClientView {
    player: PlayerView,
    playback: PlaybackView,
    application: ApplicationView,
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
struct PlayerView {
    player_backend: crate::preferences::PlayerBackend,
    mpv_path: Option<String>,
    default_fullscreen: crate::preferences::FullscreenBehavior,
    mark_watched_next: Option<String>,
    comfort: crate::preferences::PlayerComfort,
    audio_passthrough: bool,
    sdr_to_hdr: bool,
    player_configured: bool,
    mpv_version: Option<String>,
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
struct PlaybackView {
    streaming_quality: StreamingQuality,
    skip_intro: crate::preferences::SegmentSkipMode,
    skip_credits: crate::preferences::SegmentSkipMode,
    skip_recap: crate::preferences::SegmentSkipMode,
    skip_commercial: crate::preferences::SegmentSkipMode,
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
struct ApplicationView {
    close_behavior: crate::preferences::CloseBehavior,
    show_scrollbars: bool,
    log_level: String,
    language: Option<String>,
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
struct AppearanceView {
    accent: crate::preferences::AppearanceAccent,
    density: crate::preferences::AppearanceDensity,
    artwork_intensity: u8,
    backdrop_intensity: u8,
    reduced_motion: bool,
    card_previews: bool,
    show_media_info: bool,
    show_series_status: bool,
    rating_sources: Vec<String>,
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
struct Capabilities {
    platform: player_setup::Platform,
    libmpv: bool,
    libmpv_version: Option<String>,
    libmpv_build_flags: Option<String>,
    integrated_libmpv_overlay: bool,
    mpv_installer: bool,
    sdr_to_hdr: bool,
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
struct Recovery {
    area: &'static str,
    restored_backup: bool,
}

fn playback_view(settings: &AppSettings) -> PlaybackView {
    PlaybackView {
        streaming_quality: settings.streaming_quality,
        skip_intro: settings.skip_intro,
        skip_credits: settings.skip_credits,
        skip_recap: settings.skip_recap,
        skip_commercial: settings.skip_commercial,
    }
}

fn application_view(settings: &AppSettings) -> ApplicationView {
    ApplicationView {
        close_behavior: settings.close_behavior,
        show_scrollbars: settings.show_scrollbars,
        log_level: settings.log_level.clone(),
        language: settings.language.clone(),
    }
}

fn appearance_view(appearance: &crate::preferences::AppearanceSettings) -> AppearanceView {
    AppearanceView {
        accent: appearance.accent,
        density: appearance.density,
        artwork_intensity: appearance.artwork_intensity,
        backdrop_intensity: appearance.backdrop_intensity,
        reduced_motion: appearance.reduced_motion,
        card_previews: appearance.card_previews,
        show_media_info: appearance.show_media_info,
        show_series_status: appearance.show_series_status,
        rating_sources: appearance.rating_sources.clone(),
    }
}

fn settings_defaults(libmpv: bool) -> SettingsDefaults {
    let defaults = AppSettings::default();
    SettingsDefaults {
        client: ClientDefaults {
            player: PlayerDefaults {
                player_backend: if libmpv {
                    crate::preferences::PlayerBackend::Libmpv
                } else {
                    crate::preferences::PlayerBackend::Mpv
                },
                mpv_path: defaults.mpv_path.clone(),
                default_fullscreen: defaults.default_fullscreen,
                mark_watched_next: defaults.mark_watched_next.clone(),
                comfort: defaults.comfort.clone(),
                audio_passthrough: defaults.audio_passthrough,
                sdr_to_hdr: defaults.sdr_to_hdr,
            },
            playback: playback_view(&defaults),
            application: application_view(&defaults),
        },
        appearance: appearance_view(&defaults.appearance),
    }
}

fn settings_view(
    settings: &AppSettings,
    recoveries: Vec<Recovery>,
    restart_required: crate::preferences::RestartRequired,
    probe: VersionProbe,
) -> SettingsView {
    let libmpv_path = crate::players::bundled_libmpv_path();
    let libmpv = libmpv_path.is_some();
    let libmpv_info = libmpv_path
        .as_deref()
        .and_then(|path| match probe {
            VersionProbe::Full => Some(crate::players::version::libmpv_info(path)),
            VersionProbe::CachedOnly => crate::players::version::cached_libmpv_info(path),
        })
        .unwrap_or_default();
    let mpv_version = match probe {
        VersionProbe::Full => {
            crate::players::version::external_mpv_version(settings.mpv_path.as_deref())
        }
        VersionProbe::CachedOnly => {
            crate::players::version::cached_external_mpv_version(settings.mpv_path.as_deref())
        }
    };
    SettingsView {
        client: ClientView {
            player: PlayerView {
                player_backend: settings.effective_backend(),
                mpv_path: settings.mpv_path.clone(),
                default_fullscreen: settings.default_fullscreen,
                mark_watched_next: settings.mark_watched_next.clone(),
                comfort: settings.comfort.clone(),
                audio_passthrough: settings.audio_passthrough,
                sdr_to_hdr: settings.sdr_to_hdr,
                player_configured: crate::players::configured_player_path(settings).is_some(),
                mpv_version,
            },
            playback: playback_view(settings),
            application: application_view(settings),
        },
        appearance: appearance_view(&settings.appearance),
        defaults: settings_defaults(libmpv),
        capabilities: Capabilities {
            platform: player_setup::platform(),
            libmpv,
            libmpv_version: libmpv_info.version,
            libmpv_build_flags: libmpv_info.build_flags,
            integrated_libmpv_overlay: crate::shell::cef::libmpv_overlay::is_active(),
            mpv_installer: player_setup::supported(),
            sdr_to_hdr: match probe {
                VersionProbe::Full => crate::players::rtx_hdr::supported(),
                VersionProbe::CachedOnly => crate::players::rtx_hdr::cached_support(),
            },
        },
        recoveries,
        restart_required,
        server_url: settings.jellyfin_url.clone(),
    }
}

fn patch_player_settings(
    services: &Arc<Services>,
    body: Body<'_, PlayerSettingsPatch>,
) -> Result<SettingsView, ApiResponse> {
    let patch = body.decode()?;
    match services.preferences.patch_player(patch) {
        Ok(change) => Ok(settings_view_for(
            services,
            &change.settings,
            VersionProbe::Full,
        )),
        Err(error) => Err(ApiResponse::error(400, error.to_string())),
    }
}

fn patch_playback_settings(
    services: &Arc<Services>,
    body: Body<'_, PlaybackSettingsPatch>,
) -> Result<SettingsView, ApiResponse> {
    let patch = body.decode()?;
    match services.preferences.patch_playback(patch) {
        Ok(change) => Ok(settings_view_for(
            services,
            &change.settings,
            VersionProbe::Full,
        )),
        Err(error) => Err(ApiResponse::error(400, error.to_string())),
    }
}

fn patch_application_settings(
    services: &Arc<Services>,
    body: Body<'_, ApplicationSettingsPatch>,
) -> Result<SettingsView, ApiResponse> {
    let patch = body.decode()?;
    match services.preferences.patch_application(patch) {
        Ok(change) => Ok(settings_view_for(
            services,
            &change.settings,
            VersionProbe::Full,
        )),
        Err(error) => Err(ApiResponse::error(400, error.to_string())),
    }
}

fn patch_appearance_settings(
    services: &Arc<Services>,
    body: Body<'_, AppearanceSettingsPatch>,
) -> Result<SettingsView, ApiResponse> {
    let patch = body.decode()?;
    let scope = session_scope(services)?;
    services
        .session
        .commit_if_current(&scope, stale_account_response, |live| {
            match services.preferences.patch_appearance(live.account(), patch) {
                Ok(change) => Ok(settings_view_for(
                    services,
                    &change.settings,
                    VersionProbe::Full,
                )),
                Err(error) => Err(ApiResponse::error(400, error.to_string())),
            }
        })
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct ViewingView {
    spoiler_protection: bool,
    next_episode: NextEpisode,
    countdown_seconds: u8,
    episode_limit: u8,
    audio_languages: Vec<String>,
    subtitle_languages: Vec<String>,
    prefer_original_audio: bool,
    subtitle_mode: SubtitleMode,
    resume_rewind_seconds: u8,
    text_scale: u16,
    poster_size: u16,
    preview_delay_ms: u16,
    startup_destination: StartupView,
    remember_filters: bool,
    hide_watched: bool,
    playback_episode_order: EpisodeOrder,
    series_next_up_order: EpisodeOrder,
}

fn viewing_view(settings: ViewingSettings, registry: &LibraryRegistry) -> ViewingView {
    let ViewingSettings {
        spoiler_protection,
        next_episode,
        countdown_seconds,
        episode_limit,
        audio_languages,
        subtitle_languages,
        prefer_original_audio,
        subtitle_mode,
        resume_rewind_seconds,
        text_scale,
        poster_size,
        preview_delay_ms,
        startup_destination,
        remember_filters,
        hide_watched,
        playback_episode_order,
        series_next_up_order,
    } = settings;
    ViewingView {
        spoiler_protection,
        next_episode,
        countdown_seconds,
        episode_limit,
        audio_languages,
        subtitle_languages,
        prefer_original_audio,
        subtitle_mode,
        resume_rewind_seconds,
        text_scale,
        poster_size,
        preview_delay_ms,
        startup_destination: startup_view(&startup_destination, registry),
        remember_filters,
        hide_watched,
        playback_episode_order,
        series_next_up_order,
    }
}

fn library_registry(services: &Services) -> LibraryRegistry {
    services.library.libraries().unwrap_or_else(|error| {
        tracing::warn!(target: "config", "could not read the library list: {error}");
        LibraryRegistry::Unknown
    })
}

pub(super) fn viewing(services: &Services) -> Result<ViewingView, ApiResponse> {
    let scope = session_scope(services)?;
    let registry = library_registry(services);
    let viewing = viewing_view(services.accounts.viewing(scope.account()), &registry);
    still_signed_in(services, &scope)?;
    Ok(viewing)
}

#[derive(Deserialize, ts_rs::TS)]
#[serde(transparent)]
#[ts(type = "Omit<ViewingView, \"startupDestination\"> & { startupDestination?: StartupView }")]
pub(super) struct ViewingSettingsWrite(ViewingWrite);

fn save_viewing(
    services: &Arc<Services>,
    body: Body<'_, ViewingSettingsWrite>,
) -> Result<ViewingView, ApiResponse> {
    let scope = session_scope(services)?;
    let key = scope.account();
    let registry = library_registry(services);
    let ViewingSettingsWrite(write) = body.decode()?;
    services
        .session
        .commit_if_current(&scope, stale_account_response, |_live| {
            match services.accounts.save_viewing_with(key, |stored| {
                write.apply(stored.startup_destination.clone())
            }) {
                Ok(saved) => Ok(viewing_view(saved, &registry)),
                Err(error) => Err(ApiResponse::error(400, error.to_string())),
            }
        })
}

#[derive(Serialize, ts_rs::TS)]
pub(super) struct BrowsingRoutes(BTreeMap<String, String>);

#[derive(Serialize, ts_rs::TS)]
pub(super) struct BrowsingSaved {
    saved: bool,
}

#[derive(Deserialize, ts_rs::TS)]
pub(super) struct BrowsingBody {
    page: String,
    route: String,
}

pub(super) fn browsing(services: &Services) -> Result<BrowsingRoutes, ApiResponse> {
    let scope = session_scope(services)?;
    Ok(BrowsingRoutes(services.accounts.browsing(scope.account())))
}

fn save_browsing(
    services: &Arc<Services>,
    request: &ApiRequest,
    body: Body<'_, BrowsingBody>,
) -> Result<BrowsingSaved, ApiResponse> {
    let scope = expected_scope(services, request, || {
        ApiResponse::from_api_error(&ApiError::NotConfigured)
    })?;
    let key = scope.account();
    let body = body.decode()?;
    let (page, route) = (body.page.as_str(), body.route.as_str());
    services
        .session
        .commit_if_current(&scope, stale_account_response, |_live| {
            match services.accounts.save_browsing(key, page, route) {
                Ok(()) => Ok(BrowsingSaved { saved: true }),
                Err(error) => Err(ApiResponse::error(400, error.to_string())),
            }
        })
}

#[cfg(test)]
mod tests {
    fn assert_has_keys(value: &serde_json::Value, keys: &[&str]) {
        for key in keys {
            assert!(value.get(*key).is_some(), "{key}");
        }
    }

    #[test]
    fn settings_send_every_field_the_ui_type_declares() -> Result<(), serde_json::Error> {
        let settings = crate::preferences::AppSettings::default();
        let recoveries = vec![super::Recovery {
            area: "Account settings",
            restored_backup: true,
        }];
        let body = serde_json::to_value(super::settings_view(
            &settings,
            recoveries,
            crate::preferences::RestartRequired::default(),
            super::VersionProbe::Full,
        ))?;
        assert_has_keys(
            &body,
            &[
                "appearance",
                "capabilities",
                "client",
                "defaults",
                "recoveries",
                "restartRequired",
                "serverUrl",
            ],
        );
        assert_has_keys(&body["client"], &["application", "playback", "player"]);
        assert_has_keys(
            &body["client"]["player"],
            &[
                "comfort",
                "defaultFullscreen",
                "markWatchedNext",
                "mpvPath",
                "mpvVersion",
                "playerBackend",
                "playerConfigured",
            ],
        );
        assert_has_keys(
            &body["capabilities"],
            &[
                "integratedLibmpvOverlay",
                "libmpv",
                "libmpvBuildFlags",
                "libmpvVersion",
                "mpvInstaller",
                "platform",
            ],
        );
        assert_eq!(
            body["recoveries"],
            serde_json::json!([{ "area": "Account settings", "restoredBackup": true }])
        );
        Ok(())
    }

    #[test]
    fn settings_expose_canonical_app_settings_defaults_regardless_of_saved_overrides()
    -> Result<(), serde_json::Error> {
        let customized = crate::preferences::AppSettings {
            streaming_quality: crate::preferences::StreamingQuality::Mbps20,
            skip_intro: crate::preferences::SegmentSkipMode::Always,
            close_behavior: crate::preferences::CloseBehavior::MinimizeWindow,
            show_scrollbars: true,
            log_level: "warn".to_string(),
            default_fullscreen: crate::preferences::FullscreenBehavior::Windowed,
            mpv_path: Some("/usr/bin/mpv".to_string()),
            mark_watched_next: None,
            appearance: crate::preferences::AppearanceSettings {
                accent: crate::preferences::AppearanceAccent::Violet,
                density: crate::preferences::AppearanceDensity::Compact,
                artwork_intensity: 40,
                ..crate::preferences::AppearanceSettings::default()
            },
            comfort: crate::preferences::PlayerComfort {
                stop_key: "x".to_string(),
                ..crate::preferences::PlayerComfort::default()
            },
            ..crate::preferences::AppSettings::default()
        };

        let body = serde_json::to_value(super::settings_view(
            &customized,
            Vec::new(),
            crate::preferences::RestartRequired::default(),
            super::VersionProbe::Full,
        ))?;
        let canonical = crate::preferences::AppSettings::default();
        assert_eq!(
            body["defaults"]["client"]["playback"],
            serde_json::json!({
                "streamingQuality": canonical.streaming_quality,
                "skipIntro": canonical.skip_intro,
                "skipCredits": canonical.skip_credits,
                "skipRecap": canonical.skip_recap,
                "skipCommercial": canonical.skip_commercial,
            })
        );
        assert_eq!(
            body["defaults"]["client"]["application"],
            serde_json::json!({
                "closeBehavior": canonical.close_behavior,
                "showScrollbars": canonical.show_scrollbars,
                "logLevel": canonical.log_level,
                "language": canonical.language,
            })
        );
        assert_eq!(
            body["defaults"]["appearance"],
            serde_json::json!({
                "accent": canonical.appearance.accent,
                "density": canonical.appearance.density,
                "artworkIntensity": canonical.appearance.artwork_intensity,
                "backdropIntensity": canonical.appearance.backdrop_intensity,
                "reducedMotion": canonical.appearance.reduced_motion,
                "cardPreviews": canonical.appearance.card_previews,
                "showMediaInfo": canonical.appearance.show_media_info,
                "showSeriesStatus": canonical.appearance.show_series_status,
                "ratingSources": canonical.appearance.rating_sources,
            })
        );
        let expected_backend = if body["capabilities"]["libmpv"] == serde_json::json!(true) {
            "libmpv"
        } else {
            "mpv"
        };
        assert_eq!(
            body["defaults"]["client"]["player"],
            serde_json::json!({
                "playerBackend": expected_backend,
                "mpvPath": canonical.mpv_path,
                "defaultFullscreen": canonical.default_fullscreen,
                "markWatchedNext": canonical.mark_watched_next,
                "comfort": canonical.comfort,
                "audioPassthrough": canonical.audio_passthrough,
                "sdrToHdr": canonical.sdr_to_hdr,
            })
        );
        assert_eq!(
            super::settings_defaults(true).client.player.player_backend,
            crate::preferences::PlayerBackend::Libmpv
        );
        assert_eq!(
            super::settings_defaults(false).client.player.player_backend,
            crate::preferences::PlayerBackend::Mpv
        );
        Ok(())
    }

    #[test]
    fn patch_appearance_writes_to_scoped_account_even_if_preferences_active_account_lags() {
        use crate::app::services::test_support::TestServices;
        use crate::preferences::{AccountKey, AppearanceAccent};
        use crate::shell::cef::api::tests::{error_of, login_as, post, send, server_url};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("listener");
        let url = server_url(&listener);

        let fixture = TestServices::signed_in_as(&url, "alice");
        let alice = AccountKey::new("server", "alice").expect("alice");
        let bob = AccountKey::new("server", "bob").expect("bob");

        let alice_patch = super::ApiRequest {
            method: "PATCH".to_string(),
            ..post("/api/settings/appearance", br#"{"accent":"amber"}"#)
        };
        let alice_response = send(&fixture, &alice_patch);
        assert_eq!(alice_response.status, 200, "{}", error_of(&alice_response));

        login_as(&fixture, listener, &url, "bob", "Bob");

        let bob_patch = super::ApiRequest {
            method: "PATCH".to_string(),
            ..post("/api/settings/appearance", br#"{"accent":"violet"}"#)
        };
        let bob_response = send(&fixture, &bob_patch);
        assert_eq!(bob_response.status, 200, "{}", error_of(&bob_response));

        assert_eq!(
            fixture.services.accounts.appearance(&alice).accent,
            AppearanceAccent::Amber
        );
        assert_eq!(
            fixture.services.accounts.appearance(&bob).accent,
            AppearanceAccent::Violet
        );
    }

    #[test]
    fn patch_appearance_rejects_signed_out_requests() {
        use crate::app::services::test_support::TestServices;
        use crate::preferences::AppearanceSettings;
        use crate::shell::cef::api::tests::{post, send};

        let fixture = TestServices::signed_out();
        let patch = super::ApiRequest {
            method: "PATCH".to_string(),
            ..post("/api/settings/appearance", br#"{"accent":"violet"}"#)
        };
        assert_eq!(send(&fixture, &patch).status, 409);
        assert_eq!(
            fixture.services.preferences.snapshot().appearance,
            AppearanceSettings::default()
        );
    }

    #[test]
    fn settings_patches_preserve_restart_required_and_recovery_notices_and_guard_browsing() {
        use crate::app::services::test_support::TestServices;
        use crate::preferences::AccountKey;
        use crate::shell::cef::api::tests::{error_of, login_as, post, send, server_url};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("listener");
        let url = server_url(&listener);
        let fixture = TestServices::signed_in_as(&url, "alice");
        let alice = AccountKey::new("server", "alice").expect("alice");
        let bob = AccountKey::new("server", "bob").expect("bob");

        let warn_patch = super::ApiRequest {
            method: "PATCH".to_string(),
            ..post(
                "/api/settings/client/application",
                br#"{"logLevel":"warn"}"#,
            )
        };
        let warn_resp = send(&fixture, &warn_patch);
        assert_eq!(warn_resp.status, 200, "{}", error_of(&warn_resp));
        let warn_json: serde_json::Value = serde_json::from_slice(&warn_resp.body).expect("json");
        assert_eq!(warn_json["restartRequired"]["logLevel"], true);

        let unrelated_patch = super::ApiRequest {
            method: "PATCH".to_string(),
            ..post(
                "/api/settings/client/playback",
                br#"{"streamingQuality":"20_mbps"}"#,
            )
        };
        let unrelated_resp = send(&fixture, &unrelated_patch);
        assert_eq!(unrelated_resp.status, 200, "{}", error_of(&unrelated_resp));
        let unrelated_json: serde_json::Value =
            serde_json::from_slice(&unrelated_resp.body).expect("json");
        assert_eq!(unrelated_json["restartRequired"]["logLevel"], true);

        let revert_patch = super::ApiRequest {
            method: "PATCH".to_string(),
            ..post(
                "/api/settings/client/application",
                br#"{"logLevel":"debug"}"#,
            )
        };
        let revert_resp = send(&fixture, &revert_patch);
        assert_eq!(revert_resp.status, 200, "{}", error_of(&revert_resp));
        let revert_json: serde_json::Value =
            serde_json::from_slice(&revert_resp.body).expect("json");
        assert_eq!(revert_json["restartRequired"]["logLevel"], false);

        login_as(&fixture, listener, &url, "bob", "Bob");

        let expected = crate::app::urls::encode_path_segment(&format!("{url}:alice"));
        let stale_browsing = super::ApiRequest {
            method: "PATCH".to_string(),
            query: format!("account={expected}"),
            ..post(
                "/api/settings/browsing",
                br#"{"page":"last","route":"/library"}"#,
            )
        };
        let browsing_resp = send(&fixture, &stale_browsing);
        assert_eq!(browsing_resp.status, 409);
        assert!(fixture.services.accounts.browsing(&bob).is_empty());
        assert!(fixture.services.accounts.browsing(&alice).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn startup_skips_uncached_external_mpv_probe_while_settings_probes_and_caches() {
        use std::os::unix::fs::PermissionsExt;

        use crate::app::ids::random_hex;
        use crate::app::services::test_support::TestServices;
        use crate::preferences::store::atomic_write;
        use crate::shell::cef::api::tests::send;

        let dir = std::env::temp_dir().join(format!("mediaflick-startup-probe-{}", random_hex(8)));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let marker = dir.join("invoked");
        let script = dir.join("fake-mpv.sh");
        let body = format!(
            "#!/bin/sh\ntouch '{}'\necho 'mpv v0.42.0 Copyright © 2000-2026 mpv'\n",
            marker.display()
        );
        atomic_write(&script, body.as_bytes()).expect("write script");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .expect("chmod script");

        let fixture = TestServices::signed_out();
        fixture
            .services
            .preferences
            .set_mpv_path(script.to_string_lossy().into_owned())
            .expect("set mpv_path");

        let startup_req = super::ApiRequest {
            method: "GET".to_string(),
            path: "/api/startup".to_string(),
            query: String::new(),
            body: super::RawBody::new(Vec::new()),
            range: None,
            cancelled: Default::default(),
        };
        let first_startup = send(&fixture, &startup_req);
        assert_eq!(first_startup.status, 200);
        let first_json: serde_json::Value =
            serde_json::from_slice(&first_startup.body).expect("startup json");
        assert!(
            !marker.exists(),
            "/api/startup must not run uncached external mpv --version probe"
        );
        assert!(
            first_json["settings"]["client"]["player"]["mpvVersion"].is_null(),
            "uncached mpvVersion should be null during startup"
        );

        let settings_req = super::ApiRequest {
            path: "/api/settings".to_string(),
            ..startup_req.clone()
        };
        let settings_resp = send(&fixture, &settings_req);
        assert_eq!(settings_resp.status, 200);
        let settings_json: serde_json::Value =
            serde_json::from_slice(&settings_resp.body).expect("settings json");
        assert!(marker.exists(), "/api/settings must probe external mpv");
        assert_eq!(
            settings_json["client"]["player"]["mpvVersion"],
            serde_json::json!("0.42.0")
        );

        std::fs::remove_file(&marker).expect("clear marker");
        let second_startup = send(&fixture, &startup_req);
        assert_eq!(second_startup.status, 200);
        let second_json: serde_json::Value =
            serde_json::from_slice(&second_startup.body).expect("second startup json");
        assert!(
            !marker.exists(),
            "cached /api/startup must reuse cached mpv version without spawning"
        );
        assert_eq!(
            second_json["settings"]["client"]["player"]["mpvVersion"],
            serde_json::json!("0.42.0")
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
