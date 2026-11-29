use std::os::unix::net::UnixStream;
use std::thread;
use std::time::Duration;

use wayland_client::globals::{GlobalListContents, registry_queue_init};
use wayland_client::protocol::{wl_compositor, wl_registry, wl_surface};
use wayland_client::{Connection, Dispatch, QueueHandle, delegate_noop};
use wayland_protocols::wp::cursor_shape::v1::server::wp_cursor_shape_device_v1::Shape;
use wayland_protocols::xdg::decoration::zv1::server::zxdg_toplevel_decoration_v1::Mode;
use wayland_protocols::xdg::shell::client::{
    xdg_surface as c_xdg_surface, xdg_toplevel as c_xdg_toplevel, xdg_wm_base as c_xdg_wm_base,
};
use wayland_protocols::xdg::shell::server::xdg_toplevel::State;
use wayland_server::backend::ObjectId;

use super::test_server::{
    AttachState, BufferKind, DmaBufMode, PointerInput, RecordedServer, ServerConfig, ServerControl,
    TestServerHarness, ToplevelRequest, wait_ui_event,
};
use super::{WaylandHost, WaylandUiCommand, WaylandUiEvent};

const TITLEBAR: i32 = 38;
const CLOSE: (f64, f64) = (1257.0, 19.0);
const MAXIMIZE: (f64, f64) = (1223.0, 19.0);
const MINIMIZE: (f64, f64) = (1189.0, 19.0);
const EMPTY: (f64, f64) = (400.0, 20.0);
const BTN_LEFT: u32 = 0x110;
const BTN_RIGHT: u32 = 0x111;

struct Stack {
    video: ObjectId,
    titlebar: ObjectId,
    ui: ObjectId,
}

fn start(decoration: Option<Mode>) -> (TestServerHarness, WaylandHost, Stack) {
    let (srv, host) = TestServerHarness::start_with(ServerConfig {
        dmabuf_mode: DmaBufMode::CreateImmediately,
        main_device_rdev: None,
        decoration,
    });
    let ui = srv.ui_surface();
    let rec = srv.recorded.lock().unwrap();
    let titlebar = rec
        .placed_above
        .iter()
        .find(|(above, _)| *above == ui)
        .map(|(_, below)| below.clone())
        .unwrap();
    let video = rec
        .placed_above
        .iter()
        .find(|(above, _)| *above == titlebar)
        .map(|(_, below)| below.clone())
        .unwrap();
    drop(rec);
    (
        srv,
        host,
        Stack {
            video,
            titlebar,
            ui,
        },
    )
}

fn titlebar_frames(r: &RecordedServer, stack: &Stack) -> usize {
    r.commits_attached(&stack.titlebar, BufferKind::Shm).len()
}

fn titlebar_shown(r: &RecordedServer, stack: &Stack) -> bool {
    matches!(
        r.last_attach(&stack.titlebar),
        Some(AttachState::Attached(serial, BufferKind::Shm))
            if r.shm_buffer_sizes.get(&serial) == Some(&(1280, TITLEBAR))
    )
}

fn content_at(r: &RecordedServer, stack: &Stack, top: i32) -> bool {
    r.last_position(&stack.ui) == Some((0, top)) && r.last_position(&stack.video) == Some((0, top))
}

fn pointer(srv: &mut TestServerHarness, surface: &ObjectId, input: PointerInput) {
    srv.send(ServerControl::Pointer(surface.clone(), input));
}

fn click(srv: &mut TestServerHarness, surface: &ObjectId, at: (f64, f64), button: u32) {
    pointer(srv, surface, PointerInput::Enter { x: at.0, y: at.1 });
    pointer(
        srv,
        surface,
        PointerInput::Button {
            button,
            pressed: true,
        },
    );
    pointer(
        srv,
        surface,
        PointerInput::Button {
            button,
            pressed: false,
        },
    );
}

fn requested(srv: &TestServerHarness, label: &str, wanted: &ToplevelRequest) {
    srv.wait_for(label, |r| r.toplevel_requests.contains(wanted));
}

