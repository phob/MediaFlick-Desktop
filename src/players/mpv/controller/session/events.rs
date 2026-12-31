use std::time::{Duration, Instant};

use serde_json::Value;

use crate::app::logger;
use crate::playback::BackendEvent;
use crate::playback::{
    PlaybackErrorCode, PlayerCommand, PlayerTrack, PlayerTrackKind, StopReason, seconds_to_ticks,
    ticks_to_milliseconds,
};
use crate::players::mpv::input::{
    MARK_WATCHED_NEXT_COMMAND, NEXT_TRACK_COMMAND, PREVIOUS_TRACK_COMMAND,
};
use crate::players::mpv::ipc::MpvEvent;

use super::super::{ControllerMessage, ControllerState};

impl ControllerState {
    pub(super) fn start_event_relay(
        &self,
        session_id: u64,
        event_rx: std::sync::mpsc::Receiver<MpvEvent>,
    ) {
        let tx = self.tx.clone();
        crate::app::threads::spawn_named("mpv-event-relay", move || {
            while let Ok(event) = event_rx.recv() {
                if tx
                    .send(ControllerMessage::MpvEvent {
                        session_id,
                        event: Box::new(event),
                    })
                    .is_err()
                {
                    return;
                }
            }
            let _ = tx.send(ControllerMessage::MpvEventsDisconnected { session_id });
        });
    }

    pub(in crate::players::mpv::controller) fn handle_session_event(
        &mut self,
        session_id: u64,
        event: &MpvEvent,
    ) {
        if self.ipc.active_id != Some(session_id) {
            tracing::trace!(target: "mpv.ipc", session_id, "ignored event from stale mpv IPC session");
            return;
        }
        self.handle_event(event);
    }

    pub(in crate::players::mpv::controller) fn handle_event_stream_disconnected(
        &mut self,
        session_id: u64,
    ) {
        if self.ipc.active_id != Some(session_id) {
            return;
        }
        tracing::warn!(target: "mpv.ipc", session_id, "mpv IPC event stream disconnected");
        self.handle_mpv_session_lost("mpv IPC event stream disconnected");
    }

    fn handle_event(&mut self, event: &MpvEvent) {
        if event.is_position_property_change() {
            tracing::trace!(target: "mpv.ipc", event = %event.summary(), "received mpv position event");
        } else {
            tracing::debug!(target: "mpv.ipc", event = %event.summary(), "received mpv event");
        }
        if !event.raw.is_null() {
            tracing::trace!(
                target: "mpv.ipc",
                event = %logger::redacted_json(&event.raw),
                "received raw mpv event"
            );
        }
        match event.name.as_str() {
            "start-file" => self.start_file(event.playlist_entry_id),
            "file-loaded" => {
                if let (Some(tracked), Some(started)) = (self.tracked_entry, self.started_entry)
                    && tracked != started
                {
                    tracing::debug!(target: "playback", tracked, started, "ignored file-loaded of a replaced mpv entry");
                    return;
                }
                self.activate_pending();
            }
            "end-file" => {
                let reason = event.reason.as_deref().and_then(StopReason::parse);
                match (self.tracked_entry, event.playlist_entry_id) {
                    (Some(tracked), Some(ended)) if tracked != ended => {
                        tracing::debug!(target: "playback", tracked, ended, "ignored end-file of a replaced mpv entry");
                    }
                    (Some(_), Some(_)) => {
                        self.replacement_end_file_pending = false;
                        self.next_playback_handoff_until = None;
                        self.end_file(reason, event.file_error.as_deref());
                    }
                    _ => self.end_file(reason, event.file_error.as_deref()),
                }
            }
            "shutdown" => {
                #[cfg(target_os = "linux")]
                if self.runtime_kind == super::super::MpvRuntimeKind::Library {
                    self.recover_crashed_library_helper("mpv emitted shutdown");
                    return;
                }
                self.finish_active(Some(StopReason::Quit));
                self.reset_mpv();
                self.restart_configured_mpv("mpv emitted shutdown");
            }
            "seek" => {
                #[cfg(target_os = "linux")]
                {
                    self.fullscreen_gate.video_ready = false;
                    self.fullscreen_gate.waiting_seek_event = false;
                }
                self.handle_seek_event();
            }
            "playback-restart" => {
                self.sdr_to_hdr.clear_refresh_seek_suppression();
                #[cfg(target_os = "linux")]
                {
                    self.fullscreen_gate.video_ready = true;
                }
                if self.mpv_playback_active && self.phase.pending().is_none() {
                    if !self
                        .startup_seek
                        .as_ref()
                        .is_some_and(|seek| seek.awaiting_seek_event)
                    {
                        self.playback_restarted = true;
                    }
                    if let Some(seek) = &mut self.startup_seek
                        && seek.sent_at.is_none()
                    {
                        seek.due_at = Instant::now();
                    }
                }
            }
            "property-change" => {
                self.apply_property(event.property.as_deref(), event.data.as_ref());
            }
            #[cfg(target_os = "linux")]
            "client-message"
                if self.runtime_kind == crate::players::mpv::runtime::MpvRuntimeKind::Library
                    && event
                        .args
                        .first()
                        .is_some_and(|arg| arg == "mediaflick-close-window") =>
            {
                crate::players::mpv::runtime::request_window_close();
            }
            "client-message" if is_mark_watched_next_message(&event.args) => {
                self.control(&PlayerCommand::MarkWatchedAndPlayNext);
            }
            "client-message" if track_message(&event.args).is_some() => {
                if let (Some(next), Some(tx)) = (track_message(&event.args), &self.event_tx) {
                    let _ = tx.send(BackendEvent::TrackRequested { next });
                }
            }
            _ => tracing::trace!(target: "mpv.ipc", name = %event.name, "ignored mpv event"),
        }
    }

