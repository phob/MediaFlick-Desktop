use std::sync::{Arc, Mutex};

use super::*;
use crate::playback::segments::{SegmentType, SkipSegment};
use crate::players::mpv::controller::PlaybackPhase;
use crate::players::mpv::controller::test_support::controller_with_pending_load;
use crate::players::mpv::ipc::test_server::FakeMpv;
use crate::players::mpv::runtime::LibmpvProfile;
use crate::preferences::{SegmentSkipConfig, SegmentSkipMode};

const CAPPED: Option<f64> = Some(0.4853);
const BOOSTED: Option<f64> = Some(0.62);
const DARK: Option<f64> = Some(0.31);

fn playing(source: &str, display: &str, rtx: RtxAvailability) -> SdrToHdr {
    let mut conversion = SdrToHdr {
        rtx_availability: rtx,
        ..SdrToHdr::default()
    };
    conversion.set_gamma("video-params/gamma", Some(source.to_string()));
    conversion.set_gamma("video-target-params/gamma", Some(display.to_string()));
    conversion.settle(conversion.wanted());
    conversion
}

fn playing_with_rtx() -> SdrToHdr {
    playing("bt.1886", "pq", RtxAvailability::Candidate)
}

fn verified() -> SdrToHdr {
    let mut conversion = playing_with_rtx();
    assert_eq!(
        conversion.observe(Some("pq"), BOOSTED),
        Some(Verdict::Boosting)
    );
    conversion
}

fn verdicts(
    conversion: &mut SdrToHdr,
    gamma: &str,
    max_pq_y: Option<f64>,
    samples: usize,
) -> Vec<Option<Verdict>> {
    (0..samples)
        .map(|_| conversion.observe(Some(gamma), max_pq_y))
        .collect()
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
    for rtx in [
        RtxAvailability::Unsupported,
        RtxAvailability::Disabled,
        RtxAvailability::Candidate,
    ] {
        assert_ne!(playing("bt.1886", "pq", rtx).applied, Mode::Off);
        assert_ne!(playing("srgb", "pq", rtx).applied, Mode::Off);
        assert_eq!(playing("pq", "pq", rtx).applied, Mode::Off);
        assert_eq!(playing("hlg", "pq", rtx).applied, Mode::Off);
        assert_eq!(playing("bt.1886", "srgb", rtx).applied, Mode::Off);
    }
}

#[test]
fn uses_mpv_at_once_when_rtx_is_unsupported_or_switched_off() {
    for rtx in [RtxAvailability::Unsupported, RtxAvailability::Disabled] {
        let conversion = playing("bt.1886", "pq", rtx);
        assert_eq!(conversion.applied, Mode::Mpv);
        assert_eq!(conversion.probe_interval(), None);
    }
}

#[test]
fn starts_with_rtx_and_checks_it_when_it_may_work() {
    let conversion = playing_with_rtx();
    assert_eq!(conversion.applied, Mode::Rtx);
    assert_eq!(
        conversion.probe_interval(),
        Some(Duration::from_millis(400))
    );
}

#[test]
fn one_highlight_above_sdr_white_keeps_rtx() {
    let mut conversion = playing_with_rtx();
    verdicts(&mut conversion, "pq", CAPPED, 3);
    assert_eq!(
        verdicts(&mut conversion, "pq", BOOSTED, 2),
        [Some(Verdict::Boosting), None]
    );
    assert_eq!(conversion.probe_interval(), Some(Duration::from_secs(2)));
    assert_eq!(conversion.wanted(), Mode::Rtx);
}

#[test]
fn dark_scenes_and_missing_measurements_never_give_rtx_up() {
    for mut conversion in [playing_with_rtx(), verified()] {
        for peak in [DARK, None] {
            assert_eq!(verdicts(&mut conversion, "pq", peak, 50), [None; 50]);
        }
        assert_eq!(conversion.observe(None, None), None);
        assert_eq!(conversion.wanted(), Mode::Rtx);
    }
}

