use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use crate::app::logger;
use crate::jellyfin::playback_reporter::PlaybackReporter;
use crate::playback::segments::{SegmentSkipState, SkipSegment};
use crate::playback::{
    BackendEvent, NativeWindowHandle, PlaybackDiagnostics, PlaybackErrorCode, PlaybackRequest,
    PlayerCommand, PlayerSnapshot, PlayerTrack, ReportingState, StopReason,
};
use crate::players::mpv::ipc::{IpcCommandFailure, IpcWorker, MpvEvent};
use crate::players::mpv::runtime::{LibmpvProfile, MpvRuntime, MpvRuntimeKind};
use crate::preferences::{
    FullscreenBehavior, PlayerPreferences, SegmentSkipConfig, SubtitleAppearance,
};

pub use super::commands::control_command;

mod playback_transition;
mod sdr_to_hdr;
mod segment_skip;
mod session;
mod state;
#[cfg(test)]
mod test_support;

#[cfg(target_os = "linux")]
use state::FullscreenGate;
use state::{
    ActivePlayback, ChapterMarkers, ConfiguredMpv, IpcSession, PendingPlayback, PlaybackIdentity,
    PlaybackPhase, RecentLoad, RuntimeSelection, StartupSeek,
};

const IPC_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
#[cfg(not(test))]
const IPC_RECONNECT_TIMEOUT: Duration = Duration::from_secs(2);
#[cfg(test)]
const IPC_RECONNECT_TIMEOUT: Duration = Duration::from_millis(60);
const LIBRARY_IPC_MAX_RECONNECT_ATTEMPTS: u32 = 5;
const IPC_COMMAND_TIMEOUT: Duration = Duration::from_secs(5);
pub(super) const IPC_COMMAND_CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const PENDING_FILE_LOADED_TIMEOUT: Duration = Duration::from_secs(60);
const NEXT_PLAYBACK_HANDOFF_TIMEOUT: Duration = Duration::from_secs(60);
#[cfg(windows)]
const MPV_RAISE_PULSE_DELAY: Duration = Duration::from_millis(150);
#[cfg(not(windows))]
const MPV_RAISE_PULSE_DELAY: Duration = Duration::from_millis(1200);
const PROGRESS_INTERVAL: Duration = Duration::from_secs(10);
const DUPLICATE_DEBOUNCE: Duration = Duration::from_secs(2);
const MPV_SESSION_POLL_INTERVAL: Duration = Duration::from_secs(2);
const SHUTDOWN_WAIT: Duration = Duration::from_millis(750);
const CONTROLLER_SHUTDOWN_ACK_TIMEOUT: Duration = Duration::from_secs(15);
const PLAYSTATE_SHUTDOWN_FLUSH_TIMEOUT: Duration = Duration::from_secs(11);
const STARTUP_SEEK_DELAY: Duration = Duration::from_millis(500);
const STARTUP_SEEK_RETRY_DELAY: Duration = Duration::from_secs(1);
const STARTUP_SEEK_POSITION_TOLERANCE: i64 = 30_000_000;
const SEGMENT_SKIP_OSD_DURATION_MS: i64 = 3000;
const SEGMENT_AUTO_SKIP_COUNTDOWN_OSD_DURATION_MS: i64 = 1200;
const CHAPTER_MARKER_RETRY_INTERVAL: Duration = Duration::from_millis(1000);
const CHAPTER_MARKER_MAX_ATTEMPTS: u32 = 15;
const IPC_SUBTITLE_COMMAND_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub struct MpvController {
    tx: Sender<ControllerMessage>,
    #[cfg(target_os = "linux")]
    overlay_tx: Option<Sender<session::overlay::OverlayJob>>,
    #[cfg(target_os = "linux")]
    host_window_handle: Arc<Mutex<Option<NativeWindowHandle>>>,
    snapshot: Arc<Mutex<PlayerSnapshot>>,
    shutdown_requested: Arc<AtomicBool>,
}