#[test]
fn without_decoration_manager_the_titlebar_sits_between_video_and_ui() {
    let (srv, host, stack) = start(None);
    srv.wait_for(
        "38px titlebar buffer committed, content moved below it",
        |r| titlebar_shown(r, &stack) && content_at(r, &stack, TITLEBAR),
    );
    let rec = srv.recorded.lock().unwrap();
    assert_eq!(rec.last_position(&stack.titlebar), Some((0, 0)));
    let viewport = |surface: &ObjectId| {
        rec.viewport_destinations
            .iter()
            .rev()
            .find(|(s, _, _)| s == surface)
            .map(|(_, w, h)| (*w, *h))
    };
    assert_eq!(viewport(&stack.titlebar), Some((1280, TITLEBAR)));
    assert_eq!(viewport(&stack.ui), Some((1280, 720 - TITLEBAR)));
    assert!(rec.toplevel_requests.contains(&ToplevelRequest::SetAppId(
        "io.github.phob.MediaFlickDesktop".to_string()
    )));
    drop(rec);
    wait_ui_event(&host, "Configure carries outer and content heights", |ev| {
        matches!(
            ev,
            WaylandUiEvent::Configure {
                width: 1280,
                height: 720,
                content_height: 682,
                ..
            }
        )
    });
}

#[test]
fn client_side_decoration_reply_keeps_the_titlebar() {
    let (srv, _host, stack) = start(Some(Mode::ClientSide));
    srv.wait_for("titlebar shown under ClientSide", |r| {
        titlebar_shown(r, &stack) && content_at(r, &stack, TITLEBAR)
    });
}

#[test]
fn server_side_decoration_hides_the_titlebar_and_follows_mode_changes() {
    let (mut srv, host, stack) = start(Some(Mode::ServerSide));
    srv.wait_for("content at the window origin", |r| content_at(r, &stack, 0));
    wait_ui_event(&host, "content fills the window", |ev| {
        matches!(
            ev,
            WaylandUiEvent::Configure {
                height: 720,
                content_height: 720,
                ..
            }
        )
    });
    thread::sleep(Duration::from_millis(50));
    assert!(!titlebar_shown(&srv.recorded.lock().unwrap(), &stack));
    srv.send(ServerControl::Decoration(Mode::ClientSide));
    srv.wait_for("titlebar appears after switching to ClientSide", |r| {
        titlebar_shown(r, &stack) && content_at(r, &stack, TITLEBAR)
    });
    srv.send(ServerControl::Decoration(Mode::ServerSide));
    srv.wait_for("titlebar detached after switching back", |r| {
        r.last_attach(&stack.titlebar) == Some(AttachState::Detached) && content_at(r, &stack, 0)
    });
}

#[test]
fn fullscreen_hides_the_titlebar_and_leaving_it_restores_it() {
    let (mut srv, host, stack) = start(None);
    srv.wait_for("titlebar shown", |r| titlebar_shown(r, &stack));
    srv.send(ServerControl::Configure {
        width: 1920,
        height: 1080,
        states: vec![State::Fullscreen, State::Activated],
    });
    srv.wait_for("titlebar detached in fullscreen", |r| {
        r.last_attach(&stack.titlebar) == Some(AttachState::Detached) && content_at(r, &stack, 0)
    });
    wait_ui_event(&host, "fullscreen content fills the output", |ev| {
        matches!(
            ev,
            WaylandUiEvent::Configure {
                height: 1080,
                content_height: 1080,
                fullscreen: true,
                ..
            }
        )
    });
    srv.send(ServerControl::Configure {
        width: 1280,
        height: 720,
        states: vec![State::Activated],
    });
    srv.wait_for("titlebar restored after fullscreen", |r| {
        titlebar_shown(r, &stack) && content_at(r, &stack, TITLEBAR)
    });
}

fn menu_requested(r: &RecordedServer) -> bool {
    r.toplevel_requests
        .iter()
        .any(|q| matches!(q, ToplevelRequest::ShowWindowMenu { x: 400, y: 20, serial } if r.button_serials.contains(serial)))
}

