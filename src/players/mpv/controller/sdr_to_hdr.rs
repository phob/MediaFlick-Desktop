use serde_json::{Value, json};

use super::ControllerState;
use crate::players::mpv::commands::next_request_id;
use crate::players::mpv::runtime::MpvRuntimeKind;

/// Labels the video as sRGB without converting it.
///
/// mpv brightens image subtitles together with the video while both have the
/// same transfer function. It reads sRGB video as gamma 2.2 but leaves the
/// subtitles alone, so this keeps them at normal white.
const SEPARATE_SUBTITLES: &str = "@sdr-to-hdr:format=gamma=srgb";

/// Expands SDR video to the brightness range of a display in HDR mode.
///
/// mpv's inverse tone mapping also brightens dim HDR scenes, so it runs only
/// while the video is SDR.
#[derive(Debug, Default)]
pub(super) struct SdrToHdr {
    source_gamma: Option<String>,
    display_gamma: Option<String>,
    applied: bool,
}

fn is_hdr(gamma: &str) -> bool {
    matches!(gamma, "pq" | "hlg")
}

impl SdrToHdr {
    fn wanted(&self) -> bool {
        match (&self.source_gamma, &self.display_gamma) {
            (Some(source), Some(display)) => !is_hdr(source) && is_hdr(display),
            _ => self.applied,
        }
    }

    fn set_gamma(&mut self, property: &str, gamma: Option<String>) {
        if property == "video-params/gamma" {
            self.source_gamma = gamma;
        } else {
            self.display_gamma = gamma;
        }
    }
}

fn commands(expand: bool) -> Vec<Value> {
    let operation = if expand { "add" } else { "remove" };
    [
        json!(["vf", operation, SEPARATE_SUBTITLES]),
        json!(["set_property", "inverse-tone-mapping", expand]),
    ]
    .into_iter()
    .map(|command| json!({ "command": command, "request_id": next_request_id() }))
    .collect()
}

impl ControllerState {
    pub(super) fn apply_gamma_property(&mut self, property: &str, data: Option<&Value>) {
        let gamma = data.and_then(Value::as_str).map(str::to_string);
        self.sdr_to_hdr.set_gamma(property, gamma);
        let expand = self.sdr_to_hdr.wanted();
        if self.runtime_kind != MpvRuntimeKind::Library || expand == self.sdr_to_hdr.applied {
            return;
        }
        let result = self
            .send_mpv_batch(commands(expand))
            .and_then(|replies| replies.into_iter().collect::<Result<Vec<_>, _>>());
        match result {
            Ok(_) => {
                self.sdr_to_hdr.applied = expand;
                tracing::info!(target: "playback", expand, "changed SDR to HDR conversion");
            }
            Err(error) => {
                tracing::warn!(target: "playback", ?error, expand, "could not change SDR to HDR conversion");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn playing(source: &str, display: &str) -> SdrToHdr {
        let mut conversion = SdrToHdr::default();
        conversion.set_gamma("video-params/gamma", Some(source.to_string()));
        conversion.set_gamma("video-target-params/gamma", Some(display.to_string()));
        conversion
    }

    #[test]
    fn converts_only_sdr_video_on_an_hdr_display() {
        assert!(playing("bt.1886", "pq").wanted());
        assert!(playing("srgb", "pq").wanted());
        assert!(!playing("pq", "pq").wanted());
        assert!(!playing("hlg", "pq").wanted());
        assert!(!playing("bt.1886", "srgb").wanted());
    }

    #[test]
    fn keeps_its_state_between_files() {
        let mut conversion = playing("bt.1886", "pq");
        conversion.applied = true;
        conversion.set_gamma("video-params/gamma", None);
        assert!(conversion.wanted());
    }
}