enum ControllerMessage {
    Warm {
        mpv_path: String,
        fullscreen: FullscreenBehavior,
    },
    NativeWindow {
        reply: Sender<Option<NativeWindowHandle>>,
    },
    #[cfg(target_os = "linux")]
    WaylandUi {
        reply: Sender<Option<crate::players::mpv::WaylandUiHandle>>,
    },
    #[cfg(target_os = "linux")]
    PresentOverlay {
        frame: crate::playback::NativeOverlayFrame,
        reply: Sender<Result<crate::playback::NativeOverlayFrame, String>>,
    },
    #[cfg(target_os = "linux")]
    RecoverOverlay {
        generation: u64,
        frame: crate::playback::NativeOverlayFrame,
        reason: String,
        reply: Sender<Result<crate::playback::NativeOverlayFrame, String>>,
    },
    #[cfg(target_os = "linux")]
    OverlayExposedVideo,
    Load {
        mpv_path: String,
        fullscreen: FullscreenBehavior,
        launch: Box<PlaybackRequest>,
    },
    Control(PlayerCommand),
    Stop {
        ack: Sender<()>,
        timeout: Duration,
    },
    Preferences(PlayerPreferences),
    MediaSegmentsFetched {
        playback_id: i64,
        result: Result<Vec<SkipSegment>, String>,
    },
    MpvEvent {
        session_id: u64,
        event: Box<MpvEvent>,
    },
    MpvEventsDisconnected {
        session_id: u64,
    },
    ReleaseExternal {
        ack: Sender<()>,
    },
    Shutdown {
        ack: Sender<()>,
    },
}

struct ControllerState {
    tx: Sender<ControllerMessage>,
    rx: Receiver<ControllerMessage>,
    snapshot: Arc<Mutex<PlayerSnapshot>>,
    runtime_kind: MpvRuntimeKind,
    libmpv_profile: LibmpvProfile,
    runtime: Option<MpvRuntime>,
    #[cfg(target_os = "linux")]
    host_window: Option<session::host::LinuxHostWindow>,
    #[cfg(target_os = "linux")]
    host_window_handle: Arc<Mutex<Option<NativeWindowHandle>>>,
    #[cfg(target_os = "linux")]
    overlay_shared: Arc<session::overlay::OverlayShared>,
    #[cfg(target_os = "linux")]
    helper_restarts: crate::players::mpv::runtime::helper::HelperRestartBudget,
    configured_mpv: Option<ConfiguredMpv>,
    current_mpv_path: Option<String>,
    ipc: IpcSession,
    pending_external_subtitle_url: Option<String>,
    phase: PlaybackPhase,
    playback_identity: Option<PlaybackIdentity>,
    startup_seek: Option<StartupSeek>,
    playback_restarted: bool,
    #[cfg(target_os = "linux")]
    fullscreen_gate: FullscreenGate,
    mpv_playback_active: bool,
    playback_runtime_ticks: Option<i64>,
    last_state: ReportingState,
    playback_tracks: Vec<PlayerTrack>,
    playback_diagnostics: PlaybackDiagnostics,
    last_diagnostics_publish: Option<Instant>,
    last_diagnostics_poll: Option<Instant>,
    last_position_publish: Option<Instant>,
    last_published_position_ticks: i64,
    last_housekeeping_at: Instant,
    last_position_log_bucket: Option<i64>,
    skip_segments: Vec<SkipSegment>,
    segment_skip_state: SegmentSkipState,
    chapter_markers: ChapterMarkers,
    seek_started_at_ticks: Option<i64>,
    segment_skip_config: SegmentSkipConfig,
    mark_watched_next: Option<String>,
    subtitle_appearance: SubtitleAppearance,
    audio_passthrough: bool,
    sdr_to_hdr: sdr_to_hdr::SdrToHdr,
    recent_loads: VecDeque<RecentLoad>,
    next_playback_handoff_until: Option<Instant>,
    replacement_end_file_pending: bool,
    tracked_entry: Option<i64>,
    started_entry: Option<i64>,
    pending_raise_pulse_reset_at: Option<Instant>,
    last_session_poll: Instant,
    event_tx: Option<Sender<BackendEvent>>,
    shutdown_requested: Arc<AtomicBool>,
}