fn no_close_event(host: &WaylandHost) -> bool {
    !host
        .ui_handle()
        .drain_events()
        .iter()
        .any(|ev| matches!(ev, WaylandUiEvent::CloseRequested))
}

#[test]
fn close_button_requests_close_only_when_released_inside_it() {
    let (mut srv, host, stack) = start(None);
    srv.wait_for("titlebar shown", |r| titlebar_shown(r, &stack));
    let tb = &stack.titlebar;
    pointer(
        &mut srv,
        tb,
        PointerInput::Enter {
            x: CLOSE.0,
            y: CLOSE.1,
        },
    );
    pointer(
        &mut srv,
        tb,
        PointerInput::Button {
            button: BTN_LEFT,
            pressed: true,
        },
    );
    pointer(
        &mut srv,
        tb,
        PointerInput::Motion {
            x: EMPTY.0,
            y: EMPTY.1,
        },
    );
    pointer(
        &mut srv,
        tb,
        PointerInput::Button {
            button: BTN_LEFT,
            pressed: false,
        },
    );
    click(&mut srv, tb, EMPTY, BTN_RIGHT);
    srv.wait_for(
        "window menu at the pointer with the press serial",
        menu_requested,
    );
    assert!(
        no_close_event(&host),
        "a press dragged off Close must not close"
    );
    click(&mut srv, tb, CLOSE, BTN_LEFT);
    wait_ui_event(&host, "CloseRequested after a click on Close", |ev| {
        matches!(ev, WaylandUiEvent::CloseRequested)
    });
}

#[test]
fn minimize_and_maximize_buttons_drive_the_toplevel() {
    let (mut srv, _host, stack) = start(None);
    srv.wait_for("titlebar shown", |r| titlebar_shown(r, &stack));
    let tb = &stack.titlebar;
    click(&mut srv, tb, MINIMIZE, BTN_LEFT);
    requested(&srv, "set_minimized", &ToplevelRequest::SetMinimized);
    click(&mut srv, tb, MAXIMIZE, BTN_LEFT);
    requested(&srv, "set_maximized", &ToplevelRequest::SetMaximized);
    let frames = titlebar_frames(&srv.recorded.lock().unwrap(), &stack);
    srv.send(ServerControl::Configure {
        width: 1280,
        height: 720,
        states: vec![State::Maximized, State::Activated],
    });
    srv.wait_for("restore icon redraw after maximize", |r| {
        titlebar_frames(r, &stack) > frames
    });
    click(&mut srv, tb, MAXIMIZE, BTN_LEFT);
    requested(&srv, "unset_maximized", &ToplevelRequest::UnsetMaximized);
}

