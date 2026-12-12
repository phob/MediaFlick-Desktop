use super::x11::{X11Surface, update_regions};
use super::*;
use crate::playback::{
    NativeOverlayFrame, NativeOverlayReply, PlaybackRequest, PlayerBackend as PlaybackBackend,
    PlayerCommand, PlayerSnapshot,
};
use crate::preferences::{FullscreenBehavior, PlayerBackend, PlayerPreferences};
use cef::Rect;
use std::sync::Mutex;
use std::sync::mpsc::{self, Sender};
use std::time::Duration;

type OverlayRequest = (
    NativeOverlayFrame,
    Sender<Result<NativeOverlayFrame, String>>,
);

struct BlockingOverlayBackend {
    submissions: Mutex<Sender<OverlayRequest>>,
}

impl PlaybackBackend for BlockingOverlayBackend {
    fn warm(&self, _path: String, _fullscreen: FullscreenBehavior) {}
    fn native_window(&self, _timeout: Duration) -> Option<NativeWindowHandle> {
        None
    }
    fn submit_overlay(&self, frame: NativeOverlayFrame) -> Result<NativeOverlayReply, String> {
        let (reply_tx, reply_rx) = mpsc::channel();
        self.submissions
            .lock()
            .expect("submissions lock")
            .send((frame, reply_tx))
            .expect("record overlay submission");
        Ok(reply_rx)
    }
    fn load(&self, _path: String, _fullscreen: FullscreenBehavior, _request: PlaybackRequest) {}
    fn control(&self, _command: PlayerCommand) {}
    fn stop_and_wait(&self, _timeout: Duration) -> bool {
        true
    }
    fn set_preferences(&self, _preferences: PlayerPreferences) {}
    fn snapshot(&self) -> PlayerSnapshot {
        PlayerSnapshot::default()
    }
    fn shutdown(&self) {}
}

fn test_surface() -> (Rc<X11Surface>, mpsc::Receiver<OverlayRequest>) {
    let (submissions_tx, submissions_rx) = mpsc::channel();
    let (events_tx, _events_rx) = mpsc::channel();
    let playback = Arc::new(PlaybackCoordinator::new(events_tx, move |_| {
        Box::new(BlockingOverlayBackend {
            submissions: Mutex::new(submissions_tx),
        })
    }));
    let settings = AppSettings {
        player_backend: Some(PlayerBackend::Libmpv),
        ..AppSettings::default()
    };
    let state = crate::shell::cef::test_browser_state(Arc::clone(&playback));
    let surface = X11Surface::new(&settings, playback, state);
    (surface, submissions_rx)
}

const TEST_PRESENT_TIMEOUT: Duration = Duration::from_millis(25);
const TEST_RESPONDER_TIMEOUT: Duration = Duration::from_secs(2);

fn set_frame(surface: &X11Surface, fill: u8) {
    surface.frame_size.set((2, 2));
    *surface.frame.borrow_mut() = vec![fill; 2 * 2 * 4];
}

#[test]
fn dirty_updates_clip_to_the_view_and_preserve_unchanged_pixels() {
    let mut frame = vec![0; 24];
    let pixels = vec![255; 24];
    update_regions(
        &mut frame,
        &pixels,
        3,
        2,
        &[
            Rect {
                x: 1,
                y: -1,
                width: 4,
                height: 2,
            },
            Rect {
                x: i32::MAX,
                y: 0,
                width: i32::MAX,
                height: 1,
            },
        ],
    );
    assert_eq!(&frame[..4], &[0; 4]);
    assert_eq!(&frame[4..12], &[255; 8]);
    assert_eq!(&frame[12..], &[0; 12]);
}