impl MpvController {
    pub fn new(event_tx: Option<Sender<BackendEvent>>, preferences: PlayerPreferences) -> Self {
        Self::with_runtime(
            MpvRuntimeKind::External,
            LibmpvProfile::Standard,
            event_tx,
            preferences,
        )
    }

    pub fn new_libmpv(
        event_tx: Option<Sender<BackendEvent>>,
        preferences: PlayerPreferences,
    ) -> Self {
        Self::with_runtime(
            MpvRuntimeKind::Library,
            LibmpvProfile::detected(),
            event_tx,
            preferences,
        )
    }

    fn with_runtime(
        runtime_kind: MpvRuntimeKind,
        libmpv_profile: LibmpvProfile,
        event_tx: Option<Sender<BackendEvent>>,
        preferences: PlayerPreferences,
    ) -> Self {
        let (tx, rx) = mpsc::channel();
        let snapshot = Arc::new(Mutex::new(PlayerSnapshot::default()));
        let shutdown_requested = Arc::new(AtomicBool::new(false));
        let controller_snapshot = snapshot.clone();
        let controller_shutdown_requested = shutdown_requested.clone();
        let controller_tx = tx.clone();
        #[cfg(target_os = "linux")]
        let (overlay_shared, overlay_tx) = {
            let shared = Arc::new(session::overlay::OverlayShared::default());
            let overlay_tx = (runtime_kind == MpvRuntimeKind::Library).then(|| {
                session::overlay::spawn_overlay_worker(
                    Arc::clone(&shared),
                    tx.clone(),
                    Arc::clone(&shutdown_requested),
                )
            });
            (shared, overlay_tx)
        };
        #[cfg(target_os = "linux")]
        let host_window_handle = Arc::new(Mutex::new(None));
        #[cfg(target_os = "linux")]
        let controller_host_window_handle = Arc::clone(&host_window_handle);
        crate::app::threads::spawn_named("mpv-controller", move || {
            let state = ControllerState::new(
                controller_tx,
                rx,
                controller_snapshot,
                event_tx,
                controller_shutdown_requested,
                preferences,
                RuntimeSelection {
                    kind: runtime_kind,
                    libmpv_profile,
                },
            );
            #[cfg(target_os = "linux")]
            let state = ControllerState {
                host_window_handle: controller_host_window_handle,
                overlay_shared,
                ..state
            };
            state.run()
        });
        Self {
            tx,
            #[cfg(target_os = "linux")]
            overlay_tx,
            #[cfg(target_os = "linux")]
            host_window_handle,
            snapshot,
            shutdown_requested,
        }
    }

    pub fn warm(&self, mpv_path: impl Into<String>, fullscreen: FullscreenBehavior) {
        let _ = self.tx.send(ControllerMessage::Warm {
            mpv_path: mpv_path.into(),
            fullscreen,
        });
    }

    pub fn native_window(&self, timeout: Duration) -> Option<NativeWindowHandle> {
        #[cfg(target_os = "linux")]
        if let Some(handle) = *self
            .host_window_handle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
        {
            return Some(handle);
        }
        let (reply, response) = mpsc::channel();
        self.tx
            .send(ControllerMessage::NativeWindow { reply })
            .ok()?;
        response.recv_timeout(timeout).ok().flatten()
    }

    #[cfg(target_os = "linux")]
    pub fn wayland_ui(&self, timeout: Duration) -> Option<crate::players::mpv::WaylandUiHandle> {
        let (reply, response) = mpsc::channel();
        self.tx.send(ControllerMessage::WaylandUi { reply }).ok()?;
        response.recv_timeout(timeout).ok().flatten()
    }