#[test]
fn empty_titlebar_double_click_drag_and_borders_reach_the_compositor() {
    let (mut srv, host, stack) = start(None);
    srv.wait_for("titlebar shown", |r| titlebar_shown(r, &stack));
    let tb = &stack.titlebar;
    click(&mut srv, tb, EMPTY, BTN_LEFT);
    click(&mut srv, tb, EMPTY, BTN_LEFT);
    requested(
        &srv,
        "double click maximizes",
        &ToplevelRequest::SetMaximized,
    );
    pointer(&mut srv, tb, PointerInput::Motion { x: 700.0, y: 20.0 });
    pointer(
        &mut srv,
        tb,
        PointerInput::Button {
            button: BTN_LEFT,
            pressed: true,
        },
    );
    pointer(&mut srv, tb, PointerInput::Motion { x: 702.0, y: 21.0 });
    pointer(&mut srv, tb, PointerInput::Motion { x: 706.0, y: 20.0 });
    srv.wait_for("drag past 4px starts move with the press serial", |r| {
        r.toplevel_requests
            .iter()
            .any(|q| matches!(q, ToplevelRequest::Move { serial } if r.button_serials.last() == Some(serial)))
    });
    pointer(
        &mut srv,
        tb,
        PointerInput::Button {
            button: BTN_LEFT,
            pressed: false,
        },
    );
    pointer(&mut srv, tb, PointerInput::Motion { x: 640.0, y: 2.0 });
    srv.wait_for("top border shows the north resize cursor", |r| {
        r.cursor_shapes.last() == Some(&(Shape::NResize as u32))
    });
    pointer(
        &mut srv,
        tb,
        PointerInput::Button {
            button: BTN_LEFT,
            pressed: true,
        },
    );
    srv.wait_for("top border resizes", |r| {
        r.toplevel_requests
            .iter()
            .any(|q| matches!(q, ToplevelRequest::Resize { edge: 1, .. }))
    });
    pointer(&mut srv, tb, PointerInput::Leave);
    let ui = &stack.ui;
    pointer(&mut srv, ui, PointerInput::Enter { x: 2.0, y: 300.0 });
    srv.wait_for("left edge shows the west resize cursor", |r| {
        r.cursor_shapes.last() == Some(&(Shape::WResize as u32))
    });
    pointer(
        &mut srv,
        ui,
        PointerInput::Button {
            button: BTN_LEFT,
            pressed: true,
        },
    );
    srv.wait_for("left content edge resizes", |r| {
        r.toplevel_requests
            .iter()
            .any(|q| matches!(q, ToplevelRequest::Resize { edge: 4, .. }))
    });
    pointer(&mut srv, ui, PointerInput::Motion { x: 300.0, y: 300.0 });
    srv.wait_for(
        "cursor returns to the page cursor inside the content",
        |r| r.cursor_shapes.last() == Some(&(Shape::Default as u32)),
    );
    wait_ui_event(
        &host,
        "content motion reaches CEF in content coordinates",
        |ev| {
            matches!(
                ev,
                WaylandUiEvent::PointerMove {
                    x: 300,
                    y: 300,
                    leave: false,
                    ..
                }
            )
        },
    );
}

#[test]
fn titlebar_pointer_input_stays_out_of_cef_and_hover_redraws() {
    let (mut srv, host, stack) = start(None);
    srv.wait_for("titlebar shown", |r| titlebar_shown(r, &stack));
    let _ = host.ui_handle().drain_events();
    let tb = &stack.titlebar;
    let frames = titlebar_frames(&srv.recorded.lock().unwrap(), &stack);
    pointer(
        &mut srv,
        tb,
        PointerInput::Enter {
            x: MINIMIZE.0,
            y: MINIMIZE.1,
        },
    );
    srv.wait_for("hover redraw", |r| titlebar_frames(r, &stack) == frames + 1);
    pointer(&mut srv, tb, PointerInput::Leave);
    srv.wait_for("leave redraw", |r| titlebar_frames(r, &stack) == frames + 2);
    let forwarded = host.ui_handle().drain_events().into_iter().any(|ev| {
        matches!(
            ev,
            WaylandUiEvent::PointerMove { .. } | WaylandUiEvent::PointerButton { .. }
        )
    });
    assert!(!forwarded, "titlebar pointer events must not reach CEF");
    host.ui_handle().send(WaylandUiCommand::ConfigureWindow {
        title: "Another title".to_string(),
        width: 1280,
        height: 720,
        maximized: false,
    });
    srv.wait_for("title change redraws the titlebar", |r| {
        titlebar_frames(r, &stack) == frames + 3
            && r.toplevel_requests
                .contains(&ToplevelRequest::SetTitle("Another title".to_string()))
    });
}

#[derive(Default)]
struct HelperClient {
    configured: Option<(i32, i32)>,
}

