use crate::app::threads::spawn_named;
use std::time::Instant;

use super::bridge::*;
use super::ui_events::{
    CatalogChanges, DownloadProgress, ERROR_TOAST, ErrorToast, ItemChanges, LiveChanges,
    MpvInstallProgress, MpvInstallState, PLAYBACK_CACHE_REFRESHED, PLAYBACK_FAILED,
    PLAYBACK_STATE_CHANGED, PLAYBACK_STOPPED, PlaybackCacheRefreshOutcome, PlaybackCacheRefreshed,
    SHELL_EVENTS, ShellEvent, UPDATE_AVAILABLE, UPDATE_PROGRESS, UpdateProgress,
};
use super::*;
use crate::jellyfin::session::Stale;
use crate::playback::PlayerSnapshot;
use crate::preferences::FullscreenBehavior;

pub(super) fn warm_configured_player(playback: &PlaybackCoordinator, settings: &AppSettings) {
    playback.configure(settings.player_preferences());
    let Some(path) = crate::players::configured_player_path(settings) else {
        tracing::debug!(target: "mpv.ipc", "skipped player warmup because the selected runtime is unavailable");
        return;
    };
    tracing::info!(target: "main", player = %path, "resolved configured player");
    playback.warm(path, player_warmup_mode(settings));
}

fn player_warmup_mode(settings: &AppSettings) -> FullscreenBehavior {
    if libmpv_overlay::is_configured(settings) {
        FullscreenBehavior::Windowed
    } else {
        settings.default_fullscreen
    }
}

struct PlaybackBridgeContext<'a> {
    state: &'a std::sync::Weak<Mutex<BrowserStateInner>>,
    os_media: &'a crate::playback::os_media::OsMediaController,
    os_meta_cache: &'a mut Option<crate::playback::os_media::OsMediaMetadata>,
    last_logged_snapshot: &'a mut Option<PlayerSnapshot>,
    last_posted_snapshot: &'a mut Option<PlayerSnapshot>,
}

fn post_playback_bridge_event(ctx: &mut PlaybackBridgeContext<'_>, event: PlaybackEvent) -> bool {
    super::os_media::sync(ctx.os_media, ctx.os_meta_cache, &event);
    let Some(state) = ctx.state.upgrade() else {
        return false;
    };
    match &event {
        PlaybackEvent::StateChanged(snapshot) => {
            *ctx.last_posted_snapshot = Some(snapshot.clone());
        }
        PlaybackEvent::Stopped(snapshot) => {
            if ctx.last_posted_snapshot.as_ref().is_none_or(|previous| {
                snapshot.playback_id.is_none() || previous.playback_id == snapshot.playback_id
            }) {
                *ctx.last_posted_snapshot = None;
            }
        }
        PlaybackEvent::ItemFinished(_) | PlaybackEvent::Failed { .. } => {}
    }
    let log_event = playback_event_needs_log(ctx.last_logged_snapshot, &event);
    let mut task = PlaybackEventTask::new(state, event, log_event);
    match post_ui_task(&mut task) {
        PostOutcome::Posted => true,
        PostOutcome::ShuttingDown => false,
        PostOutcome::Failed => {
            tracing::warn!(target: "bridge", "failed to post playback event to CEF UI thread");
            true
        }
    }
}