    #[cfg(target_os = "linux")]
    pub fn submit_overlay(
        &self,
        frame: crate::playback::NativeOverlayFrame,
    ) -> Result<crate::playback::NativeOverlayReply, String> {
        let (reply, response) = mpsc::channel();
        if let Some(overlay_tx) = &self.overlay_tx {
            overlay_tx
                .send(session::overlay::OverlayJob { frame, reply })
                .map_err(|_| "native UI renderer has stopped".to_string())?;
        } else {
            self.tx
                .send(ControllerMessage::PresentOverlay { frame, reply })
                .map_err(|_| "native UI renderer has stopped".to_string())?;
        }
        Ok(response)
    }

    pub fn load(
        &self,
        mpv_path: impl Into<String>,
        fullscreen: FullscreenBehavior,
        launch: PlaybackRequest,
    ) {
        let _ = self.tx.send(ControllerMessage::Load {
            mpv_path: mpv_path.into(),
            fullscreen,
            launch: Box::new(launch),
        });
    }

    pub fn control(&self, command: PlayerCommand) {
        let _ = self.tx.send(ControllerMessage::Control(command));
    }

    pub fn stop_and_wait(&self, timeout: Duration) -> bool {
        let (ack, ack_rx) = mpsc::channel();
        if self
            .tx
            .send(ControllerMessage::Stop { ack, timeout })
            .is_err()
        {
            return false;
        }
        ack_rx.recv_timeout(timeout).is_ok()
    }

    pub fn set_preferences(&self, preferences: PlayerPreferences) {
        let _ = self.tx.send(ControllerMessage::Preferences(preferences));
    }

    pub fn snapshot(&self) -> PlayerSnapshot {
        self.snapshot
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn release_external_runtime(&self) {
        let (ack, ack_rx) = mpsc::channel();
        if self
            .tx
            .send(ControllerMessage::ReleaseExternal { ack })
            .is_err()
        {
            return;
        }
        if ack_rx.recv_timeout(Duration::from_secs(10)).is_err() {
            tracing::warn!(target: "mpv.ipc", "timed out waiting for external mpv runtime release");
        }
    }

    pub fn shutdown(&self) {
        self.shutdown_requested.store(true, Ordering::SeqCst);
        let (ack, ack_rx) = mpsc::channel();
        if self.tx.send(ControllerMessage::Shutdown { ack }).is_err() {
            return;
        }
        if ack_rx
            .recv_timeout(CONTROLLER_SHUTDOWN_ACK_TIMEOUT)
            .is_err()
        {
            tracing::warn!(target: "mpv.ipc", "timed out waiting for mpv controller shutdown acknowledgement");
        }
    }
}

impl ControllerState {
    fn new(
        tx: Sender<ControllerMessage>,
        rx: Receiver<ControllerMessage>,
        snapshot: Arc<Mutex<PlayerSnapshot>>,
        event_tx: Option<Sender<BackendEvent>>,
        shutdown_requested: Arc<AtomicBool>,
        preferences: PlayerPreferences,
        runtime_selection: RuntimeSelection,
    ) -> Self {
        Self {
            tx,
            rx,
            snapshot,
            runtime_kind: runtime_selection.kind,
            libmpv_profile: runtime_selection.libmpv_profile,
            runtime: None,
            #[cfg(target_os = "linux")]
            host_window: None,
            #[cfg(target_os = "linux")]
            host_window_handle: Arc::new(Mutex::new(None)),
            #[cfg(target_os = "linux")]
            overlay_shared: Arc::new(session::overlay::OverlayShared::default()),
            #[cfg(target_os = "linux")]
            helper_restarts: crate::players::mpv::runtime::helper::HelperRestartBudget::default(),
            configured_mpv: None,
            current_mpv_path: None,
            ipc: IpcSession::default(),
            pending_external_subtitle_url: None,
            phase: PlaybackPhase::Idle,
            playback_identity: None,
            startup_seek: None,
            playback_restarted: false,
            #[cfg(target_os = "linux")]
            fullscreen_gate: FullscreenGate::default(),
            mpv_playback_active: false,
            playback_runtime_ticks: None,
            last_state: ReportingState {
                volume: Some(100),
                ..Default::default()
            },
            playback_tracks: Vec::new(),
            playback_diagnostics: PlaybackDiagnostics::default(),
            last_diagnostics_publish: None,
            last_diagnostics_poll: None,
            last_position_publish: None,
            last_published_position_ticks: 0,
            last_housekeeping_at: Instant::now(),
            last_position_log_bucket: None,
            skip_segments: Vec::new(),
            segment_skip_state: SegmentSkipState::default(),
            chapter_markers: ChapterMarkers::default(),
            seek_started_at_ticks: None,
            segment_skip_config: preferences.segment_skip,
            mark_watched_next: preferences.mark_watched_next,
            subtitle_appearance: preferences.subtitles,
            audio_passthrough: preferences.audio_passthrough,
            sdr_to_hdr: sdr_to_hdr::SdrToHdr::new(preferences.sdr_to_hdr),
            recent_loads: VecDeque::new(),
            next_playback_handoff_until: None,
            replacement_end_file_pending: false,
            tracked_entry: None,
            started_entry: None,
            pending_raise_pulse_reset_at: None,
            last_session_poll: Instant::now(),
            event_tx,
            shutdown_requested,
        }
    }

