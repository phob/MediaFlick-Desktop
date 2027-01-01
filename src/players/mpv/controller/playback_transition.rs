use std::time::{Duration, Instant};

use serde_json::json;

use crate::app::logger;
use crate::playback::{
    PlaybackErrorCode, PlayerChapter, StopReason, seconds_to_ticks, ticks_to_milliseconds,
};
use crate::players::mpv::commands::next_request_id;

use super::{
    ActivePlayback, BackendEvent, ChapterMarkers, ControllerState, NEXT_PLAYBACK_HANDOFF_TIMEOUT,
    PlaybackIdentity, PlaybackPhase, PlayerSnapshot,
};

const DIAGNOSTICS_POLL_PROPERTIES: &[&str] = &[
    "estimated-vf-fps",
    "frame-drop-count",
    "decoder-frame-drop-count",
    "mistimed-frame-count",
    "vsync-jitter",
    "avsync",
];
const DIAGNOSTICS_POLL_INTERVAL: Duration = Duration::from_secs(2);
const HOUSEKEEPING_INTERVAL: Duration = Duration::from_millis(50);

impl ChapterMarkers {
    pub(super) fn refresh_parsed(&mut self) {
        self.parsed = self
            .last_sent
            .as_deref()
            .or(self.original.as_deref())
            .unwrap_or_default()
            .iter()
            .filter_map(|chapter| {
                let start_ms = chapter.get("time")?.as_f64()? * 1000.0;
                let title = chapter
                    .get("title")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("Chapter")
                    .trim();
                Some(PlayerChapter {
                    title: if title.is_empty() {
                        "Chapter".to_string()
                    } else {
                        title.to_string()
                    },
                    start_ms,
                })
            })
            .collect();
    }
}

impl ControllerState {
    fn should_suppress_stop_during_next_playback_handoff(&mut self) -> bool {
        if self.phase.pending().is_none() {
            return false;
        }
        let Some(deadline) = self.next_playback_handoff_until else {
            return false;
        };
        if Instant::now() <= deadline {
            return true;
        }
        self.next_playback_handoff_until = None;
        false
    }

    pub(super) fn arm_next_playback_handoff(&mut self, reason: StopReason) {
        self.next_playback_handoff_until = Some(Instant::now() + NEXT_PLAYBACK_HANDOFF_TIMEOUT);
        tracing::debug!(
            target: "mpv.ipc",
            reason = reason.as_str(),
            "keeping mpv alive for next playback handoff"
        );
    }

    pub(super) fn publish_snapshot(&self) -> PlayerSnapshot {
        let snapshot = self.publish_snapshot_with_stop_reason(None);
        if let Some(tx) = &self.event_tx {
            let _ = tx.send(BackendEvent::StateChanged(snapshot.clone()));
        }
        snapshot
    }

    pub(super) fn publish_snapshot_with_stop_reason(
        &self,
        stop_reason: Option<StopReason>,
    ) -> PlayerSnapshot {
        self.publish_snapshot_for_identity(stop_reason, self.current_identity())
    }

    pub(super) fn publish_snapshot_for_identity(
        &self,
        stop_reason: Option<StopReason>,
        identity: Option<&PlaybackIdentity>,
    ) -> PlayerSnapshot {
        let active = self.mpv_playback_active || !self.phase.is_idle();
        let snapshot = self.snapshot_for_identity(active, stop_reason, identity);
        if let Ok(mut target) = self.snapshot.lock() {
            *target = snapshot.clone();
        }
        snapshot
    }

    pub(super) fn snapshot_for_identity(
        &self,
        active: bool,
        stop_reason: Option<StopReason>,
        identity: Option<&PlaybackIdentity>,
    ) -> PlayerSnapshot {
        PlayerSnapshot {
            now_playing: None,
            active,
            playback_id: identity.map(|identity| identity.playback_id),
            item_id: identity.and_then(|identity| identity.item_id.clone()),
            media_source_id: identity.and_then(|identity| identity.media_source_id.clone()),
            play_session_id: identity.and_then(|identity| identity.play_session_id.clone()),
            play_method: identity.and_then(|identity| identity.play_method.clone()),
            position_ms: ticks_to_milliseconds(self.last_state.position_ticks.max(0)),
            duration_ms: self
                .last_state
                .duration_ticks
                .filter(|ticks| *ticks > 0)
                .map(ticks_to_milliseconds),
            paused: self.last_state.pause,
            volume: self.last_state.volume,
            mute: self.last_state.mute,
            tracks: self.playback_tracks.clone(),
            chapters: self.playback_chapters(),
            skip_segments: self.shown_skip_segments(),
            diagnostics: self.playback_diagnostics.clone(),
            stop_reason,
        }
    }

