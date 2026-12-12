use crate::playback::PlayerSnapshot;

use super::should_flush_state_immediately;

fn playing_snapshot(position_ms: f64) -> PlayerSnapshot {
    PlayerSnapshot {
        active: true,
        playback_id: Some(7),
        item_id: Some("item-1".to_string()),
        position_ms,
        duration_ms: Some(600_000.0),
        volume: Some(80),
        ..PlayerSnapshot::default()
    }
}

#[test]
fn discrete_controls_and_seeks_flush_immediately_while_progress_throttles() {
    let base = playing_snapshot(10_000.0);
    assert!(should_flush_state_immediately(None, &base));

    assert!(!should_flush_state_immediately(
        Some(&base),
        &playing_snapshot(10_250.0)
    ));
    assert!(!should_flush_state_immediately(
        Some(&base),
        &playing_snapshot(11_400.0)
    ));

    assert!(should_flush_state_immediately(
        Some(&base),
        &playing_snapshot(12_000.0)
    ));
    assert!(should_flush_state_immediately(
        Some(&base),
        &playing_snapshot(9_500.0)
    ));

    let mut paused = base.clone();
    paused.paused = true;
    assert!(should_flush_state_immediately(Some(&base), &paused));

    let mut paused_seek = paused.clone();
    paused_seek.position_ms = 10_050.0;
    assert!(should_flush_state_immediately(Some(&paused), &paused_seek));

    let mut volume = base.clone();
    volume.volume = Some(60);
    assert!(should_flush_state_immediately(Some(&base), &volume));

    let mut muted = base.clone();
    muted.mute = Some(true);
    assert!(should_flush_state_immediately(Some(&base), &muted));

    let mut buffering = base.clone();
    buffering.diagnostics.buffering = true;
    assert!(should_flush_state_immediately(Some(&base), &buffering));
}
