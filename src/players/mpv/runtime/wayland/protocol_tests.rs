use std::os::unix::net::UnixStream;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::thread;
use std::time::{Duration, Instant};

use wayland_client::globals::{GlobalListContents, registry_queue_init};
use wayland_client::protocol::{wl_compositor, wl_registry, wl_surface};
use wayland_client::{Connection, Dispatch, QueueHandle, delegate_noop};
use wayland_protocols::wp::viewporter::client::{
    wp_viewport as c_wp_viewport, wp_viewporter as c_wp_viewporter,
};
use wayland_protocols::xdg::shell::client::{
    xdg_surface as c_xdg_surface, xdg_toplevel as c_xdg_toplevel, xdg_wm_base as c_xdg_wm_base,
};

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

#[derive(Default)]
struct ViewportHelperClient;

impl Dispatch<wl_registry::WlRegistry, GlobalListContents> for ViewportHelperClient {
    fn event(
        _: &mut Self,
        _: &wl_registry::WlRegistry,
        _: wl_registry::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}

delegate_noop!(ViewportHelperClient: ignore wl_compositor::WlCompositor);
delegate_noop!(ViewportHelperClient: ignore wl_surface::WlSurface);
delegate_noop!(ViewportHelperClient: ignore c_xdg_wm_base::XdgWmBase);
delegate_noop!(ViewportHelperClient: ignore c_xdg_surface::XdgSurface);
delegate_noop!(ViewportHelperClient: ignore c_xdg_toplevel::XdgToplevel);
delegate_noop!(ViewportHelperClient: ignore c_wp_viewporter::WpViewporter);
delegate_noop!(ViewportHelperClient: ignore c_wp_viewport::WpViewport);

fn approx_source(got: (f64, f64, f64, f64), expected: (f64, f64, f64, f64)) -> bool {
    (got.0 - expected.0).abs() < 0.01
        && (got.1 - expected.1).abs() < 0.01
        && (got.2 - expected.2).abs() < 0.01
        && (got.3 - expected.3).abs() < 0.01
}

struct ViewportHelperHandles {
    _conn: Connection,
    _compositor: wl_compositor::WlCompositor,
    _wm_base: c_xdg_wm_base::XdgWmBase,
    _viewporter: c_wp_viewporter::WpViewporter,
    _video_surface: wl_surface::WlSurface,
    _video_vp: c_wp_viewport::WpViewport,
    _cursor_surface: wl_surface::WlSurface,
    _xdg_surface: c_xdg_surface::XdgSurface,
    _toplevel: c_xdg_toplevel::XdgToplevel,
}

fn send_helper_viewport_sequence(host: &super::WaylandHost) -> ViewportHelperHandles {
    let socket = UnixStream::from(host.create_helper_socket().unwrap());
    let conn = Connection::from_socket(socket).unwrap();
    let (globals, mut queue) = registry_queue_init::<ViewportHelperClient>(&conn).unwrap();
    let qh = queue.handle();
    let mut client = ViewportHelperClient;

    let compositor: wl_compositor::WlCompositor = globals.bind(&qh, 4..=4, ()).unwrap();
    let wm_base: c_xdg_wm_base::XdgWmBase = globals.bind(&qh, 1..=1, ()).unwrap();
    let viewporter: c_wp_viewporter::WpViewporter = globals.bind(&qh, 1..=1, ()).unwrap();

    let video_surface = compositor.create_surface(&qh, ());
    let video_vp = viewporter.get_viewport(&video_surface, &qh, ());
    let cursor_surface = compositor.create_surface(&qh, ());
    let cursor_vp = viewporter.get_viewport(&cursor_surface, &qh, ());
    let xdg_surface = wm_base.get_xdg_surface(&video_surface, &qh, ());
    let toplevel = xdg_surface.get_toplevel(&qh, ());

    video_vp.set_destination(0, 0);
    video_vp.set_destination(-2, 100);
    video_vp.set_destination(100, 0);
    video_vp.set_source(0.0, 0.0, 0.0, 100.0);
    video_vp.set_source(-1.0, 0.0, 100.0, 100.0);
    video_vp.set_destination(1280, 720);
    cursor_vp.set_destination(24, 24);
    cursor_vp.destroy();
    video_vp.set_destination(640, 360);
    video_vp.set_source(0.0, 0.0, 1280.0, 720.0);
    video_vp.set_destination(-1, -1);
    video_vp.set_source(-1.0, -1.0, -1.0, -1.0);

    queue.roundtrip(&mut client).unwrap();
    ViewportHelperHandles {
        _conn: conn,
        _compositor: compositor,
        _wm_base: wm_base,
        _viewporter: viewporter,
        _video_surface: video_surface,
        _video_vp: video_vp,
        _cursor_surface: cursor_surface,
        _xdg_surface: xdg_surface,
        _toplevel: toplevel,
    }
}

fn wait_for_helper_viewport_sequence(srv: &TestServerHarness) {
    srv.wait_for("video viewport unset forwarded", |r| {
        let Some(video_surface) = r
            .viewport_destinations
            .iter()
            .find(|(_, w, h)| *w == 640 && *h == 360)
            .map(|(surface, _, _)| surface)
        else {
            return false;
        };
        let mut video_dests = r
            .viewport_destinations
            .iter()
            .filter(|(surface, _, _)| surface == video_surface)
            .map(|(_, w, h)| (*w, *h));
        let dest_ok = video_dests.any(|d| d == (1280, 720))
            && video_dests.any(|d| d == (640, 360))
            && video_dests.any(|d| d == (-1, -1));
        dest_ok
            && r.viewport_sources
                .iter()
                .position(|(_, x, y, w, h)| {
                    approx_source((*x, *y, *w, *h), (0.0, 0.0, 1280.0, 720.0))
                })
                .is_some_and(|idx| {
                    r.viewport_sources[idx + 1..].iter().any(|(_, x, y, w, h)| {
                        approx_source((*x, *y, *w, *h), (-1.0, -1.0, -1.0, -1.0))
                    })
                })
    });
}

#[test]
fn helper_viewport_filters_invalid_bounds_and_non_video_surfaces() {
    let (srv, host) = TestServerHarness::start(DmaBufMode::CreateImmediately, None);
    let _ui = srv.ui_surface();
    let helper_client = send_helper_viewport_sequence(&host);
    wait_for_helper_viewport_sequence(&srv);

    let rec = srv.recorded.lock().unwrap();
    let all_dests: Vec<(i32, i32)> = rec
        .viewport_destinations
        .iter()
        .map(|(_, w, h)| (*w, *h))
        .collect();
    let video_surface = rec
        .viewport_destinations
        .iter()
        .find(|(_, w, h)| *w == 640 && *h == 360)
        .map(|(surface, _, _)| surface.clone())
        .expect("host video viewport destination (640, 360) missing");
    let video_dests: Vec<(i32, i32)> = rec
        .viewport_destinations
        .iter()
        .filter(|(surface, _, _)| *surface == video_surface)
        .map(|(_, w, h)| (*w, *h))
        .collect();
    let sources: Vec<(f64, f64, f64, f64)> = rec
        .viewport_sources
        .iter()
        .map(|(_, x, y, w, h)| (*x, *y, *w, *h))
        .collect();
    drop(rec);
    drop(helper_client);

    let idx = video_dests
        .iter()
        .position(|&d| d == (1280, 720))
        .expect("video viewport destination (1280, 720) missing");
    assert_eq!(
        video_dests.get(idx + 1),
        Some(&(640, 360)),
        "cursor viewport ops must not emit host video viewport updates: {video_dests:?}"
    );
    assert!(
        video_dests[idx + 2..].contains(&(-1, -1)),
        "explicit video viewport unset must reach host: {video_dests:?}"
    );
    assert!(
        !all_dests.contains(&(0, 0)),
        "zero destination must not reach host: {all_dests:?}"
    );
    assert!(
        !all_dests.contains(&(-2, 100)),
        "negative destination must not reach host: {all_dests:?}"
    );
    assert!(
        !all_dests.contains(&(100, 0)),
        "partial zero destination must not reach host: {all_dests:?}"
    );
    assert!(
        !all_dests.contains(&(24, 24)),
        "cursor viewport must not reach host video viewport: {all_dests:?}"
    );

    assert!(
        sources
            .iter()
            .any(|s| approx_source(*s, (0.0, 0.0, 1280.0, 720.0)))
    );
    assert!(
        sources
            .iter()
            .any(|s| approx_source(*s, (-1.0, -1.0, -1.0, -1.0)))
    );
    assert!(
        sources.iter().all(|s| {
            approx_source(*s, (-1.0, -1.0, -1.0, -1.0))
                || (s.0 >= 0.0 && s.1 >= 0.0 && s.2 > 0.0 && s.3 > 0.0)
        }),
        "invalid viewport source reached host: {sources:?}"
    );
}