    fn playback_chapters(&self) -> Vec<PlayerChapter> {
        self.chapter_markers.parsed.clone()
    }

    pub(super) fn next_loop_timeout(&self) -> Duration {
        let now = Instant::now();
        let active = self.mpv_playback_active || !self.phase.is_idle();
        let mut timeout = if active {
            #[cfg(target_os = "linux")]
            {
                if self.host_window.is_some() {
                    HOUSEKEEPING_INTERVAL
                } else {
                    Duration::from_millis(200)
                }
            }
            #[cfg(not(target_os = "linux"))]
            {
                Duration::from_millis(200)
            }
        } else {
            Duration::from_millis(200)
        };
        for deadline in [
            self.startup_seek.map(|seek| seek.due_at),
            self.chapter_markers.next_attempt_at,
            self.pending_raise_pulse_reset_at,
        ]
        .into_iter()
        .flatten()
        {
            timeout = timeout.min(deadline.saturating_duration_since(now));
        }
        timeout
    }

    pub(super) fn run_housekeeping(&mut self, from_mpv_event: bool) {
        self.maybe_send_startup_seek();
        #[cfg(target_os = "linux")]
        self.maybe_finish_library_fullscreen();
        self.maybe_apply_chapter_markers();
        self.maybe_update_auto_skip_countdown();
        self.maybe_report_progress();
        if !from_mpv_event || self.last_housekeeping_at.elapsed() >= HOUSEKEEPING_INTERVAL {
            self.last_housekeeping_at = Instant::now();
            #[cfg(target_os = "linux")]
            self.poll_host_window_events();
            self.poll_runtime();
            self.maybe_poll_mpv_session();
            self.maybe_finish_mpv_raise();
            self.maybe_poll_diagnostics();
            self.maybe_verify_rtx();
            self.prune_recent_loads();
        }
    }

    pub(super) fn can_poll_video(&self) -> bool {
        self.mpv_playback_active
            && self.phase.pending().is_none()
            && self.startup_seek.is_none()
            && !self.playing_audio()
            && self.ipc.worker.is_some()
    }

    fn maybe_poll_diagnostics(&mut self) {
        if !self.can_poll_video() {
            return;
        }
        if self
            .last_diagnostics_poll
            .is_some_and(|last| last.elapsed() < DIAGNOSTICS_POLL_INTERVAL)
        {
            return;
        }
        self.last_diagnostics_poll = Some(Instant::now());
        let commands: Vec<serde_json::Value> = DIAGNOSTICS_POLL_PROPERTIES
            .iter()
            .map(|property| {
                json!({
                    "command": ["get_property", property],
                    "request_id": next_request_id(),
                })
            })
            .collect();
        let Ok(replies) = self.send_mpv_batch(commands) else {
            return;
        };
        let mut updated = false;
        for (property, reply) in DIAGNOSTICS_POLL_PROPERTIES.iter().zip(replies) {
            if let Ok(value) = reply
                && self
                    .update_diagnostics_property(Some(property), Some(&value))
                    .is_some()
            {
                updated = true;
            }
        }
        if updated {
            self.last_diagnostics_publish = Some(Instant::now());
            self.publish_snapshot();
        }
    }

    pub(super) fn current_identity(&self) -> Option<&PlaybackIdentity> {
        self.phase
            .pending()
            .map(|pending| &pending.identity)
            .or_else(|| self.phase.active().map(|active| &active.identity))
            .or(self.playback_identity.as_ref())
    }