#[test]
fn present_regions_timeout_skips_frame_without_closing_the_surface() {
    let (surface, submissions) = test_surface();
    set_frame(&surface, 10);

    surface.present_regions_with_timeout(&[], TEST_PRESENT_TIMEOUT);

    assert!(!surface.closing.get(), "timeout must not close the surface");
    let (first_frame, first_reply) = submissions
        .recv_timeout(Duration::from_secs(1))
        .expect("first overlay submitted");
    assert_eq!(first_frame.pixels[0], 10);

    set_frame(&surface, 20);
    surface.present_regions_with_timeout(&[], TEST_PRESENT_TIMEOUT);
    assert!(
        !surface.closing.get(),
        "busy skip must not close the surface"
    );
    assert!(
        submissions.try_recv().is_err(),
        "busy coordinator should skip without queuing duplicate frames"
    );

    first_reply.send(Ok(first_frame)).expect("complete first");
    surface.present_regions_with_timeout(&[], TEST_PRESENT_TIMEOUT);
    assert!(!surface.closing.get());
    let (second_frame, second_reply) = submissions
        .recv_timeout(Duration::from_secs(1))
        .expect("next frame submitted after recovery");
    assert_eq!(second_frame.pixels[0], 20);
    second_reply
        .send(Ok(second_frame))
        .expect("complete second");
}

#[test]
fn present_regions_composition_error_closes_the_surface() {
    let (surface, submissions) = test_surface();
    set_frame(&surface, 10);
    let handle = std::thread::spawn(move || {
        let (_frame, reply) = submissions
            .recv_timeout(Duration::from_secs(1))
            .expect("overlay submitted");
        let _ = reply.send(Err("overlay-add failed".to_string()));
    });

    surface.present_regions_with_timeout(&[], TEST_RESPONDER_TIMEOUT);
    handle.join().expect("responder finished");

    assert!(surface.closing.get());
}

#[test]
fn present_regions_disconnected_coordinator_closes_the_surface() {
    let (surface, submissions) = test_surface();
    set_frame(&surface, 10);
    let handle = std::thread::spawn(move || {
        let (_frame, reply) = submissions
            .recv_timeout(Duration::from_secs(1))
            .expect("overlay submitted");
        drop(reply);
    });

    surface.present_regions_with_timeout(&[], TEST_RESPONDER_TIMEOUT);
    handle.join().expect("responder finished");

    assert!(surface.closing.get());
}

#[test]
fn in_flight_overlay_flushes_deferred_frame_and_drops_stale_resized_buffer() {
    let (surface, submissions) = test_surface();
    set_frame(&surface, 10);

    surface.present_regions_with_timeout(&[], TEST_PRESENT_TIMEOUT);
    assert!(!surface.closing.get());
    let (first_frame, first_reply) = submissions
        .recv_timeout(Duration::from_secs(1))
        .expect("first overlay submitted");

    surface.frame_size.set((3, 2));
    *surface.frame.borrow_mut() = Vec::new();
    first_reply.send(Ok(first_frame)).expect("complete first");
    assert!(surface.flush_in_flight_overlay());
    assert!(
        surface.frame.borrow().is_empty(),
        "stale-sized frame must not overwrite resized buffer"
    );

    set_frame(&surface, 30);
    surface.present_regions_with_timeout(&[], TEST_PRESENT_TIMEOUT);
    let (second_frame, second_reply) = submissions
        .recv_timeout(Duration::from_secs(1))
        .expect("second overlay submitted");
    set_frame(&surface, 40);
    surface.present_regions_with_timeout(&[], TEST_PRESENT_TIMEOUT);
    assert!(surface.deferred_present.get());

    second_reply
        .send(Ok(second_frame))
        .expect("complete second");
    surface.revealed.set(true);
    let (ready_tx, ready_rx) = mpsc::channel();
    let responder = std::thread::spawn(move || {
        ready_tx.send(()).expect("signal responder ready");
        let (third_frame, third_reply) = submissions
            .recv_timeout(Duration::from_secs(1))
            .expect("deferred overlay flushed");
        assert_eq!(third_frame.pixels[0], 40);
        third_reply.send(Ok(third_frame)).expect("complete third");
    });
    ready_rx
        .recv_timeout(TEST_RESPONDER_TIMEOUT)
        .expect("responder started");
    assert!(surface.flush_in_flight_overlay());
    responder.join().expect("responder finished");
    assert!(!surface.closing.get());
    assert!(!surface.deferred_present.get());
    assert_eq!(surface.frame.borrow().len(), 2 * 2 * 4);
}