    fn apply_preferences(&mut self, preferences: PlayerPreferences) {
        if preferences.segment_skip != self.segment_skip_config {
            let config = preferences.segment_skip;
            tracing::debug!(target: "playback", ?config, "updated segment skip settings");
            self.segment_skip_config = config;
            self.segment_skip_state.cancel_pending();
            if config.all_hidden() {
                self.clear_skip_segment_state();
            } else {
                self.update_skip_segment_state(self.last_state.position_ticks);
            }
            self.refresh_chapter_markers();
            if self.mpv_playback_active {
                self.publish_snapshot();
            }
        }
        let writer_alive = self
            .ipc
            .worker
            .as_ref()
            .is_some_and(IpcWorker::is_writer_alive);
        if preferences.subtitles != self.subtitle_appearance {
            self.subtitle_appearance = preferences.subtitles;
            if writer_alive {
                self.apply_subtitle_appearance();
            }
        }
        if preferences.audio_passthrough != self.audio_passthrough {
            self.audio_passthrough = preferences.audio_passthrough;
            if writer_alive {
                self.apply_audio_passthrough();
            }
        }
        if preferences.sdr_to_hdr != self.sdr_to_hdr.enabled {
            self.sdr_to_hdr.enabled = preferences.sdr_to_hdr;
            if writer_alive {
                self.refresh_sdr_to_hdr();
            }
        }
        if preferences.mark_watched_next != self.mark_watched_next {
            self.mark_watched_next = preferences.mark_watched_next;
            if writer_alive {
                tracing::debug!(target: "mpv.ipc", "refreshing live mpv input bindings");
                self.install_input_bindings();
            } else {
                tracing::debug!(target: "mpv.ipc", "kept mpv input bindings for the next player start");
            }
        }
    }