#[test]
fn a_dark_scene_interrupts_the_run_of_capped_samples() {
    let mut conversion = playing_with_rtx();
    verdicts(&mut conversion, "pq", CAPPED, 3);
    conversion.observe(Some("pq"), DARK);
    assert_eq!(verdicts(&mut conversion, "pq", CAPPED, 3), [None; 3]);
}

#[test]
fn falls_back_when_bright_scenes_stay_at_sdr_white() {
    for (mut conversion, limit) in [(playing_with_rtx(), 4), (verified(), 3)] {
        let seen = verdicts(&mut conversion, "pq", CAPPED, limit);
        assert_eq!(seen[limit - 1], Some(Verdict::Capped));
        assert!(seen[..limit - 1].iter().all(Option::is_none));
        assert_eq!(conversion.wanted(), Mode::Mpv);
        conversion.settle(Mode::Mpv);
        assert_eq!(conversion.probe_interval(), None);
    }
}

#[test]
fn falls_back_when_the_output_is_not_pq() {
    for mut conversion in [playing_with_rtx(), verified()] {
        assert_eq!(
            verdicts(&mut conversion, "bt.1886", None, 4),
            [None, None, None, Some(Verdict::NotPq)]
        );
        assert_eq!(conversion.wanted(), Mode::Mpv);
    }
}

#[test]
fn the_next_file_tries_rtx_again_and_remembers_the_display() {
    let mut conversion = playing_with_rtx();
    verdicts(&mut conversion, "pq", CAPPED, 4);
    conversion.settle(conversion.wanted());
    assert_eq!(conversion.applied, Mode::Mpv);

    conversion.start_file();
    assert_eq!(conversion.display_gamma.as_deref(), Some("pq"));
    assert_eq!(conversion.wanted(), Mode::Off);
    conversion.settle(Mode::Off);
    conversion.set_gamma("video-params/gamma", Some("bt.1886".to_string()));
    assert_eq!(conversion.wanted(), Mode::Rtx);
}

#[test]
fn the_next_file_checks_a_working_rtx_again() {
    let mut conversion = verified();
    conversion.start_file();
    assert_eq!(conversion.wanted(), Mode::Off);
    conversion.settle(Mode::Off);
    conversion.set_gamma("video-params/gamma", Some("bt.1886".to_string()));
    conversion.settle(conversion.wanted());
    assert_eq!(conversion.applied, Mode::Rtx);
    assert_eq!(
        conversion.probe_interval(),
        Some(Duration::from_millis(400))
    );
}

#[test]
fn keeps_mode_and_display_across_transient_null_gamma_reconfigs() {
    let mut conversion = verified();
    conversion.set_gamma("video-target-params/gamma", None);
    assert_eq!(conversion.display_gamma.as_deref(), Some("pq"));
    assert_eq!(conversion.wanted(), Mode::Rtx);

    conversion.set_gamma("video-params/gamma", None);
    assert_eq!(conversion.wanted(), Mode::Rtx);
    assert_eq!(conversion.probe_interval(), None);
}

#[test]
fn hiding_selected_image_subtitles_lets_rtx_resume() {
    let mut conversion = verified();
    conversion.image_subtitles = true;
    assert_eq!(conversion.wanted(), Mode::Mpv);
    conversion.settle(Mode::Mpv);

    conversion.sub_hidden = true;
    assert_eq!(conversion.wanted(), Mode::Rtx);
    conversion.settle(Mode::Rtx);

    conversion.sub_hidden = false;
    assert_eq!(conversion.wanted(), Mode::Mpv);
}

#[test]
fn a_selected_image_subtitle_uses_mpv_until_it_is_switched_off() {
    let mut conversion = verified();
    conversion.image_subtitles = true;
    assert_eq!(conversion.wanted(), Mode::Mpv);
    conversion.settle(Mode::Mpv);
    assert_eq!(conversion.probe_interval(), None);

    conversion.image_subtitles = false;
    assert_eq!(conversion.wanted(), Mode::Rtx);
    conversion.settle(Mode::Rtx);
    assert_eq!(
        conversion.probe_interval(),
        Some(Duration::from_millis(400))
    );
}