    fn start_file(&mut self, entry: Option<i64>) {
        self.started_entry = entry;
        self.restart_rtx_check();
    }

    fn end_file(&mut self, reason: Option<StopReason>, file_error: Option<&str>) {
        if reason == Some(StopReason::Error) {
            self.fail_active(PlaybackErrorCode::PlaybackFailed, file_error);
        } else {
            self.finish_active(reason);
        }
    }

    pub(in crate::players::mpv::controller) fn apply_property(
        &mut self,
        property: Option<&str>,
        data: Option<&Value>,
    ) {
        tracing::trace!(
            target: "mpv.ipc",
            property = property.unwrap_or("unknown"),
            data = %data
                .map(logger::redacted_json)
                .unwrap_or_else(|| "null".to_string()),
            "applying mpv property"
        );
        match property {
            Some("time-pos" | "playback-time" | "pause" | "duration") => {
                self.apply_timeline_property(property, data);
            }
            Some("volume" | "mute") => self.apply_audio_property(property, data),
            Some("track-list") => {
                self.playback_tracks = playback_tracks(data);
                self.apply_subtitle_kind();
                self.publish_snapshot();
            }
            Some("sub-visibility") => {
                self.apply_subtitle_visibility(data);
            }
            Some(
                "paused-for-cache"
                | "demuxer-cache-time"
                | "estimated-vf-fps"
                | "frame-drop-count"
                | "decoder-frame-drop-count"
                | "mistimed-frame-count"
                | "hwdec-current"
                | "hwdec-interop"
                | "current-vo"
                | "current-gpu-context"
                | "vsync-jitter"
                | "avsync"
                | "video-out-params"
                | "audio-out-params",
            ) => self.apply_diagnostics_property(property, data),
            Some("eof-reached" | "seeking" | "chapter-list" | "playback-abort") => {
                self.apply_status_property(property, data);
            }
            Some(gamma @ ("video-params/gamma" | "video-target-params/gamma")) => {
                self.apply_gamma_property(gamma, data);
            }
            Some(other) => {
                tracing::trace!(target: "mpv.ipc", property = other, "ignored mpv property")
            }
            None => tracing::trace!(target: "mpv.ipc", "ignored mpv property with no name"),
        }
    }

    fn apply_timeline_property(&mut self, property: Option<&str>, data: Option<&Value>) {
        match property {
            Some("time-pos" | "playback-time") => {
                if let Some(ticks) = data.and_then(Value::as_f64).and_then(seconds_to_ticks) {
                    if self.defer_startup_position_update(ticks) {
                        return;
                    }
                    let previous = self.last_state.position_ticks;
                    self.last_state.position_ticks = ticks;
                    self.log_position_change(property.unwrap_or("time"), previous, ticks);
                    if !self.maybe_accept_pending_native_seek(ticks) {
                        self.update_skip_segment_state(ticks);
                    }
                    let delta = ticks - self.last_published_position_ticks;
                    let jump = !(-2_500_000..15_000_000).contains(&delta)
                        || (self.last_state.pause && delta != 0);
                    let due = self
                        .last_position_publish
                        .is_none_or(|last| last.elapsed() >= Duration::from_millis(80));
                    if jump || due {
                        self.last_position_publish = Some(Instant::now());
                        self.last_published_position_ticks = ticks;
                        self.publish_snapshot();
                    } else if let Ok(mut target) = self.snapshot.lock() {
                        target.position_ms = ticks_to_milliseconds(ticks.max(0));
                    }
                }
            }
            Some("pause") => {
                if let Some(value) = data.and_then(Value::as_bool) {
                    let previous = self.last_state.pause;
                    self.last_state.pause = value;
                    if !value {
                        self.sdr_to_hdr.clear_refresh_seek_suppression();
                    }
                    if previous != value {
                        tracing::debug!(
                            target: "playback",
                            previous,
                            current = value,
                            state = %self.last_state,
                            "mpv pause state changed"
                        );
                    }
                    self.publish_snapshot();
                }
            }
            Some("duration") => {
                self.last_state.duration_ticks =
                    data.and_then(Value::as_f64).and_then(seconds_to_ticks);
                tracing::debug!(
                    target: "playback",
                    state = %self.last_state,
                    "mpv duration changed"
                );
                self.refresh_chapter_markers();
                self.publish_snapshot();
            }
            _ => {}
        }
    }