    fn run(mut self) {
        tracing::debug!(target: "playback", "mpv controller thread started");
        loop {
            let mut from_mpv_event = false;
            match self.rx.recv_timeout(self.next_loop_timeout()) {
                Ok(ControllerMessage::Warm {
                    mpv_path,
                    fullscreen,
                }) => {
                    tracing::debug!(target: "playback", "received mpv warm request");
                    self.warm(&mpv_path, fullscreen);
                }
                Ok(ControllerMessage::NativeWindow { reply }) => {
                    let _ = reply.send(self.native_window_handle());
                }
                #[cfg(target_os = "linux")]
                Ok(ControllerMessage::WaylandUi { reply }) => {
                    let _ = reply.send(self.wayland_ui_handle());
                }
                #[cfg(target_os = "linux")]
                Ok(ControllerMessage::PresentOverlay { frame, reply }) => {
                    let _ = reply.send(self.present_overlay(frame));
                }
                #[cfg(target_os = "linux")]
                Ok(ControllerMessage::RecoverOverlay {
                    generation,
                    frame,
                    reason,
                    reply,
                }) => {
                    let _ = reply.send(self.recover_overlay(generation, frame, reason));
                }
                #[cfg(target_os = "linux")]
                Ok(ControllerMessage::OverlayExposedVideo) => {
                    self.finish_library_fullscreen(true);
                }
                Ok(ControllerMessage::Load {
                    mpv_path,
                    fullscreen,
                    launch,
                }) => {
                    tracing::debug!(target: "playback", "received playback load request");
                    self.load(&mpv_path, fullscreen, *launch);
                }
                Ok(ControllerMessage::Control(command)) => {
                    tracing::debug!(target: "playback", ?command, "received playback control request");
                    self.control(&command);
                }
                Ok(ControllerMessage::Stop { ack, timeout }) => {
                    tracing::debug!(target: "playback", "received synchronous playback stop request");
                    self.stop_sync(&ack, timeout);
                }
                Ok(ControllerMessage::Preferences(preferences)) => {
                    self.apply_preferences(preferences);
                }
                Ok(ControllerMessage::MediaSegmentsFetched {
                    playback_id,
                    result,
                }) => self.handle_media_segments_fetched(playback_id, result),
                Ok(ControllerMessage::MpvEvent { session_id, event }) => {
                    from_mpv_event = true;
                    self.handle_session_event(session_id, event.as_ref());
                }
                Ok(ControllerMessage::MpvEventsDisconnected { session_id }) => {
                    self.handle_event_stream_disconnected(session_id);
                }
                Ok(ControllerMessage::ReleaseExternal { ack }) => {
                    tracing::debug!(target: "playback", "received external mpv release request");
                    self.release_external_runtime();
                    let _ = ack.send(());
                }
                Ok(ControllerMessage::Shutdown { ack }) => {
                    tracing::debug!(target: "playback", "received playback shutdown request");
                    self.shutdown();
                    let _ = ack.send(());
                    return;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    tracing::debug!(target: "playback", "controller channel disconnected");
                    self.shutdown();
                    return;
                }
            }

            self.run_housekeeping(from_mpv_event);
        }
    }

    fn control(&mut self, command: &PlayerCommand) {
        #[cfg(target_os = "linux")]
        if matches!(
            command,
            PlayerCommand::Stop | PlayerCommand::ToggleFullscreen
        ) {
            self.set_fullscreen_gate_pending(false);
        }
        if matches!(command, PlayerCommand::MarkWatchedAndPlayNext) {
            self.mark_watched_and_play_next();
            return;
        }
        #[cfg(target_os = "linux")]
        if matches!(command, PlayerCommand::ToggleFullscreen) && self.toggle_library_fullscreen() {
            return;
        }

        if self.handle_prompt_skip_control(command) {
            self.cancel_startup_seek("user seek skipped segment");
            return;
        }

        let Some(command_json) = control_command(command) else {
            tracing::debug!(target: "mpv.ipc", ?command, "ignored invalid mpv control command");
            return;
        };

        if !self.ensure_configured_mpv_running("player control preflight") {
            tracing::warn!(target: "mpv.ipc", ?command, "cannot send mpv control command because no session is available");
            return;
        }
        if matches!(command, PlayerCommand::Stop) {
            self.set_fullscreen(FullscreenBehavior::Windowed);
        }
        if let Err(error) = self.send_mpv_command(command_json) {
            tracing::warn!(target: "mpv.ipc", ?command, "failed to send mpv control command: {error}");
            if error.is_transport() {
                self.handle_mpv_session_lost("mpv control command transport failed");
            }
            return;
        }
        if matches!(command, PlayerCommand::SeekMilliseconds(_)) {
            self.cancel_startup_seek("user requested seek");
        }
        if matches!(command, PlayerCommand::Stop) && self.phase.pending().is_some() {
            self.replacement_end_file_pending = false;
            self.next_playback_handoff_until = None;
            self.finish_active(Some(StopReason::Stop));
        }
    }