#[test]
fn in_flight_overlay_error_closes_the_surface_on_poll() {
    let (surface, submissions) = test_surface();
    set_frame(&surface, 10);

    surface.present_regions_with_timeout(&[], TEST_PRESENT_TIMEOUT);
    assert!(!surface.closing.get());
    let (_frame, reply) = submissions
        .recv_timeout(Duration::from_secs(1))
        .expect("overlay submitted");
    reply
        .send(Err("overlay-add failed".to_string()))
        .expect("send error");

    assert!(!surface.flush_in_flight_overlay());
    assert!(surface.closing.get());
}

#[test]
fn pre_reveal_present_does_not_block_for_present_timeout() {
    let (surface, submissions) = test_surface();
    set_frame(&surface, 10);

    let start = std::time::Instant::now();
    surface.present();
    let elapsed = start.elapsed();

    assert!(
        elapsed < Duration::from_millis(50),
        "pre-reveal present blocked UI thread for {elapsed:?}"
    );
    assert!(!surface.closing.get());
    assert!(surface.in_flight.borrow().is_some());
    let (frame, reply) = submissions
        .recv_timeout(Duration::from_secs(1))
        .expect("overlay submitted");
    reply.send(Ok(frame)).expect("complete overlay");
    assert!(surface.flush_in_flight_overlay());
}

#[test]
fn reveal_drains_in_flight_and_flushes_deferred_frame() {
    let (surface, submissions) = test_surface();
    set_frame(&surface, 10);
    surface.present();
    set_frame(&surface, 20);
    surface.present();
    assert!(surface.deferred_present.get());

    let (ready_tx, ready_rx) = mpsc::channel();
    let responder = std::thread::spawn(move || {
        ready_tx.send(()).expect("signal responder ready");
        let (first, first_reply) = submissions
            .recv_timeout(Duration::from_secs(1))
            .expect("first submitted");
        assert_eq!(first.pixels[0], 10);
        first_reply.send(Ok(first)).expect("complete first");
        let (second, second_reply) = submissions
            .recv_timeout(Duration::from_secs(1))
            .expect("deferred submitted");
        assert_eq!(second.pixels[0], 20);
        second_reply.send(Ok(second)).expect("complete second");
    });

    ready_rx
        .recv_timeout(TEST_RESPONDER_TIMEOUT)
        .expect("responder started");
    assert!(surface.drain_pending_overlay_before_reveal());
    responder.join().expect("responder finished");
    assert!(!surface.closing.get());
    assert!(!surface.deferred_present.get());
}

