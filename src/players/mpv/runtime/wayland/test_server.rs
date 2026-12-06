use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::io::AsRawFd;
use std::os::unix::net::UnixStream;
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use wayland_protocols::wp::cursor_shape::v1::server::wp_cursor_shape_manager_v1;
use wayland_protocols::wp::linux_dmabuf::zv1::server::{
    zwp_linux_buffer_params_v1, zwp_linux_dmabuf_feedback_v1, zwp_linux_dmabuf_v1,
};
use wayland_protocols::wp::viewporter::server::wp_viewporter;
use wayland_protocols::xdg::decoration::zv1::server::{
    zxdg_decoration_manager_v1, zxdg_toplevel_decoration_v1,
};
use wayland_protocols::xdg::shell::server::{xdg_surface, xdg_toplevel, xdg_wm_base};
use wayland_server::backend::{ClientData, ClientId, DisconnectReason, ObjectId};
use wayland_server::protocol::{
    wl_buffer, wl_callback, wl_compositor, wl_pointer, wl_region, wl_seat, wl_shm, wl_shm_pool,
    wl_subcompositor, wl_subsurface, wl_surface,
};
use wayland_server::{
    Client, DataInit, Dispatch, Display, DisplayHandle, GlobalDispatch, New, Resource,
};

use super::{
    PollFd, WaylandDmaBufPlane, WaylandHost, WaylandUiEvent, poll_fd, poll_has_input, wait_poll,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum BufferKind {
    Shm,
    DmaBuf,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum DmaBufMode {
    CreateImmediately,
    FailAlways,
    HoldDeferred,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum AttachState {
    Unchanged,
    Detached,
    Attached(u64, BufferKind),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct SurfaceCommit {
    pub surface: ObjectId,
    pub attached: AttachState,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum ToplevelRequest {
    SetAppId(String),
    SetTitle(String),
    Move { serial: u32 },
    Resize { serial: u32, edge: u32 },
    ShowWindowMenu { serial: u32, x: i32, y: i32 },
    SetMaximized,
    UnsetMaximized,
    SetMinimized,
}

#[derive(Default)]
pub(super) struct RecordedServer {
    pub created_surfaces: Vec<ObjectId>,
    pub created_subsurfaces: Vec<(ObjectId, ObjectId)>,
    pub subsurface_positions: Vec<(ObjectId, i32, i32)>,
    pub placed_above: Vec<(ObjectId, ObjectId)>,
    pub viewport_destinations: Vec<(ObjectId, i32, i32)>,
    pub viewport_sources: Vec<(ObjectId, f64, f64, f64, f64)>,
    pub shm_buffer_sizes: HashMap<u64, (i32, i32)>,
    pub commits: Vec<SurfaceCommit>,
    pub destroyed_buffers: Vec<u64>,
    pub shm_buffer_pools: HashMap<u64, ObjectId>,
    pub destroyed_pools: Vec<ObjectId>,
    pub deferred_dmabuf_count: usize,
    pub created_deferred_buffers: Vec<u64>,
    pub toplevel_requests: Vec<ToplevelRequest>,
    pub button_serials: Vec<u32>,
    pub cursor_shapes: Vec<u32>,
    pub disconnected: bool,
}

impl RecordedServer {
    fn root(&self) -> Option<&ObjectId> {
        self.created_subsurfaces
            .iter()
            .map(|(_, parent)| parent)
            .find(|parent| {
                !self
                    .created_subsurfaces
                    .iter()
                    .any(|(child, _)| child == *parent)
            })
    }

    fn root_children(&self) -> Vec<ObjectId> {
        let Some(root) = self.root() else {
            return Vec::new();
        };
        self.children_of(root)
    }

    pub fn children_of(&self, parent: &ObjectId) -> Vec<ObjectId> {
        self.created_subsurfaces
            .iter()
            .filter(|(_, p)| p == parent)
            .map(|(child, _)| child.clone())
            .collect()
    }

    pub fn last_position(&self, surface: &ObjectId) -> Option<(i32, i32)> {
        self.subsurface_positions
            .iter()
            .rev()
            .find(|(s, _, _)| s == surface)
            .map(|(_, x, y)| (*x, *y))
    }

    pub fn placed_directly_above(&self, sibling: &ObjectId) -> Option<ObjectId> {
        self.placed_above
            .iter()
            .rev()
            .find(|(_, below)| below == sibling)
            .map(|(above, _)| above.clone())
    }

    pub fn topmost_root_child(&self) -> Option<ObjectId> {
        let children = self.root_children();
        let mut bottom = children
            .iter()
            .find(|child| !self.placed_above.iter().any(|(above, _)| above == *child))?
            .clone();
        while let Some(above) = self.placed_directly_above(&bottom) {
            bottom = above;
        }
        Some(bottom)
    }

    pub fn commits_attached(&self, surface: &ObjectId, kind: BufferKind) -> Vec<u64> {
        self.commits
            .iter()
            .filter(|c| c.surface == *surface)
            .filter_map(|c| match c.attached {
                AttachState::Attached(serial, k) if k == kind => Some(serial),
                _ => None,
            })
            .collect()
    }

    pub fn last_attach(&self, surface: &ObjectId) -> Option<AttachState> {
        self.commits
            .iter()
            .rev()
            .filter(|c| c.surface == *surface)
            .map(|c| c.attached)
            .find(|a| *a != AttachState::Unchanged)
    }
}

pub(super) struct ServerState {
    next_buffer_serial: u64,
    dmabuf_mode: DmaBufMode,
    main_device_rdev: Option<u64>,
    pending_attach: HashMap<ObjectId, (AttachState, Option<wl_buffer::WlBuffer>)>,
    attached_buffers: HashMap<ObjectId, wl_buffer::WlBuffer>,
    deferred_dmabuf: Vec<(Client, zwp_linux_buffer_params_v1::ZwpLinuxBufferParamsV1)>,
    dh: Option<DisplayHandle>,
    pub recorded: Arc<Mutex<RecordedServer>>,
    pub surfaces: HashMap<ObjectId, wl_surface::WlSurface>,
    pub pointer: Option<wl_pointer::WlPointer>,
    pub toplevel: Option<(xdg_surface::XdgSurface, xdg_toplevel::XdgToplevel)>,
    pub decoration: Option<zxdg_toplevel_decoration_v1::ZxdgToplevelDecorationV1>,
    pub decoration_reply: Option<zxdg_toplevel_decoration_v1::Mode>,
    pub event_serial: u32,
}

impl ServerState {
    fn next_serial(&mut self) -> u64 {
        self.next_buffer_serial = self.next_buffer_serial.saturating_add(1);
        self.next_buffer_serial
    }

    pub fn next_event_serial(&mut self) -> u32 {
        self.event_serial = self.event_serial.wrapping_add(1).max(1);
        self.event_serial
    }

    fn release_deferred(&mut self) {
        let Some(dh) = self.dh.clone() else {
            return;
        };
        let queued = std::mem::take(&mut self.deferred_dmabuf);
        for (client, params) in queued {
            let serial = self.next_serial();
            if let Ok(buf) = client.create_resource::<wl_buffer::WlBuffer, (u64, BufferKind), Self>(
                &dh,
                1,
                (serial, BufferKind::DmaBuf),
            ) {
                params.created(&buf);
                if let Ok(mut rec) = self.recorded.lock() {
                    rec.deferred_dmabuf_count = self.deferred_dmabuf.len();
                    rec.created_deferred_buffers.push(serial);
                }
            }
        }
    }

    fn fail_deferred_and_allow_dmabuf(&mut self) {
        let queued = std::mem::take(&mut self.deferred_dmabuf);
        for (_, params) in queued {
            params.failed();
        }
        self.dmabuf_mode = DmaBufMode::CreateImmediately;
        if let Ok(mut rec) = self.recorded.lock() {
            rec.deferred_dmabuf_count = 0;
        }
    }

    fn release_replaced(&mut self, surface: ObjectId, buffer: Option<wl_buffer::WlBuffer>) {
        let previous = match buffer {
            Some(buffer) => self
                .attached_buffers
                .insert(surface, buffer.clone())
                .filter(|old| *old != buffer),
            None => self.attached_buffers.remove(&surface),
        };
        if let Some(old) = previous.filter(Resource::is_alive) {
            old.release();
        }
    }

    pub fn record(&self, f: impl FnOnce(&mut RecordedServer)) {
        if let Ok(mut rec) = self.recorded.lock() {
            f(&mut rec);
        }
    }
}

struct TestClientData {
    recorded: Arc<Mutex<RecordedServer>>,
}

impl ClientData for TestClientData {
    fn disconnected(&self, _client_id: ClientId, _reason: DisconnectReason) {
        if let Ok(mut rec) = self.recorded.lock() {
            rec.disconnected = true;
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) enum PointerInput {
    Enter { x: f64, y: f64 },
    Motion { x: f64, y: f64 },
    Button { button: u32, pressed: bool },
    Leave,
}

pub(super) enum ServerControl {
    ReleaseDeferred,
    FailDeferredAndAllowDmaBuf,
    Configure {
        width: i32,
        height: i32,
        states: Vec<xdg_toplevel::State>,
    },
    Decoration(zxdg_toplevel_decoration_v1::Mode),
    Pointer(ObjectId, PointerInput),
    Stop,
}

#[derive(Clone, Copy)]
pub(super) struct ServerConfig {
    pub dmabuf_mode: DmaBufMode,
    pub main_device_rdev: Option<u64>,
    pub decoration: Option<zxdg_toplevel_decoration_v1::Mode>,
}

pub(super) struct TestServerHarness {
    pub recorded: Arc<Mutex<RecordedServer>>,
    ctl_tx: mpsc::Sender<ServerControl>,
    wake_tx: UnixStream,
    thread: Option<JoinHandle<()>>,
}

impl TestServerHarness {
    pub fn start(dmabuf_mode: DmaBufMode, main_device_rdev: Option<u64>) -> (Self, WaylandHost) {
        Self::start_with(ServerConfig {
            dmabuf_mode,
            main_device_rdev,
            decoration: None,
        })
    }

    pub fn start_with(config: ServerConfig) -> (Self, WaylandHost) {
        let (srv_stream, cli_stream) = UnixStream::pair().unwrap();
        let (wake_tx, wake_rx) = UnixStream::pair().unwrap();
        let _ = wake_rx.set_nonblocking(true);
        let (ctl_tx, ctl_rx) = mpsc::channel();
        let recorded = Arc::new(Mutex::new(RecordedServer::default()));
        let rec_srv = Arc::clone(&recorded);
        let thread = thread::spawn(move || {
            run_test_server(srv_stream, wake_rx, &ctl_rx, config, rec_srv);
        });
        let host = WaylandHost::new_on_socket(cli_stream).unwrap();
        (
            Self {
                recorded,
                ctl_tx,
                wake_tx,
                thread: Some(thread),
            },
            host,
        )
    }

    pub fn send(&mut self, control: ServerControl) {
        let _ = self.ctl_tx.send(control);
        let _ = self.wake_tx.write_all(&[1]);
    }

    pub fn release_deferred(&mut self) {
        self.send(ServerControl::ReleaseDeferred);
    }

    pub fn fail_deferred_and_allow_dmabuf(&mut self) {
        self.send(ServerControl::FailDeferredAndAllowDmaBuf);
    }

    pub fn wait_for<F>(&self, label: &str, pred: F)
    where
        F: Fn(&RecordedServer) -> bool,
    {
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if self.recorded.lock().is_ok_and(|rec| pred(&rec)) {
                return;
            }
            thread::sleep(Duration::from_millis(5));
        }
        panic!("timed out waiting for server condition: {label}");
    }

    pub fn ui_surface(&self) -> ObjectId {
        self.wait_for("root subsurface stack registered", |r| {
            r.topmost_root_child().is_some()
        });
        self.recorded.lock().unwrap().topmost_root_child().unwrap()
    }

    pub fn wait_for_popup_hidden(&self, popup_surface: &ObjectId, ui_surface: &ObjectId) {
        self.wait_for("popup unmapped on HidePopup", |r| {
            let Some(detach_idx) = r
                .commits
                .iter()
                .rposition(|c| c.surface == *popup_surface && c.attached == AttachState::Detached)
            else {
                return false;
            };
            r.commits[detach_idx + 1..]
                .iter()
                .any(|c| c.surface == *ui_surface)
        });
    }
}

impl Drop for TestServerHarness {
    fn drop(&mut self) {
        self.send(ServerControl::Stop);
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

fn run_test_server(
    srv_stream: UnixStream,
    mut wake_rx: UnixStream,
    ctl_rx: &mpsc::Receiver<ServerControl>,
    config: ServerConfig,
    recorded: Arc<Mutex<RecordedServer>>,
) {
    let mut display: Display<ServerState> = Display::new().unwrap();
    let mut dh = display.handle();
    register_test_globals(&dh, config.decoration.is_some());
    let mut state = ServerState {
        next_buffer_serial: 0,
        dmabuf_mode: config.dmabuf_mode,
        main_device_rdev: config.main_device_rdev,
        pending_attach: HashMap::new(),
        attached_buffers: HashMap::new(),
        deferred_dmabuf: Vec::new(),
        dh: Some(dh.clone()),
        recorded: Arc::clone(&recorded),
        surfaces: HashMap::new(),
        pointer: None,
        toplevel: None,
        decoration: None,
        decoration_reply: config.decoration,
        event_serial: 100,
    };
    let _ = dh.insert_client(srv_stream, Arc::new(TestClientData { recorded }));
    let mut running = true;
    while running {
        let mut wake_buf = [0u8; 32];
        while wake_rx.read(&mut wake_buf).is_ok_and(|n| n > 0) {}
        while let Ok(cmd) = ctl_rx.try_recv() {
            match cmd {
                ServerControl::ReleaseDeferred => state.release_deferred(),
                ServerControl::FailDeferredAndAllowDmaBuf => {
                    state.fail_deferred_and_allow_dmabuf();
                }
                ServerControl::Stop => running = false,
                other => state.apply_shell_control(other),
            }
        }
        let _ = display.dispatch_clients(&mut state);
        let _ = display.flush_clients();
        if !running {
            break;
        }
        let mut fds: [PollFd; 2] = [
            poll_fd(display.backend().poll_fd().as_raw_fd()),
            poll_fd(wake_rx.as_raw_fd()),
        ];
        let _ = wait_poll(&mut fds, 25);
        if poll_has_input(fds[0].revents) {
            let _ = display.dispatch_clients(&mut state);
            let _ = display.flush_clients();
        }
    }
}

fn register_test_globals(dh: &DisplayHandle, decoration: bool) {
    dh.create_global::<ServerState, wl_compositor::WlCompositor, _>(6, ());
    dh.create_global::<ServerState, wl_subcompositor::WlSubcompositor, _>(1, ());
    dh.create_global::<ServerState, wl_shm::WlShm, _>(1, ());
    dh.create_global::<ServerState, wl_seat::WlSeat, _>(7, ());
    dh.create_global::<ServerState, xdg_wm_base::XdgWmBase, _>(6, ());
    dh.create_global::<ServerState, wp_viewporter::WpViewporter, _>(1, ());
    dh.create_global::<ServerState, zwp_linux_dmabuf_v1::ZwpLinuxDmabufV1, _>(4, ());
    dh.create_global::<ServerState, wp_cursor_shape_manager_v1::WpCursorShapeManagerV1, _>(1, ());
    if decoration {
        dh.create_global::<ServerState, zxdg_decoration_manager_v1::ZxdgDecorationManagerV1, _>(
            1,
            (),
        );
    }
}

macro_rules! trivial_global_bind {
    ($($iface:path),+ $(,)?) => {
        $(
            impl GlobalDispatch<$iface, ()> for ServerState {
                fn bind(
                    _: &mut Self,
                    _: &DisplayHandle,
                    _: &Client,
                    resource: New<$iface>,
                    _: &(),
                    data_init: &mut DataInit<'_, Self>,
                ) {
                    data_init.init(resource, ());
                }
            }
        )+
    };
}

macro_rules! noop_dispatch {
    ($($iface:path => $req:path),+ $(,)?) => {
        $(
            impl Dispatch<$iface, ()> for ServerState {
                fn request(
                    _: &mut Self,
                    _: &Client,
                    _: &$iface,
                    _: $req,
                    _: &(),
                    _: &DisplayHandle,
                    _: &mut DataInit<'_, Self>,
                ) {
                }
            }
        )+
    };
}

macro_rules! request_handler {
    ($iface:ty, $data:ty, |$state:pat_param, $res:pat_param, $request:ident, $udata:pat_param, $init:pat_param| $body:block) => {
        impl Dispatch<$iface, $data> for ServerState {
            fn request(
                $state: &mut Self,
                _: &Client,
                $res: &$iface,
                $request: <$iface as Resource>::Request,
                $udata: &$data,
                _: &DisplayHandle,
                $init: &mut DataInit<'_, Self>,
            ) $body
        }
    };
}

macro_rules! bind_handler {
    ($iface:ty, |$resource:ident, $init:ident| $body:block) => {
        impl GlobalDispatch<$iface, ()> for ServerState {
            fn bind(
                _: &mut Self,
                _: &DisplayHandle,
                _: &Client,
                $resource: New<$iface>,
                _: &(),
                $init: &mut DataInit<'_, Self>,
            ) $body
        }
    };
}

pub(super) use {bind_handler, noop_dispatch, request_handler, trivial_global_bind};

trivial_global_bind!(
    wl_compositor::WlCompositor,
    wl_subcompositor::WlSubcompositor,
    zwp_linux_dmabuf_v1::ZwpLinuxDmabufV1,
);

noop_dispatch!(
    wl_region::WlRegion => wl_region::Request,
    wl_callback::WlCallback => wl_callback::Request,
    zwp_linux_dmabuf_feedback_v1::ZwpLinuxDmabufFeedbackV1 => zwp_linux_dmabuf_feedback_v1::Request,
);

impl Dispatch<wl_compositor::WlCompositor, ()> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &wl_compositor::WlCompositor,
        request: wl_compositor::Request,
        _: &(),
        _: &DisplayHandle,
        data_init: &mut DataInit<'_, Self>,
    ) {
        if let wl_compositor::Request::CreateSurface { id } = request {
            let surface = data_init.init(id, ());
            state.record(|rec| rec.created_surfaces.push(surface.id()));
            state.surfaces.insert(surface.id(), surface);
        } else if let wl_compositor::Request::CreateRegion { id } = request {
            data_init.init(id, ());
        }
    }
}

impl Dispatch<wl_surface::WlSurface, ()> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        surface: &wl_surface::WlSurface,
        request: wl_surface::Request,
        _: &(),
        _: &DisplayHandle,
        data_init: &mut DataInit<'_, Self>,
    ) {
        match request {
            wl_surface::Request::Attach { buffer, .. } => {
                let attach = buffer
                    .as_ref()
                    .and_then(|b| b.data::<(u64, BufferKind)>().copied())
                    .map_or(AttachState::Detached, |(serial, kind)| {
                        AttachState::Attached(serial, kind)
                    });
                state.pending_attach.insert(surface.id(), (attach, buffer));
            }
            wl_surface::Request::Frame { callback } => {
                let cb = data_init.init(callback, ());
                cb.done(0);
            }
            wl_surface::Request::Commit => {
                let (attached, buffer) = state
                    .pending_attach
                    .remove(&surface.id())
                    .unwrap_or((AttachState::Unchanged, None));
                if attached != AttachState::Unchanged {
                    state.release_replaced(surface.id(), buffer);
                }
                state.record(|rec| {
                    rec.commits.push(SurfaceCommit {
                        surface: surface.id(),
                        attached,
                    });
                });
            }
            _ => {}
        }
    }
}

impl Dispatch<wl_subcompositor::WlSubcompositor, ()> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &wl_subcompositor::WlSubcompositor,
        request: wl_subcompositor::Request,
        _: &(),
        _: &DisplayHandle,
        data_init: &mut DataInit<'_, Self>,
    ) {
        if let wl_subcompositor::Request::GetSubsurface {
            id,
            surface,
            parent,
        } = request
        {
            data_init.init(id, surface.id());
            state.record(|rec| rec.created_subsurfaces.push((surface.id(), parent.id())));
        }
    }
}

impl Dispatch<wl_subsurface::WlSubsurface, ObjectId> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &wl_subsurface::WlSubsurface,
        request: wl_subsurface::Request,
        surface_id: &ObjectId,
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        match request {
            wl_subsurface::Request::SetPosition { x, y } => {
                state.record(|rec| rec.subsurface_positions.push((surface_id.clone(), x, y)));
            }
            wl_subsurface::Request::PlaceAbove { sibling } => {
                state.record(|rec| rec.placed_above.push((surface_id.clone(), sibling.id())));
            }
            _ => {}
        }
    }
}