pub(super) fn start_playback_event_bridge(state: &BrowserState, rx: Receiver<PlaybackEvent>) {
    const STATE_PUSH_INTERVAL: Duration = Duration::from_millis(100);

    #[cfg(target_os = "linux")]
    super::bridge::start_terminate_signal_watchdog(state);
    let state = Arc::downgrade(state);
    spawn_named("playback-event-bridge", move || {
        let os_media = super::os_media::start_controller(&state);
        let mut os_meta_cache = None;
        let mut last_logged_snapshot = None;
        let mut last_posted_snapshot: Option<PlayerSnapshot> = None;
        let mut ctx = PlaybackBridgeContext {
            state: &state,
            os_media: &os_media,
            os_meta_cache: &mut os_meta_cache,
            last_logged_snapshot: &mut last_logged_snapshot,
            last_posted_snapshot: &mut last_posted_snapshot,
        };
        let mut pending_state = None;
        let mut state_deadline: Option<Instant> = None;
        loop {
            let received = if let Some(deadline) = state_deadline {
                rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            } else {
                rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected)
            };
            match received {
                Ok(PlaybackEvent::StateChanged(snapshot)) => {
                    if should_flush_state_immediately(ctx.last_posted_snapshot.as_ref(), &snapshot)
                    {
                        pending_state = None;
                        state_deadline = None;
                        if !post_playback_bridge_event(
                            &mut ctx,
                            PlaybackEvent::StateChanged(snapshot),
                        ) {
                            break;
                        }
                    } else {
                        pending_state = Some(snapshot);
                        state_deadline.get_or_insert_with(|| Instant::now() + STATE_PUSH_INTERVAL);
                    }
                }
                Ok(event) => {
                    if let Some(snapshot) = pending_state.take()
                        && !post_playback_bridge_event(
                            &mut ctx,
                            PlaybackEvent::StateChanged(snapshot),
                        )
                    {
                        break;
                    }
                    state_deadline = None;
                    if !post_playback_bridge_event(&mut ctx, event) {
                        break;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    state_deadline = None;
                    if let Some(snapshot) = pending_state.take()
                        && !post_playback_bridge_event(
                            &mut ctx,
                            PlaybackEvent::StateChanged(snapshot),
                        )
                    {
                        break;
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    if let Some(snapshot) = pending_state {
                        let _ = post_playback_bridge_event(
                            &mut ctx,
                            PlaybackEvent::StateChanged(snapshot),
                        );
                    }
                    break;
                }
            }
        }
    });
}

fn discrete_state_matches(previous: &PlayerSnapshot, snapshot: &PlayerSnapshot) -> bool {
    previous.active == snapshot.active
        && previous.playback_id == snapshot.playback_id
        && previous.item_id == snapshot.item_id
        && previous.media_source_id == snapshot.media_source_id
        && previous.play_session_id == snapshot.play_session_id
        && previous.play_method == snapshot.play_method
        && previous.duration_ms == snapshot.duration_ms
        && previous.paused == snapshot.paused
        && previous.volume == snapshot.volume
        && previous.mute == snapshot.mute
        && previous.tracks == snapshot.tracks
        && previous.chapters == snapshot.chapters
        && previous.skip_segments == snapshot.skip_segments
        && previous.diagnostics.buffering == snapshot.diagnostics.buffering
        && previous.stop_reason == snapshot.stop_reason
        && previous.now_playing == snapshot.now_playing
}

fn should_flush_state_immediately(
    previous: Option<&PlayerSnapshot>,
    current: &PlayerSnapshot,
) -> bool {
    let Some(previous) = previous else {
        return true;
    };
    if !discrete_state_matches(previous, current) {
        return true;
    }
    let delta_ms = current.position_ms - previous.position_ms;
    !delta_ms.is_finite()
        || delta_ms < -250.0
        || delta_ms > 1500.0
        || (current.paused && delta_ms.abs() > 1.0)
}

fn playback_event_needs_log(
    last_logged_snapshot: &mut Option<PlayerSnapshot>,
    event: &PlaybackEvent,
) -> bool {
    let PlaybackEvent::StateChanged(snapshot) = event else {
        *last_logged_snapshot = None;
        return true;
    };
    if last_logged_snapshot
        .as_ref()
        .is_some_and(|previous| discrete_state_matches(previous, snapshot))
    {
        return false;
    }
    *last_logged_snapshot = Some(snapshot.clone());
    true
}

pub(super) fn start_preferences_event_bridge(state: &BrowserState, services: &Services) {
    let receiver = services.preferences.subscribe();
    let state = Arc::downgrade(state);
    spawn_named("preference-bridge", move || {
        while let Ok(change) = receiver.recv() {
            let Some(state) = state.upgrade() else {
                break;
            };
            let mut task = PreferencesChangeTask::new(state, change);
            match post_ui_task(&mut task) {
                PostOutcome::Posted => {}
                PostOutcome::ShuttingDown => break,
                PostOutcome::Failed => {
                    tracing::warn!(target: "config", "failed to post preference change to CEF UI thread");
                }
            }
        }
    });
}

pub(super) fn start_shell_request_bridge(state: &BrowserState, services: &Services) {
    let receiver = services.shell.subscribe();
    let state = Arc::downgrade(state);
    spawn_named("shell-request-bridge", move || {
        while let Ok(request) = receiver.recv() {
            let Some(state) = state.upgrade() else {
                break;
            };
            let mut task = ShellRequestTask::new(state, request);
            match post_ui_task(&mut task) {
                PostOutcome::Posted => {}
                PostOutcome::ShuttingDown => break,
                PostOutcome::Failed => {
                    tracing::warn!(target: "shell", "failed to post shell request to CEF UI thread");
                }
            }
        }
    });
}

pub(super) fn start_update_check_bridge(state: BrowserState) {
    spawn_named("update-check", move || match updater::check_for_update() {
        Ok(Some(release)) => post_update_event(state, UpdateEvent::Available(release)),
        Ok(None) => tracing::debug!(target: "updater", "no supported update available"),
        Err(error) => tracing::warn!(target: "updater", "failed to check for updates: {error}"),
    });
}

pub(super) fn post_update_event(state: BrowserState, event: UpdateEvent) {
    let mut task = UpdateEventTask::new(state, event);
    if post_ui_task(&mut task) == PostOutcome::Failed {
        tracing::warn!(target: "updater", "failed to post update event to CEF UI thread");
    }
}

pub(super) fn post_mpv_setup_event(state: BrowserState, event: MpvSetupEvent) {
    let mut task = MpvSetupEventTask::new(state, event);
    if post_ui_task(&mut task) == PostOutcome::Failed {
        tracing::warn!(target: "mpv.setup", "failed to post mpv setup event to CEF UI thread");
    }
}

#[derive(Debug, Clone)]
pub(super) enum UpdateEvent {
    Available(UpdateRelease),
    DownloadProgress { downloaded: u64, total: Option<u64> },
    DownloadReady(PathBuf),
    Error(String),
}

#[derive(Debug, Clone)]
pub(super) enum MpvSetupEvent {
    Progress {
        request_id: String,
        downloaded: u64,
        total: Option<u64>,
    },
    Extracting {
        request_id: String,
    },
    Ready {
        request_id: String,
        path: PathBuf,
    },
    Error {
        request_id: String,
        message: String,
    },
}

enum PlaybackCacheWriteError {
    StaleSession,
    Absent,
    Storage(rusqlite::Error),
}

wrap_task! {
    struct PlaybackEventTask {
        state: BrowserState,
        event: PlaybackEvent,
        log_event: bool,
    }

    impl Task {
        fn execute(&self) {
            dispatch_playback_event(&self.state, &self.event, self.log_event);
        }
    }
}

wrap_task! {
    struct PlaybackCacheRefreshTask {
        state: BrowserState,
        item_id: String,
        outcome: PlaybackCacheRefreshOutcome,
    }

    impl Task {
        fn execute(&self) {
            dispatch_playback_cache_refreshed(&self.state, &self.item_id, self.outcome);
        }
    }
}

wrap_task! {
    struct UpdateEventTask {
        state: BrowserState,
        event: UpdateEvent,
    }

    impl Task {
        fn execute(&self) {
            handle_update_event(&self.state, self.event.clone());
        }
    }
}

wrap_task! {
    struct MpvSetupEventTask {
        state: BrowserState,
        event: MpvSetupEvent,
    }

    impl Task {
        fn execute(&self) {
            handle_mpv_setup_event(&self.state, self.event.clone());
        }
    }
}

wrap_task! {
    struct PreferencesChangeTask {
        state: BrowserState,
        change: SettingsChange,
    }

    impl Task {
        fn execute(&self) {
            apply_preference_change(&self.state, &self.change);
        }
    }
}

wrap_task! {
    struct ShellRequestTask {
        state: BrowserState,
        request: ShellRequest,
    }

    impl Task {
        fn execute(&self) {
            handle_shell_request(&self.state, self.request.clone());
        }
    }
}

wrap_task! {
    struct BridgeActionTask {
        request_url: String,
        state: BrowserState,
    }

    impl Task {
        fn execute(&self) {
            if !route_bridge_action(&self.request_url, &self.state) {
                tracing::warn!(
                    target: "bridge",
                    url = %logger::redact_url_secrets(&self.request_url),
                    "ignored unrecognized bridge resource request"
                );
            }
        }
    }
}

pub(super) fn post_bridge_action(request_url: String, state: BrowserState) {
    let mut task = BridgeActionTask::new(request_url, state);
    if post_ui_task(&mut task) == PostOutcome::Failed {
        tracing::warn!(target: "bridge", "failed to post bridge action to CEF UI thread");
    }
}

wrap_task! {
    struct ErrorToastTask {
        state: BrowserState,
        title: String,
        body: String,
    }

    impl Task {
        fn execute(&self) {
            dispatch_error_toast(&self.state, &self.title, &self.body);
        }
    }
}

wrap_task! {
    struct BrowserLoadUrlTask {
        state: BrowserState,
        browser: Browser,
        url: String,
    }

    impl Task {
        fn execute(&self) {
            let exiting = self.state.lock().is_ok_and(|state| state.close.is_exiting());
            if exiting {
                return;
            }
            if let Some(frame) = self.browser.main_frame() {
                frame.load_url(Some(&CefString::from(self.url.as_str())));
            }
        }
    }
}

pub(super) fn post_browser_load_url(state: BrowserState, browser: Browser, url: String) {
    let mut task = BrowserLoadUrlTask::new(state, browser, url);
    if post_ui_task(&mut task) == PostOutcome::Failed {
        tracing::warn!(target: "cef", "failed to schedule renderer recovery navigation");
    }
}

fn dispatch_playback_event(state: &BrowserState, event: &PlaybackEvent, log_event: bool) {
    if let PlaybackEvent::Failed(failure) = &event {
        tracing::warn!(target: "bridge", code = ?failure.code(), detail = failure.detail(), "player backend reported a playback failure");
        PLAYBACK_FAILED.broadcast(state, failure);
        return;
    }

    if let PlaybackEvent::Stopped(snapshot) | PlaybackEvent::ItemFinished(snapshot) = &event {
        mirror_playback_progress(state, snapshot);
    }

    let frame_count = match event {
        PlaybackEvent::StateChanged(snapshot) => PLAYBACK_STATE_CHANGED.broadcast(state, snapshot),
        PlaybackEvent::Stopped(snapshot) => PLAYBACK_STOPPED.broadcast(state, snapshot),
        PlaybackEvent::ItemFinished(_) | PlaybackEvent::Failed { .. } => 0,
    };
    if log_event {
        tracing::debug!(
            target: "bridge",
            ?event,
            frame_count,
            "dispatched playback event to WebUI"
        );
    }
}

fn mirror_playback_progress(state: &BrowserState, snapshot: &crate::playback::PlayerSnapshot) {
    let (Some(item_id), Some(services)) = (snapshot.item_id.clone(), locator::services()) else {
        return;
    };
    let refresh_state = state.clone();
    let spawn_failure_item_id = item_id.clone();
    if let Err(error) = thread::Builder::new()
        .name("library-progress".to_string())
        .spawn(move || {
            let outcome = if !flush_playstate_reports(PLAYSTATE_CACHE_REFRESH_TIMEOUT) {
                tracing::warn!(
                    target: "jellyfin.playstate",
                    item_id,
                    "timed out sending final playback state; scheduled a library refresh"
                );
                services.sync.request();
                PlaybackCacheRefreshOutcome::Deferred
            } else {
                let result = (|| {
                    let scope = services.session.scope()?;
                    let item = scope
                        .fetch(|client, user_id| items::fetch_item(client, user_id, &item_id))?;
                    Ok::<_, crate::jellyfin::api::ApiError>((scope, item))
                })();
                match result {
                    Ok((scope, item)) => {
                        let cached = services.session.commit_if_current(
                            &scope,
                            || PlaybackCacheWriteError::StaleSession,
                            |live| {
                                let item = live
                                    .open(item)
                                    .map_err(|Stale| PlaybackCacheWriteError::StaleSession)?
                                    .ok_or(PlaybackCacheWriteError::Absent)?;
                                services
                                    .library
                                    .upsert_page(live, &[item])
                                    .map_err(PlaybackCacheWriteError::Storage)
                            },
                        );
                        match cached {
                            Ok(_) => PlaybackCacheRefreshOutcome::Refreshed,
                            Err(PlaybackCacheWriteError::StaleSession) => {
                                tracing::debug!(
                                    target: "jellyfin.playstate",
                                    item_id,
                                    "dropped a playback-state refresh for a previous session"
                                );
                                PlaybackCacheRefreshOutcome::Deferred
                            }
                            Err(PlaybackCacheWriteError::Absent) => {
                                tracing::debug!(
                                    target: "jellyfin.playstate",
                                    item_id,
                                    "stopped item was absent from Jellyfin's playback-state refresh"
                                );
                                services.sync.request();
                                PlaybackCacheRefreshOutcome::Deferred
                            }
                            Err(PlaybackCacheWriteError::Storage(error)) => {
                                tracing::warn!(
                                    target: "library.db",
                                    item_id,
                                    "failed to cache Jellyfin's resolved playback state: {error}"
                                );
                                services.sync.request();
                                PlaybackCacheRefreshOutcome::Deferred
                            }
                        }
                    }
                    Err(error) => {
                        tracing::debug!(
                            target: "jellyfin.playstate",
                            item_id,
                            "could not refresh Jellyfin's resolved playback state: {error}"
                        );
                        services.sync.request();
                        PlaybackCacheRefreshOutcome::Deferred
                    }
                }
            };
            post_playback_cache_refreshed(refresh_state, item_id, outcome);
        })
    {
        tracing::warn!(target: "library.db", "failed to spawn the progress mirror thread: {error}");
        dispatch_playback_cache_refreshed(
            state,
            &spawn_failure_item_id,
            PlaybackCacheRefreshOutcome::Deferred,
        );
    }
}

fn post_playback_cache_refreshed(
    state: BrowserState,
    item_id: String,
    outcome: PlaybackCacheRefreshOutcome,
) {
    let mut task = PlaybackCacheRefreshTask::new(state, item_id, outcome);
    if post_ui_task(&mut task) == PostOutcome::Failed {
        tracing::warn!(target: "library.db", "failed to post playback cache refresh completion to CEF UI thread");
    }
}

fn dispatch_playback_cache_refreshed(
    state: &BrowserState,
    item_id: &str,
    outcome: PlaybackCacheRefreshOutcome,
) {
    PLAYBACK_CACHE_REFRESHED.broadcast(
        state,
        &PlaybackCacheRefreshed {
            item_id: item_id.to_string(),
            status: outcome,
        },
    );
}

fn handle_update_event(state: &BrowserState, event: UpdateEvent) {
    match event {
        UpdateEvent::Available(release) => {
            tracing::info!(
                target: "updater",
                version = %release.version,
                asset = release.asset.as_ref().map(|asset| asset.name.as_str()).unwrap_or("none"),
                "update available"
            );
            if let Ok(mut state) = state.lock() {
                state.update_available = Some(release.clone());
                state.update_download_started = false;
            }
            UPDATE_AVAILABLE.broadcast(state, &release);
        }
        UpdateEvent::DownloadProgress { downloaded, total } => {
            UPDATE_PROGRESS.broadcast(
                state,
                &UpdateProgress::Downloading(DownloadProgress { downloaded, total }),
            );
        }
        UpdateEvent::DownloadReady(path) => {
            UPDATE_PROGRESS.broadcast(
                state,
                &UpdateProgress::Installing(DownloadProgress {
                    downloaded: 1,
                    total: Some(1),
                }),
            );
            match updater::start_installer(&path) {
                Ok(()) => initiate_app_exit(state),
                Err(error) => {
                    if let Ok(mut state) = state.lock() {
                        state.update_download_started = false;
                    }
                    UPDATE_PROGRESS.broadcast(
                        state,
                        &UpdateProgress::Error {
                            message: error.to_string(),
                        },
                    );
                }
            }
        }
        UpdateEvent::Error(message) => {
            tracing::warn!(target: "updater", "update failed: {message}");
            if let Ok(mut state) = state.lock() {
                state.update_download_started = false;
            }
            UPDATE_PROGRESS.broadcast(state, &UpdateProgress::Error { message });
        }
    }
}

fn handle_mpv_setup_event(state: &BrowserState, event: MpvSetupEvent) {
    let progress = |request_id: String, state_now: MpvInstallState| {
        SHELL_EVENTS.broadcast(
            state,
            &ShellEvent::MpvInstallProgress(MpvInstallProgress {
                request_id,
                state: state_now,
            }),
        );
    };
    let finished = || {
        if let Ok(mut state) = state.lock() {
            state.mpv_setup_started = false;
        }
    };
    match event {
        MpvSetupEvent::Progress {
            request_id,
            downloaded,
            total,
        } => progress(
            request_id,
            MpvInstallState::Downloading { downloaded, total },
        ),
        MpvSetupEvent::Extracting { request_id } => {
            progress(request_id, MpvInstallState::Extracting);
        }
        MpvSetupEvent::Ready { request_id, path } => {
            let mpv_path = path.to_string_lossy().into_owned();
            tracing::info!(target: "mpv.setup", path = %mpv_path, "mpv installed");
            finished();
            let save_result: Result<(), String> = match locator::services() {
                Some(services) => services
                    .preferences
                    .set_mpv_path(mpv_path.clone())
                    .map(|_| ())
                    .map_err(|error| error.to_string()),
                None => Err("preferences service is unavailable".to_string()),
            };
            match save_result {
                Ok(()) => {
                    rewarm_external_player_after_setup(state);
                    progress(request_id, MpvInstallState::Completed { path: mpv_path });
                }
                Err(message) => {
                    tracing::warn!(target: "mpv.setup", "failed to save installed mpv path: {message}");
                    rewarm_external_player_after_setup(state);
                    progress(request_id, MpvInstallState::Failed { message });
                }
            }
        }
        MpvSetupEvent::Error {
            request_id,
            message,
        } => {
            tracing::warn!(target: "mpv.setup", "mpv setup failed: {message}");
            finished();
            rewarm_external_player_after_setup(state);
            progress(request_id, MpvInstallState::Failed { message });
        }
    }
}

fn rewarm_external_player_after_setup(state: &BrowserState) {
    let Some(playback) = state.lock().ok().map(|state| state.playback.clone()) else {
        return;
    };
    let settings = locator::services()
        .map(|services| services.preferences.snapshot())
        .or_else(|| state.lock().ok().map(|state| state.settings.clone()));
    if let Some(settings) = settings
        && settings.effective_backend() == crate::preferences::PlayerBackend::Mpv
    {
        warm_configured_player(&playback, &settings);
    }
}

fn apply_preference_change(state: &BrowserState, change: &SettingsChange) {
    let (playback, browsers, plan) = match state.lock() {
        Ok(mut state) => {
            let state = &mut *state;
            let Some(plan) = apply_ordered_settings_change(
                &mut state.preferences_revision,
                &mut state.settings,
                change,
            ) else {
                return;
            };
            (state.playback.clone(), state.browsers.clone(), plan)
        }
        Err(error) => {
            tracing::warn!(target: "config", "failed to apply settings to browser state: {error}");
            return;
        }
    };

    if plan.rebuild_player {
        tracing::info!(
            target: "playback",
            backend = change.settings.effective_backend().as_str(),
            "rebuilding player backend after settings change"
        );
        playback.replace(|events| build_backend(&change.settings, events));
        warm_configured_player(&playback, &change.settings);
    } else if plan.update_player_preferences {
        playback.configure(change.settings.player_preferences());
    }
    if plan.update_shell_css {
        for browser in browsers {
            if let Some(frame) = browser.main_frame() {
                apply_scrollbar_settings_to_frame(&frame, state);
            }
        }
    }
}

fn apply_ordered_settings_change(
    current_revision: &mut u64,
    current_settings: &mut AppSettings,
    change: &SettingsChange,
) -> Option<crate::preferences::SettingsApplyPlan> {
    if change.revision <= *current_revision {
        return None;
    }
    let previous = current_settings.clone();
    *current_revision = change.revision;
    apply_settings_snapshot_preserving_live_window(current_settings, change.settings.clone());
    Some(crate::preferences::SettingsApplyPlan::between(
        &previous,
        &change.settings,
    ))
}

fn apply_settings_snapshot_preserving_live_window(
    current: &mut AppSettings,
    mut incoming: AppSettings,
) {
    incoming.webui_window = current.webui_window;
    *current = incoming;
}

fn handle_shell_request(state: &BrowserState, request: ShellRequest) {
    match request {
        ShellRequest::MainWindowReady => reveal_main_window(state),
        ShellRequest::FilePicker { request_id } => open_settings_file_dialog(state, request_id),
        ShellRequest::InstallMpv { request_id } => start_mpv_download(state, request_id),
        ShellRequest::LibraryChanged {
            item_ids,
            context_ids,
        } => {
            SHELL_EVENTS.broadcast(
                state,
                &ShellEvent::LibraryChanged(ItemChanges {
                    item_ids,
                    context_ids,
                }),
            );
        }
        ShellRequest::LiveChanged {
            item_ids,
            context_ids,
        } => {
            SHELL_EVENTS.broadcast(
                state,
                &ShellEvent::LiveChanged(LiveChanges {
                    item_ids,
                    context_ids,
                    all: false,
                }),
            );
        }
        ShellRequest::LiveResynced => {
            SHELL_EVENTS.broadcast(
                state,
                &ShellEvent::LiveChanged(LiveChanges {
                    item_ids: Vec::new(),
                    context_ids: Vec::new(),
                    all: true,
                }),
            );
        }
        ShellRequest::CatalogChanged {
            item_ids,
            context_ids,
            library_ids,
        } => {
            SHELL_EVENTS.broadcast(
                state,
                &ShellEvent::CatalogChanged(CatalogChanges {
                    item_ids,
                    context_ids,
                    library_ids,
                }),
            );
        }
        ShellRequest::CollectionsChanged => {
            SHELL_EVENTS.broadcast(state, &ShellEvent::CollectionsChanged {});
        }
        ShellRequest::LibrariesChanged => {
            SHELL_EVENTS.broadcast(state, &ShellEvent::LibrariesChanged {});
        }
        ShellRequest::LibraryMembershipsSettled => {
            SHELL_EVENTS.broadcast(state, &ShellEvent::LibraryMembershipsSettled {});
        }
        ShellRequest::DiscoveryProgress(event) => {
            SHELL_EVENTS.broadcast(state, &ShellEvent::DiscoveryProgress(event));
        }
        ShellRequest::SessionExpired => {
            SHELL_EVENTS.broadcast(state, &ShellEvent::JellyfinSessionExpired {});
        }
    }
}

pub(super) fn show_pending_update_to_frame(frame: &Frame, state: &BrowserState) {
    let pending_update = state.lock().ok().and_then(|state| {
        (!state.update_download_started)
            .then(|| state.update_available.clone())
            .flatten()
    });
    if let Some(release) = pending_update {
        UPDATE_AVAILABLE.send(frame, &release);
    }
}

pub(super) fn apply_scrollbar_settings_to_frame(frame: &Frame, state: &BrowserState) {
    let show_scrollbars = state
        .lock()
        .map(|state| state.settings.show_scrollbars)
        .unwrap_or(false);
    let script = format!(
        r#"(() => {{
  const id = '__mediaFlickDesktopScrollbarStyle';
  const existing = document.getElementById(id);
  if ({show_scrollbars}) {{ existing && existing.remove(); return; }}
  if (existing) return;
  const style = document.createElement('style');
  style.id = id;
  style.textContent = `
    html, body, * {{ scrollbar-width: none !important; -ms-overflow-style: none !important; }}
    *::-webkit-scrollbar {{ width: 0 !important; height: 0 !important; display: none !important; }}
  `;
  (document.head || document.documentElement).appendChild(style);
}})();"#,
        show_scrollbars = show_scrollbars
    );
    frame.execute_java_script(
        Some(&CefString::from(script.as_str())),
        Some(&CefString::from("mediaflick-desktop://scrollbars")),
        1,
    );
}