    fn cancel_startup_seek(&mut self, reason: &'static str) {
        if self.startup_seek.take().is_some() {
            tracing::debug!(target: "playback", reason, "cancelled pending mpv startup seek");
            self.load_pending_external_subtitle();
        }
    }

    fn kick_start_playback(&mut self, launch: &PlaybackRequest) {
        if let Some(position_ms) = launch
            .start_seconds()
            .map(|seconds| seconds * 1000.0)
            .filter(|position_ms| position_ms.is_finite() && *position_ms > 0.0)
        {
            tracing::debug!(
                target: "playback",
                position_ms,
                delay_ms = STARTUP_SEEK_DELAY.as_millis(),
                "queued mpv startup seek after file load"
            );
            self.startup_seek = Some(StartupSeek {
                position_ms,
                due_at: Instant::now() + STARTUP_SEEK_DELAY,
                sent_at: None,
                awaiting_seek_event: false,
            });
            return;
        }

        self.startup_seek = None;
    }

    fn maybe_send_startup_seek(&mut self) {
        let Some(startup_seek) = self.startup_seek else {
            return;
        };
        let now = Instant::now();
        if now < startup_seek.due_at {
            return;
        }

        tracing::debug!(
            target: "playback",
            position_ms = startup_seek.position_ms,
            retry = startup_seek.sent_at.is_some(),
            "sending delayed mpv startup seek"
        );
        if let Some(command) =
            control_command(&PlayerCommand::SeekMilliseconds(startup_seek.position_ms))
        {
            match self.send_mpv_command(command) {
                Ok(()) => {
                    #[cfg(target_os = "linux")]
                    {
                        self.fullscreen_gate.video_ready = false;
                        self.fullscreen_gate.waiting_seek_event = true;
                    }
                    self.playback_restarted = false;
                    self.seek_started_at_ticks = None;
                    if let Some(startup_seek) = &mut self.startup_seek {
                        startup_seek.sent_at = Some(now);
                        startup_seek.due_at = now + STARTUP_SEEK_RETRY_DELAY;
                        startup_seek.awaiting_seek_event = true;
                    }
                }
                Err(IpcCommandFailure::Rejected(error)) => {
                    tracing::warn!(target: "mpv.ipc", "mpv rejected startup seek; retrying after file settles: {error}");
                    if let Some(startup_seek) = &mut self.startup_seek {
                        startup_seek.due_at = now + STARTUP_SEEK_RETRY_DELAY;
                    }
                }
                Err(error) => {
                    tracing::warn!(target: "mpv.ipc", "failed to send mpv startup seek command: {error}");
                    self.handle_mpv_session_lost("mpv startup seek transport failed");
                }
            }
        }
    }