#[test]
fn reveal_bounds_total_wait_to_single_budget_when_helper_delays_both_frames() {
    let (surface, submissions) = test_surface();
    set_frame(&surface, 10);
    surface.present();
    let (first, first_reply) = submissions
        .recv_timeout(Duration::from_secs(1))
        .expect("first submitted");
    assert_eq!(first.pixels[0], 10);
    set_frame(&surface, 20);
    surface.present();
    assert!(surface.deferred_present.get());

    let (ready_tx, ready_rx) = mpsc::channel();
    let (go_tx, go_rx) = mpsc::channel();
    let (first_sent_tx, first_sent_rx) = mpsc::channel();
    let (second_seen_tx, second_seen_rx) = mpsc::channel();
    let (release_second_tx, release_second_rx) = mpsc::channel();
    let responder = std::thread::spawn(move || {
        ready_tx.send(()).expect("signal responder ready");
        go_rx
            .recv_timeout(TEST_RESPONDER_TIMEOUT)
            .expect("start delayed first reply");
        std::thread::sleep(Duration::from_millis(60));
        first_sent_tx
            .send(std::time::Instant::now())
            .expect("record first reply timestamp");
        first_reply.send(Ok(first)).expect("complete first");

        let (second, second_reply) = submissions
            .recv_timeout(Duration::from_secs(1))
            .expect("second submitted");
        assert_eq!(second.pixels[0], 20);
        second_seen_tx.send(()).expect("signal second seen");
        release_second_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("release second");
        second_reply.send(Ok(second)).expect("complete second");
    });

    ready_rx
        .recv_timeout(TEST_RESPONDER_TIMEOUT)
        .expect("responder started");
    let started = std::time::Instant::now();
    go_tx.send(()).expect("release responder");
    let ok = surface.drain_pending_overlay_with_timeout(Duration::from_millis(120));
    let finished = std::time::Instant::now();
    let elapsed = finished.saturating_duration_since(started);
    let first_sent_at = first_sent_rx
        .recv_timeout(Duration::from_secs(1))
        .expect("first reply timestamp recorded");
    let second_wait = finished.saturating_duration_since(first_sent_at);

    assert!(ok);
    second_seen_rx
        .recv_timeout(Duration::from_secs(1))
        .expect("deferred frame submitted during reveal drain");
    assert!(
        second_wait < Duration::from_millis(100),
        "deferred reveal drain exceeded remaining budget: {second_wait:?}"
    );
    assert!(
        elapsed < Duration::from_millis(175),
        "reveal drain exceeded single shared budget: {elapsed:?}"
    );
    assert!(!surface.closing.get());
    assert!(surface.in_flight.borrow().is_some());

    release_second_tx.send(()).expect("allow second completion");
    responder.join().expect("responder finished");
    assert!(surface.flush_in_flight_overlay());
    assert_eq!(surface.frame.borrow().first().copied(), Some(20));
}

#[test]
fn reveal_preserves_in_flight_and_deferred_when_helper_exceeds_budget() {
    let (surface, submissions) = test_surface();
    set_frame(&surface, 10);
    surface.present();
    set_frame(&surface, 20);
    surface.present();
    assert!(surface.deferred_present.get());

    let (ready_tx, ready_rx) = mpsc::channel();
    let (release_first_tx, release_first_rx) = mpsc::channel();
    let responder = std::thread::spawn(move || {
        ready_tx.send(()).expect("signal responder ready");
        let (first, first_reply) = submissions
            .recv_timeout(Duration::from_secs(1))
            .expect("first submitted");
        assert_eq!(first.pixels[0], 10);
        release_first_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("release first");
        first_reply.send(Ok(first)).expect("complete first");

        let (second, second_reply) = submissions
            .recv_timeout(Duration::from_secs(1))
            .expect("deferred submitted after flush");
        assert_eq!(second.pixels[0], 20);
        second_reply.send(Ok(second)).expect("complete second");
    });

    ready_rx
        .recv_timeout(TEST_RESPONDER_TIMEOUT)
        .expect("responder started");
    let started = std::time::Instant::now();
    let ok = surface.drain_pending_overlay_with_timeout(Duration::from_millis(40));
    let elapsed = started.elapsed();

    assert!(ok);
    assert!(
        elapsed < Duration::from_millis(120),
        "reveal drain exceeded timeout budget: {elapsed:?}"
    );
    assert!(!surface.closing.get());
    assert!(surface.in_flight.borrow().is_some());
    assert!(surface.deferred_present.get());

    release_first_tx.send(()).expect("allow first completion");
    let flush_deadline = std::time::Instant::now() + Duration::from_secs(1);
    while surface.in_flight.borrow().is_some() || surface.deferred_present.get() {
        assert!(surface.flush_in_flight_overlay());
        assert!(
            std::time::Instant::now() < flush_deadline,
            "timed out waiting for deferred frame flush"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    responder.join().expect("responder finished");
    assert_eq!(surface.frame.borrow().first().copied(), Some(20));
}