    fn apply_audio_property(&mut self, property: Option<&str>, data: Option<&Value>) {
        match property {
            Some("volume") => {
                let previous = self.last_state.volume;
                self.last_state.volume = data
                    .and_then(Value::as_f64)
                    .map(|value| value.round() as i64);
                if previous != self.last_state.volume {
                    tracing::debug!(
                        target: "playback",
                        previous = ?previous,
                        current = ?self.last_state.volume,
                        state = %self.last_state,
                        "mpv volume changed"
                    );
                }
                self.publish_snapshot();
            }
            Some("mute") => {
                let previous = self.last_state.mute;
                self.last_state.mute = data.and_then(Value::as_bool);
                if previous != self.last_state.mute {
                    tracing::debug!(
                        target: "playback",
                        previous = ?previous,
                        current = ?self.last_state.mute,
                        state = %self.last_state,
                        "mpv mute state changed"
                    );
                }
                self.publish_snapshot();
            }
            _ => {}
        }
    }

    pub(in crate::players::mpv::controller) fn update_diagnostics_property(
        &mut self,
        property: Option<&str>,
        data: Option<&Value>,
    ) -> Option<bool> {
        let immediate = match property {
            Some("paused-for-cache") => {
                self.playback_diagnostics.buffering =
                    data.and_then(Value::as_bool).unwrap_or(false);
                true
            }
            Some("demuxer-cache-time") => {
                self.playback_diagnostics.buffered_until_ms = parse_finite_f64(data)
                    .filter(|s| *s >= 0.0)
                    .map(|s| s * 1000.0);
                false
            }
            Some("estimated-vf-fps") => {
                self.playback_diagnostics.frame_rate =
                    parse_finite_f64(data).filter(|rate| *rate > 0.0);
                false
            }
            Some("vsync-jitter") => {
                self.playback_diagnostics.vsync_jitter =
                    parse_finite_f64(data).filter(|jitter| *jitter >= 0.0);
                false
            }
            Some("avsync") => {
                self.playback_diagnostics.avsync_ms = parse_finite_f64(data).map(|s| s * 1000.0);
                false
            }
            Some("frame-drop-count") => {
                self.playback_diagnostics.dropped_frames = parse_non_negative_i64(data);
                false
            }
            Some("decoder-frame-drop-count") => {
                self.playback_diagnostics.decoder_dropped_frames = parse_non_negative_i64(data);
                false
            }
            Some("mistimed-frame-count") => {
                self.playback_diagnostics.mistimed_frames = parse_non_negative_i64(data);
                false
            }
            Some("hwdec-current") => {
                self.playback_diagnostics.hwdec_current = parse_non_empty_text(data);
                true
            }
            Some("hwdec-interop") => {
                self.playback_diagnostics.hwdec_interop = parse_non_empty_text(data);
                true
            }
            Some("current-vo") => {
                self.playback_diagnostics.current_vo = parse_non_empty_text(data);
                true
            }
            Some("current-gpu-context") => {
                self.playback_diagnostics.gpu_context = parse_non_empty_text(data);
                true
            }
            Some("video-out-params") => {
                self.apply_video_out_params(data);
                true
            }
            Some("audio-out-params") => {
                self.apply_audio_out_params(data);
                true
            }
            _ => return None,
        };
        Some(immediate)
    }

    fn apply_diagnostics_property(&mut self, property: Option<&str>, data: Option<&Value>) {
        let Some(immediate) = self.update_diagnostics_property(property, data) else {
            return;
        };
        if !immediate
            && self
                .last_diagnostics_publish
                .is_some_and(|last| last.elapsed() < Duration::from_millis(250))
        {
            return;
        }
        self.last_diagnostics_publish = Some(Instant::now());
        self.publish_snapshot();
    }

