use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::thread;
use std::time::{Duration, Instant};

use super::test_server::{
    AttachState, BufferKind, DmaBufMode, TestServerHarness, dummy_dmabuf_plane, wait_ui_event,
};
use super::{
    WaylandFramePayload, WaylandSlotLease, WaylandSurfaceRole, WaylandUiCommand, WaylandUiEvent,
};

#[test]
fn dmabuf_feedback_main_device_sets_render_node_rdev() {
    let expected_rdev = (226_u64 << 8) | 129_u64;
    let (_srv, host) = TestServerHarness::start(DmaBufMode::CreateImmediately, Some(expected_rdev));
    let ui = host.ui_handle();
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if ui.main_device_rdev() == Some(expected_rdev) {
            return;
        }
        thread::sleep(Duration::from_millis(5));
    }
    panic!(
        "expected main_device_rdev={expected_rdev:?}, got {:?}",
        ui.main_device_rdev()
    );
}

#[test]
fn compositor_dmabuf_rejection_falls_back_to_shm_without_protocol_error() {
    let (srv, host) = TestServerHarness::start(DmaBufMode::FailAlways, None);
    let ui_surface = srv.ui_surface();

    let in_use = Arc::new(AtomicBool::new(false));
    let lease = WaylandSlotLease::acquire(&in_use);
    let ui = host.ui_handle();
    ui.send(WaylandUiCommand::Present {
        role: WaylandSurfaceRole::View,
        logical_width: 4,
        logical_height: 4,
        x: 0,
        y: 0,
        payload: WaylandFramePayload::DmaBuf {
            width: 4,
            height: 4,
            fourcc: 0x3432_5241,
            modifier: 0,
            planes: vec![dummy_dmabuf_plane()],
            lease,
        },
    });
    wait_ui_event(&host, "DmaBufRejected for View", |ev| {
        matches!(ev, WaylandUiEvent::DmaBufRejected)
    });

    ui.send(WaylandUiCommand::Present {
        role: WaylandSurfaceRole::View,
        logical_width: 4,
        logical_height: 4,
        x: 0,
        y: 0,
        payload: WaylandFramePayload::Shm {
            width: 4,
            height: 4,
            pixels: vec![0xff; 64],
        },
    });
    srv.wait_for("Shm View commit", |r| {
        !r.disconnected
            && r.commits.iter().any(|c| {
                c.surface == ui_surface
                    && matches!(c.attached, AttachState::Attached(_, BufferKind::Shm))
            })
    });
    assert!(!srv.recorded.lock().unwrap().disconnected);
}

#[test]
fn popup_present_sets_subsurface_position_and_commits_parent_ui_surface() {
    let (srv, host) = TestServerHarness::start(DmaBufMode::CreateImmediately, None);
    let ui_surface = srv.ui_surface();

    host.ui_handle().send(WaylandUiCommand::Present {
        role: WaylandSurfaceRole::Popup,
        logical_width: 100,
        logical_height: 50,
        x: 120,
        y: 240,
        payload: WaylandFramePayload::Shm {
            width: 100,
            height: 50,
            pixels: vec![0xaa; 100 * 50 * 4],
        },
    });

    srv.wait_for(
        "popup subsurface positioned and committed with parent",
        |r| {
            let Some(popup_surface) = r.children_of(&ui_surface).pop() else {
                return false;
            };
            let popup_surface = &popup_surface;
            let positioned = r
                .subsurface_positions
                .iter()
                .any(|(s, x, y)| s == popup_surface && *x == 120 && *y == 240);
            let popup_idx = r.commits.iter().position(|c| {
                c.surface == *popup_surface
                    && matches!(c.attached, AttachState::Attached(_, BufferKind::Shm))
            });
            positioned
                && popup_idx
                    .is_some_and(|idx| r.commits[idx + 1..].iter().any(|c| c.surface == ui_surface))
        },
    );
}