#[test]
fn switching_image_subtitles_off_does_not_retry_an_rtx_that_fell_back() {
    let mut conversion = playing_with_rtx();
    verdicts(&mut conversion, "pq", CAPPED, 4);
    conversion.image_subtitles = true;
    assert_eq!(conversion.wanted(), Mode::Mpv);
    conversion.image_subtitles = false;
    assert_eq!(conversion.wanted(), Mode::Mpv);
}

#[test]
fn recognizes_selected_image_subtitles() {
    for codec in ["hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "xsub"] {
        assert!(shows_image_subtitles(&[subtitle(codec, true)]));
        assert!(!shows_image_subtitles(&[subtitle(codec, false)]));
    }
    assert!(!shows_image_subtitles(&[subtitle("subrip", true)]));
}

fn controller_with_rtx(
    reply: impl Fn(&Value) -> Value + Send + Sync + 'static,
) -> (FakeMpv, ControllerState, Arc<Mutex<Vec<Value>>>) {
    let changes = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&changes);
    let fake = FakeMpv::start(move |command| {
        if command["command"][0] != "get_property" {
            seen.lock()
                .expect("recorded commands")
                .push(command["command"].clone());
        }
        let mut answer = reply(&command["command"]);
        answer["request_id"] = command["request_id"].clone();
        vec![answer]
    });
    let (worker, _events) = fake.connect();
    let mut state = controller_with_pending_load(None);
    state.runtime_kind = MpvRuntimeKind::Library;
    state.ipc.worker = Some(worker);
    state.phase = PlaybackPhase::Idle;
    state.mpv_playback_active = true;
    state.sdr_to_hdr = playing_with_rtx();
    (fake, state, changes)
}

fn run_checks(state: &mut ControllerState, checks: usize, ticks_between: i64) {
    let long_ago = Instant::now()
        .checked_sub(VERIFIED_INTERVAL)
        .expect("an earlier instant");
    for _ in 0..checks {
        let position = state.last_state.position_ticks;
        state.sdr_to_hdr.last_probe = Some((long_ago, position));
        state.last_state.position_ticks += ticks_between;
        state.maybe_verify_rtx();
    }
}

fn mpv_commands() -> Vec<Value> {
    vec![
        json!(["vf", "remove", "@sdr-to-hdr"]),
        json!(["set_property", "inverse-tone-mapping", true]),
        json!(["set_property", "tone-mapping", "auto"]),
        json!(["vf", "add", "@sdr-to-hdr:format=gamma=srgb"]),
    ]
}

#[test]
fn both_profiles_use_the_same_commands() {
    for profile in [LibmpvProfile::Standard, LibmpvProfile::Svp] {
        let (_fake, mut state, changes) = controller_with_rtx(|_| json!({ "error": "success" }));
        state.libmpv_profile = profile;
        state.sdr_to_hdr.settle(Mode::Off);
        state.apply_sdr_to_hdr();
        state.sdr_to_hdr.image_subtitles = true;
        state.apply_sdr_to_hdr();
        let mut expected = vec![
            json!(["vf", "remove", "@sdr-to-hdr"]),
            json!(["set_property", "inverse-tone-mapping", false]),
            json!(["vf", "add", "@sdr-to-hdr:d3d11vpp=nvidia-true-hdr"]),
        ];
        expected.extend(mpv_commands());
        assert_eq!(*changes.lock().expect("recorded commands"), expected);
    }
}

#[test]
fn a_capped_rtx_is_replaced_by_mpv_while_the_video_plays() {
    let (_fake, mut state, changes) = controller_with_rtx(|command| match command[1].as_str() {
        Some("video-out-params/gamma") => json!({ "error": "success", "data": "pq" }),
        Some("video-out-params/max-pq-y") => json!({ "error": "success", "data": 0.4853 }),
        _ => json!({ "error": "success" }),
    });
    state.last_state.pause = true;
    run_checks(&mut state, 8, 1);
    assert_eq!(state.sdr_to_hdr.applied, Mode::Rtx);

    state.last_state.pause = false;
    run_checks(&mut state, 4, 1);
    assert_eq!(state.sdr_to_hdr.applied, Mode::Mpv);
    assert_eq!(*changes.lock().expect("recorded commands"), mpv_commands());
}