    fn load(&mut self, mpv_path: &str, fullscreen: FullscreenBehavior, launch: PlaybackRequest) {
        self.remember_configured_mpv(mpv_path, fullscreen);
        let key = launch.dedupe_key();
        let identity = PlaybackIdentity::from_launch(launch.load_id, &launch);
        tracing::debug!(
            target: "playback",
            playback_id = identity.playback_id,
            dedupe_key = %key,
            launch = %logger::launch_summary(&launch),
            "handling playback load"
        );
        if self.is_duplicate(&key) {
            tracing::debug!(
                target: "playback",
                dedupe_key = %key,
                "ignored duplicate playback load"
            );
            return;
        }
        if !self.make_way_for_load(&key, launch.load_id) {
            return;
        }

        if !self.ensure_mpv_for_load(mpv_path, fullscreen) {
            tracing::warn!(
                target: "playback",
                mpv_path = %mpv_path,
                "cannot load playback because mpv is unavailable"
            );
            self.report_playback_failure(
                launch.load_id,
                PlaybackErrorCode::PlayerUnavailable,
                None,
            );
            return;
        };
        let audio = launch.content.is_audio();
        if audio {
            self.leave_video_fullscreen();
        } else {
            self.apply_external_default_fullscreen(fullscreen);
        }

        let reporter = PlaybackReporter::from_launch(&launch);
        self.startup_seek = None;
        self.reset_chapter_markers();
        let previous_stopped = self.take_replaced_playback_stop();
        let replacing_active_file = previous_stopped.is_some();

        match self.send_loadfile_with_reconnect(mpv_path, fullscreen, &launch) {
            Ok(entry) => {
                self.ipc.pending_stop = false;
                self.tracked_entry = entry;
                tracing::info!(
                    target: "playback",
                    item_id = %launch.item_id.as_deref().unwrap_or("unknown"),
                    url = %logger::redact_url_secrets(&launch.media_url),
                    "loaded Jellyfin stream in mpv"
                );
                self.recent_loads.push_back(RecentLoad {
                    key: key.clone(),
                    seen_at: Instant::now(),
                });
                self.clear_skip_segment_state();
                self.mpv_playback_active = true;
                self.playback_identity = Some(identity.clone());
                let playback_id = identity.playback_id;
                let pending_launch = launch.clone();
                self.phase = PlaybackPhase::loading(PendingPlayback {
                    key,
                    identity,
                    launch,
                    reporter,
                    requested_at: Instant::now(),
                });
                self.replacement_end_file_pending = replacing_active_file;
                if !audio {
                    self.fetch_media_segments(playback_id, pending_launch);
                }
                self.prepare_pending_playback_state();
                #[cfg(not(windows))]
                if !audio {
                    self.schedule_mpv_raise("loadfile accepted");
                }
                self.publish_snapshot();
                self.notify_replaced_stop(previous_stopped);
            }
            Err(IpcCommandFailure::Rejected(error)) => {
                tracing::warn!(target: "mpv.ipc", "mpv rejected loadfile command: {error}");
                self.notify_replaced_stop(previous_stopped);
                self.handle_rejected_loadfile(replacing_active_file, identity, &error.to_string());
            }
            Err(error) => {
                tracing::warn!(target: "mpv.ipc", "failed to send mpv loadfile command after reconnect attempt: {error}");
                self.mpv_playback_active = false;
                self.ipc.pending_stop = true;
                self.notify_replaced_stop(previous_stopped);
                self.report_refused_load(launch.load_id, &error.to_string());
                self.handle_mpv_session_lost("loadfile transport failed");
            }
        }
    }

    fn notify_replaced_stop(&self, previous: Option<PlayerSnapshot>) {
        if let Some(previous) = previous {
            self.notify_playback_stopped(previous);
        }
    }

    fn take_replaced_playback_stop(&mut self) -> Option<PlayerSnapshot> {
        let replacing_active_file = self.mpv_playback_active || self.phase.active().is_some();
        if let Some(active) = self.phase.take_active() {
            tracing::info!(
                target: "playback",
                state = %self.last_state,
                "stopping previous active playback before loading replacement"
            );
            active.reporter.report_stopped(&self.last_state, false);
            self.playback_runtime_ticks = None;
            return Some(self.snapshot_for_identity(
                false,
                Some(StopReason::Stop),
                Some(&active.identity),
            ));
        }
        if replacing_active_file {
            self.playback_runtime_ticks = None;
            return Some(self.snapshot_for_identity(
                false,
                Some(StopReason::Stop),
                self.current_identity(),
            ));
        }
        None
    }

    fn make_way_for_load(&mut self, key: &str, load_id: i64) -> bool {
        let Some(pending) = self.phase.pending() else {
            return true;
        };
        if self.tracked_entry.is_none() {
            tracing::debug!(
                target: "playback",
                pending_dedupe_key = %pending.key,
                incoming_dedupe_key = %key,
                "refused playback load while another load is pending"
            );
            self.report_playback_failure(load_id, PlaybackErrorCode::PlayerBusy, None);
            return false;
        }
        tracing::info!(
            target: "playback",
            pending_dedupe_key = %pending.key,
            incoming_dedupe_key = %key,
            "replacing the pending playback load"
        );
        self.phase.take_pending();
        true
    }
}