impl GlobalDispatch<wl_shm::WlShm, ()> for ServerState {
    fn bind(
        _: &mut Self,
        _: &DisplayHandle,
        _: &Client,
        resource: New<wl_shm::WlShm>,
        _: &(),
        data_init: &mut DataInit<'_, Self>,
    ) {
        let shm = data_init.init(resource, ());
        shm.format(wl_shm::Format::Argb8888);
        shm.format(wl_shm::Format::Xrgb8888);
    }
}

impl Dispatch<wl_shm::WlShm, ()> for ServerState {
    fn request(
        _: &mut Self,
        _: &Client,
        _: &wl_shm::WlShm,
        request: wl_shm::Request,
        _: &(),
        _: &DisplayHandle,
        data_init: &mut DataInit<'_, Self>,
    ) {
        if let wl_shm::Request::CreatePool { id, .. } = request {
            data_init.init(id, ());
        }
    }
}

impl Dispatch<wl_shm_pool::WlShmPool, ()> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        pool: &wl_shm_pool::WlShmPool,
        request: wl_shm_pool::Request,
        _: &(),
        _: &DisplayHandle,
        data_init: &mut DataInit<'_, Self>,
    ) {
        if let wl_shm_pool::Request::CreateBuffer {
            id, width, height, ..
        } = request
        {
            let serial = state.next_serial();
            data_init.init(id, (serial, BufferKind::Shm));
            state.record(|rec| {
                rec.shm_buffer_sizes.insert(serial, (width, height));
                rec.shm_buffer_pools.insert(serial, pool.id());
            });
        } else if matches!(request, wl_shm_pool::Request::Destroy) {
            state.record(|rec| rec.destroyed_pools.push(pool.id()));
        }
    }
}