#[test]
fn hide_popup_before_late_dmabuf_created_destroys_buffer_without_remapping() {
    let (mut srv, host) = TestServerHarness::start(DmaBufMode::HoldDeferred, None);
    let ui_surface = srv.ui_surface();
    let ui = host.ui_handle();

    ui.send(WaylandUiCommand::Present {
        role: WaylandSurfaceRole::Popup,
        logical_width: 20,
        logical_height: 20,
        x: 10,
        y: 20,
        payload: WaylandFramePayload::Shm {
            width: 20,
            height: 20,
            pixels: vec![0x11; 20 * 20 * 4],
        },
    });
    srv.wait_for("initial Shm popup mapped", |r| {
        r.children_of(&ui_surface).iter().any(|popup_surface| {
            r.commits.iter().any(|c| {
                c.surface == *popup_surface
                    && matches!(c.attached, AttachState::Attached(_, BufferKind::Shm))
            })
        })
    });
    let popup_surface = srv.recorded.lock().unwrap().children_of(&ui_surface)[0].clone();

    let in_use = Arc::new(AtomicBool::new(false));
    let lease = WaylandSlotLease::acquire(&in_use);
    ui.send(WaylandUiCommand::Present {
        role: WaylandSurfaceRole::Popup,
        logical_width: 4,
        logical_height: 4,
        x: 10,
        y: 20,
        payload: WaylandFramePayload::DmaBuf {
            width: 4,
            height: 4,
            fourcc: 0x3432_5241,
            modifier: 0,
            planes: vec![dummy_dmabuf_plane()],
            lease,
        },
    });
    srv.wait_for("popup dmabuf params queued before Created", |r| {
        r.deferred_dmabuf_count == 1
    });

    ui.send(WaylandUiCommand::HidePopup);
    srv.wait_for_popup_hidden(&popup_surface, &ui_surface);

    let commits_before_created = srv.recorded.lock().unwrap().commits.len();
    srv.release_deferred();
    srv.wait_for("late dmabuf buffer created and destroyed", |r| {
        r.created_deferred_buffers
            .first()
            .is_some_and(|id| r.destroyed_buffers.contains(id))
    });
    thread::sleep(Duration::from_millis(50));

    let (remapped, disconnected) = {
        let rec = srv.recorded.lock().unwrap();
        let remapped = rec.commits[commits_before_created..].iter().any(|c| {
            c.surface == popup_surface && matches!(c.attached, AttachState::Attached(_, _))
        });
        (remapped, rec.disconnected)
    };
    assert!(
        !remapped,
        "late Created buffer must never re-map a hidden popup"
    );
    assert!(!disconnected);
}

#[test]
fn hide_popup_before_late_dmabuf_failed_does_not_disable_view_dmabuf() {
    let (mut srv, host) = TestServerHarness::start(DmaBufMode::HoldDeferred, None);
    let ui_surface = srv.ui_surface();
    let ui = host.ui_handle();

    ui.send(WaylandUiCommand::Present {
        role: WaylandSurfaceRole::Popup,
        logical_width: 20,
        logical_height: 20,
        x: 10,
        y: 20,
        payload: WaylandFramePayload::Shm {
            width: 20,
            height: 20,
            pixels: vec![0x11; 20 * 20 * 4],
        },
    });
    srv.wait_for("initial Shm popup mapped", |r| {
        !r.children_of(&ui_surface).is_empty()
    });
    let popup_surface = srv.recorded.lock().unwrap().children_of(&ui_surface)[0].clone();

    let popup_in_use = Arc::new(AtomicBool::new(false));
    ui.send(WaylandUiCommand::Present {
        role: WaylandSurfaceRole::Popup,
        logical_width: 4,
        logical_height: 4,
        x: 10,
        y: 20,
        payload: WaylandFramePayload::DmaBuf {
            width: 4,
            height: 4,
            fourcc: 0x3432_5241,
            modifier: 0,
            planes: vec![dummy_dmabuf_plane()],
            lease: WaylandSlotLease::acquire(&popup_in_use),
        },
    });
    srv.wait_for("popup dmabuf params queued", |r| {
        r.deferred_dmabuf_count == 1
    });

    ui.send(WaylandUiCommand::HidePopup);
    srv.wait_for_popup_hidden(&popup_surface, &ui_surface);
    srv.fail_deferred_and_allow_dmabuf();
    srv.wait_for("deferred popup dmabuf cleared after failure", |r| {
        r.deferred_dmabuf_count == 0
    });
    thread::sleep(Duration::from_millis(50));

    let rejected = ui
        .drain_events()
        .into_iter()
        .any(|ev| matches!(ev, WaylandUiEvent::DmaBufRejected));
    assert!(
        !rejected,
        "late Failed on dismissed popup must not trigger DmaBufRejected"
    );

    let view_in_use = Arc::new(AtomicBool::new(false));
    ui.send(WaylandUiCommand::Present {
        role: WaylandSurfaceRole::View,
        logical_width: 4,
        logical_height: 4,
        x: 0,
        y: 0,
        payload: WaylandFramePayload::DmaBuf {
            width: 4,
            height: 4,
            fourcc: 0x3432_5241,
            modifier: 0,
            planes: vec![dummy_dmabuf_plane()],
            lease: WaylandSlotLease::acquire(&view_in_use),
        },
    });
    srv.wait_for(
        "view DMA-BUF commit succeeds after dismissed popup failure",
        |r| {
            !r.disconnected
                && r.commits.iter().any(|c| {
                    c.surface == ui_surface
                        && matches!(c.attached, AttachState::Attached(_, BufferKind::DmaBuf))
                })
        },
    );
}