    pub(super) fn notify_playback_stopped(&self, snapshot: PlayerSnapshot) {
        tracing::debug!(
            target: "playback",
            playback_id = ?snapshot.playback_id,
            item_id = %snapshot.item_id.as_deref().unwrap_or("unknown"),
            media_source_id = %snapshot.media_source_id.as_deref().unwrap_or("unknown"),
            play_session_id = %snapshot.play_session_id.as_deref().unwrap_or("unknown"),
            stop_reason = snapshot.stop_reason.map_or("unknown", StopReason::as_str),
            "notifying WebUI that mpv playback stopped"
        );
        if let Some(tx) = &self.event_tx {
            let _ = tx.send(BackendEvent::Stopped(snapshot));
        }
    }

    pub(super) fn prepare_pending_playback_state(&mut self) {
        #[cfg(target_os = "linux")]
        {
            self.set_fullscreen_gate_pending(false);
            self.fullscreen_gate.video_ready = false;
            self.fullscreen_gate.waiting_seek_event = false;
        }
        self.playback_restarted = false;
        let Some(pending) = self.phase.pending() else {
            tracing::debug!(target: "playback", "no pending playback state to prepare");
            return;
        };
        self.last_state.position_ticks = pending
            .launch
            .start_seconds()
            .and_then(seconds_to_ticks)
            .unwrap_or_default();
        self.last_state.duration_ticks = pending.launch.runtime_ticks.filter(|ticks| *ticks > 0);
        self.last_state.eof_reached = false;
        self.playback_tracks.clear();
        let current_vo = self.playback_diagnostics.current_vo.take();
        let gpu_context = self.playback_diagnostics.gpu_context.take();
        self.playback_diagnostics = Default::default();
        self.playback_diagnostics.current_vo = current_vo;
        self.playback_diagnostics.gpu_context = gpu_context;
        self.last_diagnostics_publish = None;
        self.last_diagnostics_poll = None;
        self.last_position_publish = None;
        self.last_published_position_ticks = self.last_state.position_ticks;
        self.last_position_log_bucket = None;
    }

    pub(super) fn subtitle_appearance_commands(&self) -> Vec<serde_json::Value> {
        if self.runtime_kind != crate::players::mpv::runtime::MpvRuntimeKind::Library {
            return Vec::new();
        }
        let appearance = self.subtitle_appearance;
        [
            ("sub-scale", json!(f64::from(appearance.size) / 100.0)),
            ("sub-border-size", json!(appearance.outline)),
            (
                "sub-back-color",
                json!(format!(
                    "#{}000000",
                    format_args!("{:02X}", u16::from(appearance.background) * 255 / 100)
                )),
            ),
            (
                "sub-border-style",
                json!(if appearance.background > 0 {
                    "background-box"
                } else {
                    "outline-and-shadow"
                }),
            ),
            ("sub-pos", json!(appearance.position)),
        ]
        .into_iter()
        .map(|(property, value)| {
            json!({
                "command": ["set_property", property, value],
                "request_id": next_request_id(),
            })
        })
        .collect()
    }

    pub(super) fn audio_passthrough_command(&self) -> Option<serde_json::Value> {
        if self.runtime_kind != crate::players::mpv::runtime::MpvRuntimeKind::Library {
            return None;
        }
        let codecs = if self.audio_passthrough {
            "ac3,eac3,dts,dts-hd,truehd"
        } else {
            ""
        };
        Some(json!({
            "command": ["set_property", "audio-spdif", codecs],
            "request_id": next_request_id(),
        }))
    }

    pub(super) fn apply_subtitle_appearance(&self) {
        let commands = self.subtitle_appearance_commands();
        if commands.is_empty() {
            return;
        }
        match self.send_mpv_batch(commands) {
            Ok(results) => {
                for result in results {
                    if let Err(error) = result {
                        tracing::warn!(target: "playback", ?error, "could not apply subtitle appearance");
                    }
                }
            }
            Err(error) => {
                tracing::warn!(target: "playback", ?error, "could not apply subtitle appearance");
            }
        }
    }

    pub(super) fn apply_audio_passthrough(&self) {
        let Some(command) = self.audio_passthrough_command() else {
            return;
        };
        if let Err(error) = self.send_mpv_command(command) {
            tracing::warn!(target: "playback", ?error, "could not apply audio-spdif passthrough setting");
        }
    }