#[test]
fn a_video_that_stands_still_is_not_measured() {
    let (_fake, mut state, _changes) = controller_with_rtx(|command| match command[1].as_str() {
        Some("video-out-params/gamma") => json!({ "error": "success", "data": "bt.1886" }),
        _ => json!({ "error": "property unavailable" }),
    });
    run_checks(&mut state, 8, 0);
    assert_eq!(state.sdr_to_hdr.applied, Mode::Rtx);
}

#[test]
fn a_refused_rtx_filter_is_replaced_by_mpv() {
    let (_fake, mut state, changes) = controller_with_rtx(|command| {
        let refused = command[2]
            .as_str()
            .is_some_and(|filters| filters.contains("d3d11vpp"));
        json!({ "error": if refused { "error running command" } else { "success" } })
    });
    state.sdr_to_hdr.settle(Mode::Off);
    state.apply_sdr_to_hdr();
    assert_eq!(state.sdr_to_hdr.applied, Mode::Mpv);
    assert!(
        changes
            .lock()
            .expect("recorded commands")
            .ends_with(&mpv_commands())
    );
}

#[test]
fn starting_a_new_file_clears_previous_conversion_without_touching_tone_mapping() {
    let (_fake, mut state, changes) = controller_with_rtx(|_| json!({ "error": "success" }));
    state.sdr_to_hdr.settle(Mode::Mpv);
    state.restart_rtx_check();
    assert_eq!(state.sdr_to_hdr.applied, Mode::Off);
    assert_eq!(
        *changes.lock().expect("recorded commands"),
        vec![
            json!(["vf", "remove", "@sdr-to-hdr"]),
            json!(["set_property", "inverse-tone-mapping", false]),
        ]
    );
}

#[test]
fn toggling_image_subtitles_while_paused_does_not_skip_a_prompt_segment() {
    let (_fake, mut state, changes) = controller_with_rtx(|_| json!({ "error": "success" }));
    state.playback_restarted = true;
    state.last_state.pause = true;
    state.last_state.position_ticks = 150_000_000;
    state.segment_skip_config = SegmentSkipConfig {
        intro: SegmentSkipMode::Prompt,
        ..SegmentSkipConfig::default()
    };
    state.skip_segments = vec![SkipSegment {
        segment_type: SegmentType::Intro,
        start_ticks: 100_000_000,
        end_ticks: 900_000_000,
        triggered: false,
    }];

    state.playback_tracks = vec![subtitle("hdmv_pgs_subtitle", true)];
    state.apply_subtitle_kind();
    state.handle_seek_event();
    state.handle_seeking_property(true);
    state.handle_seeking_property(false);
    state.sdr_to_hdr.clear_refresh_seek_suppression();

    state.last_state.pause = false;
    assert!(!state.maybe_accept_pending_native_seek(160_000_000));
    assert_eq!(*changes.lock().expect("recorded commands"), mpv_commands());
}

#[test]
fn mpv_fallback_saves_and_restores_a_previous_tone_mapping_choice() {
    let (_fake, mut state, changes) = controller_with_rtx(|command| match command[1].as_str() {
        Some("tone-mapping") if command[0] == "get_property" => {
            json!({ "error": "success", "data": "hable" })
        }
        _ => json!({ "error": "success" }),
    });
    state.sdr_to_hdr.image_subtitles = true;
    state.apply_sdr_to_hdr();
    assert_eq!(state.sdr_to_hdr.applied, Mode::Mpv);
    assert_eq!(
        state.sdr_to_hdr.saved_tone_mapping.as_deref(),
        Some("hable")
    );

    state.restart_rtx_check();
    assert_eq!(state.sdr_to_hdr.applied, Mode::Off);
    assert_eq!(state.sdr_to_hdr.saved_tone_mapping, None);
    let mut expected = mpv_commands();
    expected.extend([
        json!(["vf", "remove", "@sdr-to-hdr"]),
        json!(["set_property", "inverse-tone-mapping", false]),
        json!(["set_property", "tone-mapping", "hable"]),
    ]);
    assert_eq!(*changes.lock().expect("recorded commands"), expected);
}