    fn apply_video_out_params(&mut self, data: Option<&Value>) {
        let obj = data.and_then(Value::as_object);
        let text = |key: &str| obj.and_then(|map| parse_non_empty_text(map.get(key)));
        self.playback_diagnostics.video_pixel_format = text("pixelformat");
        self.playback_diagnostics.video_colormatrix = text("colormatrix");
        self.playback_diagnostics.video_primaries = text("primaries");
        self.playback_diagnostics.video_gamma = text("gamma");
        self.playback_diagnostics.video_sig_peak = obj
            .and_then(|map| parse_finite_f64(map.get("sig-peak")))
            .filter(|peak| *peak > 0.0);
        self.playback_diagnostics.video_width = obj
            .and_then(|map| {
                parse_non_negative_i64(map.get("dw"))
                    .or_else(|| parse_non_negative_i64(map.get("w")))
            })
            .filter(|dim| *dim > 0);
        self.playback_diagnostics.video_height = obj
            .and_then(|map| {
                parse_non_negative_i64(map.get("dh"))
                    .or_else(|| parse_non_negative_i64(map.get("h")))
            })
            .filter(|dim| *dim > 0);
    }

    fn apply_audio_out_params(&mut self, data: Option<&Value>) {
        let obj = data.and_then(Value::as_object);
        self.playback_diagnostics.audio_format =
            obj.and_then(|map| parse_non_empty_text(map.get("format")));
        self.playback_diagnostics.audio_sample_rate = obj
            .and_then(|map| parse_non_negative_i64(map.get("samplerate")))
            .filter(|rate| *rate > 0);
        self.playback_diagnostics.audio_channels = obj.and_then(|map| {
            let value = map.get("channels")?;
            parse_non_empty_text(Some(value)).or_else(|| value.as_i64().map(|n| format!("{n}ch")))
        });
    }

    fn apply_status_property(&mut self, property: Option<&str>, data: Option<&Value>) {
        match property {
            Some("eof-reached") => {
                let previous = self.last_state.eof_reached;
                self.last_state.eof_reached = data.and_then(Value::as_bool).unwrap_or(false);
                if previous != self.last_state.eof_reached {
                    tracing::debug!(
                        target: "playback",
                        previous,
                        current = self.last_state.eof_reached,
                        state = %self.last_state,
                        "mpv eof state changed"
                    );
                }
            }
            Some("seeking") => {
                if let Some(value) = data.and_then(Value::as_bool) {
                    self.handle_seeking_property(value);
                }
            }
            Some("chapter-list") => {
                if let Some(chapters) = data.and_then(Value::as_array) {
                    self.handle_chapter_list(chapters.clone());
                }
            }
            Some("playback-abort") if data.and_then(Value::as_bool).unwrap_or(false) => {
                tracing::debug!(
                    target: "playback",
                    pending = self.phase.pending().is_some(),
                    active = self.phase.active().is_some(),
                    state = %self.last_state,
                    "mpv playback-abort is true; waiting for end-file before finishing playback"
                );
            }
            Some("playback-abort") => {}
            _ => {}
        }
    }
}

fn playback_tracks(data: Option<&Value>) -> Vec<PlayerTrack> {
    data.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|track| {
            let kind = match track.get("type").and_then(Value::as_str) {
                Some("audio") => PlayerTrackKind::Audio,
                Some("sub") => PlayerTrackKind::Subtitle,
                _ => return None,
            };
            let id = track
                .get("id")
                .and_then(Value::as_i64)
                .filter(|id| *id > 0)?;
            let text = |field| {
                track
                    .get(field)
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string)
            };
            Some(PlayerTrack {
                id,
                kind,
                language: text("lang"),
                title: text("title"),
                codec: text("codec"),
                selected: track
                    .get("selected")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                external: track
                    .get("external")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            })
        })
        .collect()
}

fn parse_finite_f64(data: Option<&Value>) -> Option<f64> {
    data.and_then(Value::as_f64)
        .filter(|value| value.is_finite())
}

fn parse_non_negative_i64(data: Option<&Value>) -> Option<i64> {
    data.and_then(|value| {
        value
            .as_i64()
            .or_else(|| value.as_f64().map(|count| count.round() as i64))
    })
    .filter(|count| *count >= 0)
}

fn parse_non_empty_text(data: Option<&Value>) -> Option<String> {
    data.and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn is_mark_watched_next_message(args: &[String]) -> bool {
    match args {
        [command] => command == MARK_WATCHED_NEXT_COMMAND,
        [target, command, ..] => {
            target == "mediaflick-desktop" && command == MARK_WATCHED_NEXT_COMMAND
        }
        _ => false,
    }
}

fn track_message(args: &[String]) -> Option<bool> {
    match args {
        [target, command, ..] if target == "mediaflick-desktop" => match command.as_str() {
            NEXT_TRACK_COMMAND => Some(true),
            PREVIOUS_TRACK_COMMAND => Some(false),
            _ => None,
        },
        _ => None,
    }
}
