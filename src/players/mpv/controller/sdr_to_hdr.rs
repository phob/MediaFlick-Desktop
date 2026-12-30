use serde_json::{Value, json};

use super::ControllerState;
use crate::playback::{PlayerTrack, PlayerTrackKind};
use crate::players::mpv::commands::next_request_id;
use crate::players::mpv::runtime::{LibmpvProfile, MpvRuntimeKind};

const CONVERT: &str = "@sdr-to-hdr:d3d11vpp=nvidia-true-hdr";
const DOWNLOAD: &str = "@sdr-to-hdr-download:format=p010";
const DRAW_SUBTITLES: &str = "@sdr-to-hdr-subtitles:sub";
const ALL_LABELS: &str = "@sdr-to-hdr-download,@sdr-to-hdr-subtitles,@sdr-to-hdr";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Conversion {
    Video,
    VideoWithSubtitles,
}

#[derive(Debug, Default)]
pub(super) struct SdrToHdr {
    pub(super) enabled: bool,
    source_gamma: Option<String>,
    display_gamma: Option<String>,
    image_subtitles: bool,
    applied: Option<Conversion>,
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
    pub(super) fn new(enabled: bool) -> Self {
        Self {
            enabled,
            ..Self::default()
        }
    }

    fn wanted(&self) -> Option<Conversion> {
        if !self.enabled {
            return None;
        }
        let (Some(source), Some(display)) = (&self.source_gamma, &self.display_gamma) else {
            return self.applied;
        };
        if is_hdr(source) || !is_hdr(display) {
            None
        } else if self.image_subtitles {
            Some(Conversion::VideoWithSubtitles)
        } else {
            Some(Conversion::Video)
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

fn filters(conversion: Conversion, profile: LibmpvProfile) -> String {
    match (conversion, profile) {
        (Conversion::Video, _) => CONVERT.to_string(),
        (Conversion::VideoWithSubtitles, LibmpvProfile::Svp) => {
            format!("{DRAW_SUBTITLES},{CONVERT}")
        }
        (Conversion::VideoWithSubtitles, LibmpvProfile::Standard) => {
            format!("{DOWNLOAD},{DRAW_SUBTITLES},{CONVERT}")
        }
    }
}

fn filter_command(operation: &str, filters: &str) -> Value {
    json!({
        "command": ["vf", operation, filters],
        "request_id": next_request_id(),
    })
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

    pub(super) fn refresh_sdr_to_hdr(&mut self) {
        let wanted = self.sdr_to_hdr.wanted();
        if self.runtime_kind != MpvRuntimeKind::Library || wanted == self.sdr_to_hdr.applied {
            return;
        }
        let mut commands = Vec::new();
        if self.sdr_to_hdr.applied.is_some() {
            commands.push(filter_command("remove", ALL_LABELS));
        }
        if let Some(conversion) = wanted {
            commands.push(filter_command(
                "add",
                &filters(conversion, self.libmpv_profile),
            ));
        }
        let result = self
            .send_mpv_batch(commands)
            .and_then(|replies| replies.into_iter().collect::<Result<Vec<_>, _>>());
        match result {
            Ok(_) => {
                self.sdr_to_hdr.applied = wanted;
                tracing::info!(target: "playback", conversion = ?wanted, "changed SDR to HDR conversion");
            }
            Err(error) => {
                tracing::warn!(target: "playback", ?error, ?wanted, "could not change SDR to HDR conversion");
            }
        }
    }

    pub(super) fn reset_sdr_to_hdr(&mut self) -> Option<Value> {
        self.sdr_to_hdr = SdrToHdr::new(self.sdr_to_hdr.enabled);
        (self.runtime_kind == MpvRuntimeKind::Library).then(|| filter_command("remove", ALL_LABELS))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn playing(source: &str, display: &str) -> SdrToHdr {
        let mut conversion = SdrToHdr::new(true);
        conversion.set_gamma("video-params/gamma", Some(source.to_string()));
        conversion.set_gamma("video-target-params/gamma", Some(display.to_string()));
        conversion
    }

    fn subtitle(codec: &str, selected: bool) -> PlayerTrack {
        PlayerTrack {
            id: 1,
            kind: PlayerTrackKind::Subtitle,
            language: None,
            title: None,
            codec: Some(codec.to_string()),
            selected,
            external: false,
        }
    }

    #[test]
    fn converts_only_sdr_video_on_an_hdr_display() {
        let sdr = Some(Conversion::Video);
        assert_eq!(playing("bt.1886", "pq").wanted(), sdr);
        assert_eq!(playing("srgb", "pq").wanted(), sdr);
        assert_eq!(playing("pq", "pq").wanted(), None);
        assert_eq!(playing("hlg", "pq").wanted(), None);
        assert_eq!(playing("bt.1886", "srgb").wanted(), None);
    }

    #[test]
    fn keeps_its_state_between_files_and_stops_when_switched_off() {
        let mut conversion = playing("bt.1886", "pq");
        conversion.applied = Some(Conversion::Video);
        conversion.set_gamma("video-params/gamma", None);
        assert_eq!(conversion.wanted(), Some(Conversion::Video));
        conversion.enabled = false;
        assert_eq!(conversion.wanted(), None);
    }

    #[test]
    fn draws_only_selected_image_subtitles_before_the_conversion() {
        assert!(shows_image_subtitles(&[subtitle(
            "hdmv_pgs_subtitle",
            true
        )]));
        assert!(!shows_image_subtitles(&[subtitle(
            "hdmv_pgs_subtitle",
            false
        )]));
        assert!(!shows_image_subtitles(&[subtitle("subrip", true)]));
        let mut conversion = playing("bt.1886", "pq");
        conversion.image_subtitles = true;
        assert_eq!(conversion.wanted(), Some(Conversion::VideoWithSubtitles));
    }
}