impl Dispatch<wl_buffer::WlBuffer, (u64, BufferKind)> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &wl_buffer::WlBuffer,
        request: wl_buffer::Request,
        data: &(u64, BufferKind),
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        if matches!(request, wl_buffer::Request::Destroy) {
            state.record(|rec| rec.destroyed_buffers.push(data.0));
        }
    }
}

impl Dispatch<zwp_linux_dmabuf_v1::ZwpLinuxDmabufV1, ()> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &zwp_linux_dmabuf_v1::ZwpLinuxDmabufV1,
        request: zwp_linux_dmabuf_v1::Request,
        _: &(),
        _: &DisplayHandle,
        data_init: &mut DataInit<'_, Self>,
    ) {
        if let zwp_linux_dmabuf_v1::Request::CreateParams { params_id } = request {
            data_init.init(params_id, ());
        } else if let zwp_linux_dmabuf_v1::Request::GetDefaultFeedback { id }
        | zwp_linux_dmabuf_v1::Request::GetSurfaceFeedback { id, .. } = request
        {
            let feedback = data_init.init(id, ());
            if let Some(rdev) = state.main_device_rdev {
                feedback.main_device(rdev.to_ne_bytes().to_vec());
            }
            feedback.done();
        }
    }
}

impl Dispatch<zwp_linux_buffer_params_v1::ZwpLinuxBufferParamsV1, ()> for ServerState {
    fn request(
        state: &mut Self,
        client: &Client,
        params: &zwp_linux_buffer_params_v1::ZwpLinuxBufferParamsV1,
        request: zwp_linux_buffer_params_v1::Request,
        _: &(),
        dh: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        if let zwp_linux_buffer_params_v1::Request::Create { .. } = request {
            match state.dmabuf_mode {
                DmaBufMode::CreateImmediately => {
                    let serial = state.next_serial();
                    if let Ok(buf) = client
                        .create_resource::<wl_buffer::WlBuffer, (u64, BufferKind), Self>(
                            dh,
                            1,
                            (serial, BufferKind::DmaBuf),
                        )
                    {
                        params.created(&buf);
                    }
                }
                DmaBufMode::FailAlways => params.failed(),
                DmaBufMode::HoldDeferred => {
                    state.deferred_dmabuf.push((client.clone(), params.clone()));
                    let count = state.deferred_dmabuf.len();
                    state.record(|rec| rec.deferred_dmabuf_count = count);
                }
            }
        }
    }
}

pub(super) fn dummy_dmabuf_plane() -> WaylandDmaBufPlane {
    let mut file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(true)
        .open(std::env::temp_dir().join(format!("mf-test-dmabuf-{}", std::process::id())))
        .unwrap();
    let _ = file.write_all(&[0u8; 64]);
    let fd = OwnedFd::from(file);
    WaylandDmaBufPlane {
        fd,
        offset: 0,
        stride: 16,
    }
}

pub(super) fn wait_ui_event<F>(host: &WaylandHost, label: &str, pred: F) -> WaylandUiEvent
where
    F: Fn(&WaylandUiEvent) -> bool,
{
    let ui = host.ui_handle();
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if let Some(ev) = ui.drain_events().into_iter().find(|ev| pred(ev)) {
            return ev;
        }
        thread::sleep(Duration::from_millis(5));
    }
    panic!("timed out waiting for UI event: {label}");
}