    pub(super) fn apply_post_connect_setup(&self) {
        let mut commands = self.input_binding_commands();
        commands.extend(self.subtitle_appearance_commands());
        if let Some(passthrough) = self.audio_passthrough_command() {
            commands.push(passthrough);
        }
        match self.send_mpv_batch(commands) {
            Ok(results) => {
                for result in results {
                    if let Err(error) = result {
                        tracing::warn!(target: "mpv.ipc", "post-connect mpv setup command rejected: {error}");
                    }
                }
            }
            Err(error) => {
                tracing::warn!(target: "mpv.ipc", "failed to apply post-connect mpv setup batch: {error}");
            }
        }
    }

    pub(super) fn activate_pending(&mut self) {
        let Some(pending) = self.phase.take_pending() else {
            tracing::debug!(target: "playback", "mpv reported file-loaded without pending playback");
            return;
        };
        tracing::info!(
            target: "playback",
            playback_id = pending.identity.playback_id,
            dedupe_key = %pending.key,
            launch = %logger::launch_summary(&pending.launch),
            state = %self.last_state,
            "activating pending playback"
        );
        self.last_state.position_ticks = pending
            .launch
            .start_seconds()
            .and_then(seconds_to_ticks)
            .unwrap_or_default();
        self.last_state.duration_ticks = None;
        self.last_state.eof_reached = false;
        self.last_position_publish = None;
        self.last_published_position_ticks = self.last_state.position_ticks;
        self.last_diagnostics_poll = Some(Instant::now());
        self.last_position_log_bucket = None;
        self.playback_restarted = false;
        self.seek_started_at_ticks = None;
        let launch = pending.launch.clone();
        let identity = pending.identity.clone();
        let playback_id = identity.playback_id;
        self.playback_identity = Some(identity.clone());
        self.playback_runtime_ticks = launch.runtime_ticks.filter(|ticks| *ticks > 0);
        if let Some(reporter) = pending.reporter {
            reporter.report_start(&self.last_state);
            self.phase = PlaybackPhase::playing(ActivePlayback {
                identity,
                reporter,
                runtime_ticks: launch.runtime_ticks.filter(|ticks| *ticks > 0),
                last_progress_sent: Instant::now(),
                last_pause: self.last_state.pause,
            });
        } else {
            tracing::debug!(
                target: "jellyfin.playstate",
                "activated playback without Jellyfin reporter"
            );
        }
        self.mpv_playback_active = true;
        self.next_playback_handoff_until = None;
        self.replacement_end_file_pending = false;
        if let Some(tx) = &self.event_tx {
            let _ = tx.send(BackendEvent::Started { playback_id });
        }
        if !launch.content.is_audio() {
            self.schedule_mpv_raise("file-loaded");
            self.apply_library_default_fullscreen();
        }
        self.stage_external_subtitle(&launch);
        self.kick_start_playback(&launch);
        if self.startup_seek.is_none() {
            self.load_pending_external_subtitle();
        }
        if !launch.content.is_audio() {
            self.seed_chapter_list_if_missing();
        }
        self.publish_snapshot();
    }

    pub(super) fn mark_watched_and_play_next(&mut self) {
        if self.phase.is_idle() && !self.mpv_playback_active {
            tracing::debug!(target: "playback", "ignored mark-watched-next because playback is idle");
            return;
        }
        if self.phase.pending().is_some() {
            tracing::debug!(target: "playback", "ignored mark-watched-next while a load is pending");
            return;
        }

        let duration_ticks = self
            .last_state
            .duration_ticks
            .filter(|ticks| *ticks > 0)
            .or(self.playback_runtime_ticks)
            .or_else(|| self.phase.active().and_then(|active| active.runtime_ticks))
            .or_else(|| {
                self.phase
                    .pending()
                    .and_then(|pending| pending.launch.runtime_ticks.filter(|ticks| *ticks > 0))
            });
        if let Some(duration_ticks) = duration_ticks {
            self.last_state.duration_ticks = Some(duration_ticks);
            self.last_state.position_ticks = duration_ticks;
        } else {
            tracing::warn!(
                target: "playback",
                "mark-watched-next requested before a duration was known; reporting current position"
            );
        }

        tracing::info!(
            target: "playback",
            state = %self.last_state,
            "marking current item watched and requesting next item"
        );
        self.finish_active(Some(StopReason::WatchedNext));
        self.arm_next_playback_handoff(StopReason::WatchedNext);
        self.stop_mpv("marked watched");
    }