impl Dispatch<wl_registry::WlRegistry, GlobalListContents> for HelperClient {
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

delegate_noop!(HelperClient: ignore wl_compositor::WlCompositor);
delegate_noop!(HelperClient: ignore wl_surface::WlSurface);
delegate_noop!(HelperClient: ignore c_xdg_wm_base::XdgWmBase);
delegate_noop!(HelperClient: ignore c_xdg_surface::XdgSurface);

impl Dispatch<c_xdg_toplevel::XdgToplevel, ()> for HelperClient {
    fn event(
        state: &mut Self,
        _: &c_xdg_toplevel::XdgToplevel,
        event: c_xdg_toplevel::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let c_xdg_toplevel::Event::Configure { width, height, .. } = event {
            state.configured = Some((width, height));
        }
    }
}

#[test]
fn player_helper_is_configured_to_the_content_rect_below_the_titlebar() {
    let (srv, host, stack) = start(None);
    srv.wait_for("titlebar shown", |r| titlebar_shown(r, &stack));
    let socket = UnixStream::from(host.create_helper_socket().unwrap());
    let conn = Connection::from_socket(socket).unwrap();
    let (globals, mut queue) = registry_queue_init::<HelperClient>(&conn).unwrap();
    let qh = queue.handle();
    let mut client = HelperClient::default();
    let compositor: wl_compositor::WlCompositor = globals.bind(&qh, 4..=4, ()).unwrap();
    let wm_base: c_xdg_wm_base::XdgWmBase = globals.bind(&qh, 1..=1, ()).unwrap();
    let surface = compositor.create_surface(&qh, ());
    let xdg = wm_base.get_xdg_surface(&surface, &qh, ());
    let _toplevel = xdg.get_toplevel(&qh, ());
    queue.roundtrip(&mut client).unwrap();
    assert_eq!(client.configured, Some((1280, 720 - TITLEBAR)));
}

#[test]
fn replaced_titlebar_buffers_and_their_pools_are_destroyed_on_release() {
    let (mut srv, _host, stack) = start(None);
    srv.wait_for("titlebar shown", |r| titlebar_shown(r, &stack));
    let first = srv
        .recorded
        .lock()
        .unwrap()
        .commits_attached(&stack.titlebar, BufferKind::Shm)[0];
    pointer(
        &mut srv,
        &stack.titlebar,
        PointerInput::Enter {
            x: MINIMIZE.0,
            y: MINIMIZE.1,
        },
    );
    srv.wait_for("replaced titlebar buffer and its pool destroyed", |r| {
        titlebar_frames(r, &stack) >= 2
            && r.destroyed_buffers.contains(&first)
            && r.shm_buffer_pools
                .get(&first)
                .is_some_and(|pool| r.destroyed_pools.contains(pool))
    });
    let current_destroyed = {
        let rec = srv.recorded.lock().unwrap();
        let current = *rec
            .commits_attached(&stack.titlebar, BufferKind::Shm)
            .last()
            .unwrap();
        rec.destroyed_buffers.contains(&current)
    };
    assert!(
        !current_destroyed,
        "the shown titlebar buffer must stay alive"
    );
}

#[test]
fn buttons_held_into_a_compositor_grab_are_released_on_the_next_enter() {
    let (mut srv, host, stack) = start(None);
    srv.wait_for("titlebar shown", |r| titlebar_shown(r, &stack));
    let ui = &stack.ui;
    pointer(&mut srv, ui, PointerInput::Enter { x: 2.0, y: 300.0 });
    pointer(
        &mut srv,
        ui,
        PointerInput::Button {
            button: BTN_LEFT,
            pressed: true,
        },
    );
    srv.wait_for("left edge press starts a resize grab", |r| {
        r.toplevel_requests
            .iter()
            .any(|q| matches!(q, ToplevelRequest::Resize { edge: 4, .. }))
    });
    pointer(&mut srv, ui, PointerInput::Leave);
    let _ = host.ui_handle().drain_events();
    pointer(&mut srv, ui, PointerInput::Enter { x: 300.0, y: 300.0 });
    let moved = wait_ui_event(&host, "move after re-entering the content", |ev| {
        matches!(
            ev,
            WaylandUiEvent::PointerMove {
                x: 300,
                y: 300,
                leave: false,
                ..
            }
        )
    });
    assert!(
        matches!(moved, WaylandUiEvent::PointerMove { modifiers, .. } if !modifiers.left_button),
        "the press the grab consumed must not stay held for CEF: {moved:?}"
    );
}
