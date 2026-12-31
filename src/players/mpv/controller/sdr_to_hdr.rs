use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::ControllerState;
use crate::playback::{PlayerTrack, PlayerTrackKind};
use crate::players::mpv::commands::next_request_id;
use crate::players::mpv::runtime::MpvRuntimeKind;
use crate::players::rtx_hdr::{self, RtxAvailability};

const MPV_SEPARATE_SUBTITLES: &str = "@sdr-to-hdr:format=gamma=srgb";
const RTX_CONVERT: &str = "@sdr-to-hdr:d3d11vpp=nvidia-true-hdr";
const LABEL: &str = "@sdr-to-hdr";

const PQ_BOOSTED_THRESHOLD: f64 = 0.505;
const PQ_CAPPED_FLOOR: f64 = 0.420;
const PROBING_INTERVAL: Duration = Duration::from_millis(400);
const VERIFIED_INTERVAL: Duration = Duration::from_secs(2);
const PROBING_CAPPED_LIMIT: u32 = 4;
const VERIFIED_CAPPED_LIMIT: u32 = 3;
const NON_PQ_LIMIT: u32 = 4;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum Mode {
    #[default]
    Off,
    Rtx,
    Mpv,
}

impl Mode {
    const fn name(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Rtx => "rtx",
            Self::Mpv => "mpv",
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum ProbeState {
    #[default]
    Inactive,
    Probing {
        capped_samples: u32,
        non_pq_samples: u32,
    },
    Verified {
        capped_samples: u32,
        non_pq_samples: u32,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Verdict {
    Boosting,
    Capped,
    NotPq,
}

#[derive(Debug, Default)]
pub(super) struct SdrToHdr {
    source_gamma: Option<String>,
    display_gamma: Option<String>,
    image_subtitles: bool,
    sub_hidden: bool,
    rtx_availability: RtxAvailability,
    rtx_blocked_for_file: bool,
    awaiting_file_gamma: bool,
    suppress_refresh_seek: bool,
    saved_tone_mapping: Option<String>,
    probe_state: ProbeState,
    last_probe: Option<(Instant, i64)>,
    applied: Mode,
}

fn is_hdr(gamma: &str) -> bool {
    matches!(gamma, "pq" | "hlg")
}

fn shows_image_subtitles(tracks: &[PlayerTrack]) -> bool {
    tracks.iter().any(|track| {
        track.kind == PlayerTrackKind::Subtitle
            && track.selected
            && matches!(
                track.codec.as_deref(),
                Some("hdmv_pgs_subtitle" | "dvd_subtitle" | "dvb_subtitle" | "xsub")
            )
    })
}

impl SdrToHdr {
    pub(super) const fn suppresses_refresh_seek(&self) -> bool {
        self.suppress_refresh_seek
    }

    pub(super) fn clear_refresh_seek_suppression(&mut self) {
        self.suppress_refresh_seek = false;
    }

    pub(super) fn clear_saved_tone_mapping(&mut self) {
        self.saved_tone_mapping = None;
    }

    const fn image_subtitles_visible(&self) -> bool {
        self.image_subtitles && !self.sub_hidden
    }

    fn expands(&self) -> Option<bool> {
        let source = self.source_gamma.as_deref()?;
        let display = self.display_gamma.as_deref()?;
        Some(!is_hdr(source) && is_hdr(display))
    }

    fn wanted(&self) -> Mode {
        if self.awaiting_file_gamma {
            return Mode::Off;
        }
        match self.expands() {
            None => self.applied,
            Some(false) => Mode::Off,
            Some(true)
                if self.rtx_availability == RtxAvailability::Candidate
                    && !self.rtx_blocked_for_file
                    && !self.image_subtitles_visible() =>
            {
                Mode::Rtx
            }
            Some(true) => Mode::Mpv,
        }
    }

    fn set_gamma(&mut self, property: &str, gamma: Option<String>) {
        if property == "video-params/gamma" {
            self.source_gamma = gamma;
            if self.source_gamma.is_some() {
                self.awaiting_file_gamma = false;
            }
        } else if gamma.is_some() {
            self.display_gamma = gamma;
        }
    }

    fn settle(&mut self, mode: Mode) {
        self.applied = mode;
        if mode != Mode::Rtx {
            self.probe_state = ProbeState::Inactive;
        } else if self.probe_state == ProbeState::Inactive {
            self.probe_state = ProbeState::Probing {
                capped_samples: 0,
                non_pq_samples: 0,
            };
        }
    }

    fn start_file(&mut self) {
        self.source_gamma = None;
        self.rtx_blocked_for_file = false;
        self.awaiting_file_gamma = true;
        self.suppress_refresh_seek = false;
        self.probe_state = ProbeState::Inactive;
    }

    fn probe_interval(&self) -> Option<Duration> {
        self.source_gamma.as_ref()?;
        match self.probe_state {
            ProbeState::Inactive => None,
            ProbeState::Probing { .. } => Some(PROBING_INTERVAL),
            ProbeState::Verified { .. } => Some(VERIFIED_INTERVAL),
        }
    }

    fn observe(&mut self, gamma: Option<&str>, max_pq_y: Option<f64>) -> Option<Verdict> {
        let gamma = gamma?;
        let probing = matches!(self.probe_state, ProbeState::Probing { .. });
        let (ProbeState::Probing {
            capped_samples,
            non_pq_samples,
        }
        | ProbeState::Verified {
            capped_samples,
            non_pq_samples,
        }) = &mut self.probe_state
        else {
            return None;
        };
        if gamma != "pq" {
            *capped_samples = 0;
            *non_pq_samples += 1;
            if *non_pq_samples < NON_PQ_LIMIT {
                return None;
            }
            self.rtx_blocked_for_file = true;
            return Some(Verdict::NotPq);
        }
        *non_pq_samples = 0;
        let peak = max_pq_y.unwrap_or_default();
        if peak > PQ_BOOSTED_THRESHOLD {
            self.probe_state = ProbeState::Verified {
                capped_samples: 0,
                non_pq_samples: 0,
            };
            return probing.then_some(Verdict::Boosting);
        }
        if peak < PQ_CAPPED_FLOOR {
            *capped_samples = 0;
            return None;
        }
        *capped_samples += 1;
        let limit = if probing {
            PROBING_CAPPED_LIMIT
        } else {
            VERIFIED_CAPPED_LIMIT
        };
        if *capped_samples < limit {
            return None;
        }
        self.rtx_blocked_for_file = true;
        Some(Verdict::Capped)
    }
}

const fn filter(mode: Mode) -> Option<&'static str> {
    match mode {
        Mode::Off => None,
        Mode::Rtx => Some(RTX_CONVERT),
        Mode::Mpv => Some(MPV_SEPARATE_SUBTITLES),
    }
}

fn request(command: &Value) -> Value {
    json!({ "command": command, "request_id": next_request_id() })
}

fn commands(mode: Mode, restore_tone_mapping: Option<&str>) -> Vec<Value> {
    let mut commands = vec![
        request(&json!(["vf", "remove", LABEL])),
        request(&json!([
            "set_property",
            "inverse-tone-mapping",
            mode == Mode::Mpv
        ])),
    ];
    if mode == Mode::Mpv {
        commands.push(request(&json!(["set_property", "tone-mapping", "auto"])));
    } else if let Some(previous) = restore_tone_mapping {
        commands.push(request(&json!(["set_property", "tone-mapping", previous])));
    }
    if let Some(filter) = filter(mode) {
        commands.push(request(&json!(["vf", "add", filter])));
    }
    commands
}

impl ControllerState {
    pub(super) fn apply_gamma_property(&mut self, property: &str, data: Option<&Value>) {
        let gamma = data.and_then(Value::as_str).map(str::to_string);
        self.sdr_to_hdr.set_gamma(property, gamma);
        self.refresh_sdr_to_hdr();
    }

    pub(super) fn apply_subtitle_kind(&mut self) {
        self.sdr_to_hdr.image_subtitles = shows_image_subtitles(&self.playback_tracks);
        self.refresh_sdr_to_hdr();
    }

    pub(super) fn apply_subtitle_visibility(&mut self, data: Option<&Value>) {
        self.sdr_to_hdr.sub_hidden = data.and_then(Value::as_bool) == Some(false);
        self.refresh_sdr_to_hdr();
    }

    pub(super) fn restart_rtx_check(&mut self) {
        self.sdr_to_hdr.start_file();
        self.refresh_sdr_to_hdr();
    }

    fn refresh_sdr_to_hdr(&mut self) {
        if self.runtime_kind != MpvRuntimeKind::Library {
            return;
        }
        self.sdr_to_hdr.last_probe = Some((Instant::now(), self.last_state.position_ticks));
        if self.sdr_to_hdr.expands() == Some(true) {
            self.sdr_to_hdr.rtx_availability = rtx_hdr::availability();
        }
        self.apply_sdr_to_hdr();
    }

    fn read_tone_mapping(&self) -> Option<String> {
        let replies = self
            .send_mpv_batch(vec![request(&json!(["get_property", "tone-mapping"]))])
            .ok()?;
        let value = replies.into_iter().next()?.ok()?;
        let current = value.as_str()?;
        (current != "auto").then(|| current.to_string())
    }

    fn apply_sdr_to_hdr(&mut self) {
        let wanted = self.sdr_to_hdr.wanted();
        if wanted == self.sdr_to_hdr.applied {
            return;
        }
        let saved = if wanted == Mode::Mpv && self.sdr_to_hdr.saved_tone_mapping.is_none() {
            self.read_tone_mapping()
        } else {
            None
        };
        let restore = (self.sdr_to_hdr.applied == Mode::Mpv && wanted != Mode::Mpv)
            .then_some(self.sdr_to_hdr.saved_tone_mapping.as_deref())
            .flatten()
            .map(str::to_string);
        let suppress = self.last_state.pause
            && self.mpv_playback_active
            && self.seek_started_at_ticks.is_none();
        if suppress {
            self.sdr_to_hdr.suppress_refresh_seek = true;
        }
        let result = self
            .send_mpv_batch(commands(wanted, restore.as_deref()))
            .and_then(|replies| replies.into_iter().collect::<Result<Vec<_>, _>>());
        match result {
            Ok(_) => {
                if let Some(previous) = saved {
                    self.sdr_to_hdr.saved_tone_mapping = Some(previous);
                } else if restore.is_some() {
                    self.sdr_to_hdr.saved_tone_mapping = None;
                }
                self.sdr_to_hdr.settle(wanted);
                tracing::info!(
                    target: "playback",
                    mode = wanted.name(),
                    image_subtitles = self.sdr_to_hdr.image_subtitles_visible(),
                    rtx = ?self.sdr_to_hdr.rtx_availability,
                    rtx_blocked = self.sdr_to_hdr.rtx_blocked_for_file,
                    "changed SDR to HDR conversion"
                );
            }
            Err(error) => {
                if suppress {
                    self.sdr_to_hdr.suppress_refresh_seek = false;
                }
                tracing::warn!(target: "playback", ?error, mode = wanted.name(), "could not change SDR to HDR conversion");
                if error.is_transport() {
                    return;
                }
                self.sdr_to_hdr.settle(Mode::Off);
                if wanted == Mode::Rtx {
                    self.sdr_to_hdr.rtx_blocked_for_file = true;
                    self.apply_sdr_to_hdr();
                }
            }
        }
    }

    pub(super) fn maybe_verify_rtx(&mut self) {
        let Some(interval) = self.sdr_to_hdr.probe_interval() else {
            return;
        };
        let position = self.last_state.position_ticks;
        if !self.can_poll_video()
            || self.last_state.pause
            || self
                .sdr_to_hdr
                .last_probe
                .is_some_and(|(last, at)| last.elapsed() < interval || at == position)
        {
            return;
        }
        self.sdr_to_hdr.last_probe = Some((Instant::now(), position));
        let Ok(replies) = self.send_mpv_batch(vec![
            request(&json!(["get_property", "video-out-params/gamma"])),
            request(&json!(["get_property", "video-out-params/max-pq-y"])),
        ]) else {
            return;
        };
        let mut values = replies.into_iter().map(Result::ok);
        let gamma = values.next().flatten();
        let max_pq_y = values.next().flatten().and_then(|value| value.as_f64());
        let verdict = self
            .sdr_to_hdr
            .observe(gamma.as_ref().and_then(Value::as_str), max_pq_y);
        let reason = match verdict {
            None => return,
            Some(Verdict::Boosting) => {
                tracing::info!(target: "playback", ?max_pq_y, "RTX Video HDR is brightening the video");
                return;
            }
            Some(Verdict::Capped) => "brightness stays at SDR white",
            Some(Verdict::NotPq) => "video output is not PQ",
        };
        tracing::info!(target: "playback", ?max_pq_y, ?gamma, reason, "RTX Video HDR is inactive, falling back to mpv");
        self.apply_sdr_to_hdr();
    }
}

#[cfg(test)]
mod tests;