    pub(super) fn finish_active(&mut self, reason: Option<StopReason>) {
        tracing::debug!(
            target: "playback",
            reason = reason.map_or("unknown", StopReason::as_str),
            state = %self.last_state,
            "finishing playback"
        );
        let had_mpv_playback = self.mpv_playback_active || !self.phase.is_idle();
        self.startup_seek = None;
        let failed = reason == Some(StopReason::Error);
        if self.should_ignore_pending_end_file_during_playback_handoff(reason) {
            tracing::debug!(
                target: "playback",
                reason = reason.map_or("unknown", StopReason::as_str),
                "ignored old mpv end-file while replacement playback is pending"
            );
            return;
        }
        self.pending_external_subtitle_url = None;
        self.replacement_end_file_pending = false;
        self.tracked_entry = None;
        self.playback_restarted = false;
        self.clear_skip_segment_state();
        if let Some(pending) = self.phase.take_pending() {
            self.next_playback_handoff_until = None;
            if let Some(reporter) = pending.reporter {
                if failed {
                    tracing::warn!(
                        target: "playback",
                        reason = reason.map_or("unknown", StopReason::as_str),
                        "pending playback failed before activation"
                    );
                    reporter.report_stopped(&self.last_state, true);
                } else if reason.is_some_and(StopReason::is_completion) {
                    tracing::info!(
                        target: "playback",
                        reason = reason.map_or("unknown", StopReason::as_str),
                        state = %self.last_state,
                        "reporting pending playback completed before activation"
                    );
                    reporter.report_stopped(&self.last_state, false);
                }
            }
        }

        if reason.is_some_and(StopReason::is_completion)
            && let Some(duration) = self.completion_duration_ticks()
        {
            self.last_state.duration_ticks = Some(duration);
            self.last_state.position_ticks = duration;
        }

        let Some(active) = self.phase.take_active() else {
            self.mpv_playback_active = false;
            self.playback_runtime_ticks = None;
            if had_mpv_playback {
                let snapshot = self.publish_snapshot_with_stop_reason(reason);
                self.notify_playback_stopped(snapshot);
                if reason == Some(StopReason::Eof) {
                    self.arm_next_playback_handoff(StopReason::Eof);
                }
            }
            tracing::trace!(target: "playback", "no active playback to finish");
            return;
        };
        self.mpv_playback_active = false;
        tracing::info!(
            target: "playback",
            failed,
            reason = reason.map_or("unknown", StopReason::as_str),
            state = %self.last_state,
            "reporting active playback stopped"
        );
        active.reporter.report_stopped(&self.last_state, failed);
        self.playback_runtime_ticks = None;
        let snapshot = self.publish_snapshot_with_stop_reason(reason);
        self.notify_playback_stopped(snapshot);
        if reason == Some(StopReason::Eof) {
            self.arm_next_playback_handoff(StopReason::Eof);
        }
    }

    pub(super) fn fail_active(&mut self, code: PlaybackErrorCode, detail: Option<&str>) {
        let failed_load = (self.mpv_playback_active || !self.phase.is_idle())
            .then(|| self.current_identity().map(|identity| identity.playback_id))
            .flatten();
        self.finish_active(Some(StopReason::Error));
        if let Some(load_id) = failed_load {
            self.report_playback_failure(load_id, code, detail);
        }
    }

    fn completion_duration_ticks(&self) -> Option<i64> {
        self.last_state
            .duration_ticks
            .filter(|ticks| *ticks > 0)
            .or(self.playback_runtime_ticks)
            .or_else(|| self.phase.active().and_then(|active| active.runtime_ticks))
            .or_else(|| {
                self.phase
                    .pending()
                    .and_then(|pending| pending.launch.runtime_ticks.filter(|ticks| *ticks > 0))
            })
    }

    fn should_ignore_pending_end_file_during_playback_handoff(
        &mut self,
        reason: Option<StopReason>,
    ) -> bool {
        if self.phase.pending().is_none()
            || !matches!(reason, Some(StopReason::Stop | StopReason::Redirect))
        {
            return false;
        }
        if self.replacement_end_file_pending {
            self.replacement_end_file_pending = false;
            return true;
        }
        self.should_suppress_stop_during_next_playback_handoff()
    }
}