pub(super) fn notify_error(state: &BrowserState, title: &str, body: &str) {
    let mut task = ErrorToastTask::new(state.clone(), title.to_string(), body.to_string());
    if post_ui_task(&mut task) == PostOutcome::Failed {
        tracing::warn!(target: "bridge", title, "failed to post error toast to CEF UI thread");
    }
}

fn dispatch_error_toast(state: &BrowserState, title: &str, body: &str) {
    let toast = ErrorToast {
        title: title.to_string(),
        body: body.to_string(),
    };
    if ERROR_TOAST.broadcast(state, &toast) == 0 {
        tracing::warn!(
            target: "bridge",
            title,
            "skipped error toast because no WebUI browsers are registered"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::preferences::{AppSettings, AppearanceAccent, WebUiWindowSettings};

    #[test]
    fn settings_snapshots_do_not_roll_back_live_window_geometry() {
        let mut live = AppSettings {
            webui_window: WebUiWindowSettings {
                width: 1536,
                height: 864,
                position: None,
                maximized: false,
            },
            ..AppSettings::default()
        };
        let mut stale_preference_snapshot = AppSettings::default();
        stale_preference_snapshot.appearance.accent = AppearanceAccent::Violet;

        apply_settings_snapshot_preserving_live_window(&mut live, stale_preference_snapshot);

        assert_eq!(live.webui_window.size(), (1536, 864));
        assert_eq!(live.appearance.accent, AppearanceAccent::Violet);
    }

    #[test]
    fn out_of_order_preference_notifications_are_ignored_and_newer_changes_recompute_plan() {
        let mut revision = 0;
        let mut live = AppSettings::default();

        let mut rev1_settings = live.clone();
        rev1_settings.show_scrollbars = true;
        let rev1 = SettingsChange {
            revision: 1,
            settings: rev1_settings.clone(),
        };

        let mut rev2_settings = rev1_settings;
        rev2_settings.appearance.accent = AppearanceAccent::Violet;
        let rev2 = SettingsChange {
            revision: 2,
            settings: rev2_settings,
        };

        let plan2 =
            apply_ordered_settings_change(&mut revision, &mut live, &rev2).expect("rev 2 applies");
        assert!(plan2.update_shell_css);
        assert_eq!(revision, 2);
        assert!(live.show_scrollbars);
        assert_eq!(live.appearance.accent, AppearanceAccent::Violet);

        assert!(apply_ordered_settings_change(&mut revision, &mut live, &rev1).is_none());
        assert_eq!(revision, 2);
        assert_eq!(live.appearance.accent, AppearanceAccent::Violet);
    }
}

#[cfg(test)]
#[path = "events_tests.rs"]
mod bridge_tests;
