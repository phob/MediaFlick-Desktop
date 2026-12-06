use wayland_protocols::wp::cursor_shape::v1::server::{
    wp_cursor_shape_device_v1, wp_cursor_shape_manager_v1,
};
use wayland_protocols::wp::viewporter::server::{wp_viewport, wp_viewporter};
use wayland_protocols::xdg::decoration::zv1::server::{
    zxdg_decoration_manager_v1, zxdg_toplevel_decoration_v1,
};
use wayland_protocols::xdg::shell::server::{
    xdg_positioner, xdg_surface, xdg_toplevel, xdg_wm_base,
};
use wayland_server::backend::ObjectId;
use wayland_server::protocol::{wl_pointer, wl_seat};
use wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, GlobalDispatch, New, Resource, WEnum,
};

use super::test_server::{
    PointerInput, ServerControl, ServerState, ToplevelRequest, bind_handler, noop_dispatch,
    request_handler, trivial_global_bind,
};

trivial_global_bind!(
    xdg_wm_base::XdgWmBase,
    wp_viewporter::WpViewporter,
    zxdg_decoration_manager_v1::ZxdgDecorationManagerV1,
    wp_cursor_shape_manager_v1::WpCursorShapeManagerV1,
);

noop_dispatch!(
    xdg_positioner::XdgPositioner => xdg_positioner::Request,
    wl_pointer::WlPointer => wl_pointer::Request,
);

fn states_bytes(states: &[xdg_toplevel::State]) -> Vec<u8> {
    states
        .iter()
        .flat_map(|state| (*state as u32).to_ne_bytes())
        .collect()
}

impl ServerState {
    pub(super) fn apply_shell_control(&mut self, control: ServerControl) {
        match control {
            ServerControl::Configure {
                width,
                height,
                states,
            } => {
                let serial = self.next_event_serial();
                if let Some((xdg_surf, toplevel)) = self.toplevel.as_ref() {
                    toplevel.configure(width, height, states_bytes(&states));
                    xdg_surf.configure(serial);
                }
            }
            ServerControl::Decoration(mode) => {
                if let Some(decoration) = self.decoration.as_ref() {
                    decoration.configure(mode);
                }
                let serial = self.next_event_serial();
                if let Some((xdg_surf, _)) = self.toplevel.as_ref() {
                    xdg_surf.configure(serial);
                }
            }
            ServerControl::Pointer(surface, input) => self.send_pointer(&surface, input),
            _ => {}
        }
    }

    fn send_pointer(&mut self, surface_id: &ObjectId, input: PointerInput) {
        let serial = self.next_event_serial();
        let (Some(pointer), Some(surface)) =
            (self.pointer.clone(), self.surfaces.get(surface_id).cloned())
        else {
            return;
        };
        match input {
            PointerInput::Enter { x, y } => pointer.enter(serial, &surface, x, y),
            PointerInput::Motion { x, y } => pointer.motion(0, x, y),
            PointerInput::Button { button, pressed } => {
                let state = if pressed {
                    wl_pointer::ButtonState::Pressed
                } else {
                    wl_pointer::ButtonState::Released
                };
                pointer.button(serial, 0, button, state);
                if pressed {
                    self.record(|rec| rec.button_serials.push(serial));
                }
            }
            PointerInput::Leave => pointer.leave(serial, &surface),
        }
        pointer.frame();
    }
}

impl Dispatch<xdg_wm_base::XdgWmBase, ()> for ServerState {
    fn request(
        _: &mut Self,
        _: &Client,
        _: &xdg_wm_base::XdgWmBase,
        request: xdg_wm_base::Request,
        _: &(),
        _: &DisplayHandle,
        data_init: &mut DataInit<'_, Self>,
    ) {
        if let xdg_wm_base::Request::CreatePositioner { id } = request {
            data_init.init(id, ());
        } else if let xdg_wm_base::Request::GetXdgSurface { id, .. } = request {
            data_init.init(id, ());
        }
    }
}

request_handler!(
    xdg_surface::XdgSurface,
    (),
    |state, xdg_surf, request, _, data_init| {
        if let xdg_surface::Request::GetToplevel { id } = request {
            let toplevel = data_init.init(id, ());
            toplevel.configure(1280, 720, states_bytes(&[xdg_toplevel::State::Activated]));
            xdg_surf.configure(1);
            state.toplevel = Some((xdg_surf.clone(), toplevel));
        }
    }
);

impl Dispatch<xdg_toplevel::XdgToplevel, ()> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &xdg_toplevel::XdgToplevel,
        request: xdg_toplevel::Request,
        _: &(),
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        let recorded = match request {
            xdg_toplevel::Request::SetAppId { app_id } => ToplevelRequest::SetAppId(app_id),
            xdg_toplevel::Request::SetTitle { title } => ToplevelRequest::SetTitle(title),
            xdg_toplevel::Request::Move { serial, .. } => ToplevelRequest::Move { serial },
            xdg_toplevel::Request::Resize { serial, edges, .. } => ToplevelRequest::Resize {
                serial,
                edge: u32::from(edges),
            },
            xdg_toplevel::Request::ShowWindowMenu { serial, x, y, .. } => {
                ToplevelRequest::ShowWindowMenu { serial, x, y }
            }
            xdg_toplevel::Request::SetMaximized => ToplevelRequest::SetMaximized,
            xdg_toplevel::Request::UnsetMaximized => ToplevelRequest::UnsetMaximized,
            xdg_toplevel::Request::SetMinimized => ToplevelRequest::SetMinimized,
            _ => return,
        };
        state.record(|rec| rec.toplevel_requests.push(recorded));
    }
}

request_handler!(
    wp_viewporter::WpViewporter,
    (),
    |_, _, request, _, data_init| {
        if let wp_viewporter::Request::GetViewport { id, surface } = request {
            data_init.init(id, surface.id());
        }
    }
);

impl Dispatch<wp_viewport::WpViewport, ObjectId> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &wp_viewport::WpViewport,
        request: wp_viewport::Request,
        surface: &ObjectId,
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        match request {
            wp_viewport::Request::SetSource {
                x,
                y,
                width,
                height,
            } => {
                state.record(|rec| {
                    rec.viewport_sources
                        .push((surface.clone(), x, y, width, height))
                });
            }
            wp_viewport::Request::SetDestination { width, height } => {
                state.record(|rec| {
                    rec.viewport_destinations
                        .push((surface.clone(), width, height))
                });
            }
            _ => {}
        }
    }
}

impl Dispatch<zxdg_decoration_manager_v1::ZxdgDecorationManagerV1, ()> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &zxdg_decoration_manager_v1::ZxdgDecorationManagerV1,
        request: zxdg_decoration_manager_v1::Request,
        _: &(),
        _: &DisplayHandle,
        data_init: &mut DataInit<'_, Self>,
    ) {
        if let zxdg_decoration_manager_v1::Request::GetToplevelDecoration { id, .. } = request {
            state.decoration = Some(data_init.init(id, ()));
        }
    }
}

impl Dispatch<zxdg_toplevel_decoration_v1::ZxdgToplevelDecorationV1, ()> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        decoration: &zxdg_toplevel_decoration_v1::ZxdgToplevelDecorationV1,
        request: zxdg_toplevel_decoration_v1::Request,
        _: &(),
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        if let (zxdg_toplevel_decoration_v1::Request::SetMode { .. }, Some(reply)) =
            (request, state.decoration_reply)
        {
            decoration.configure(reply);
            let serial = state.next_event_serial();
            if let Some((xdg_surf, _)) = state.toplevel.as_ref() {
                xdg_surf.configure(serial);
            }
        }
    }
}

bind_handler!(wl_seat::WlSeat, |resource, data_init| {
    data_init
        .init(resource, ())
        .capabilities(wl_seat::Capability::Pointer);
});

impl Dispatch<wl_seat::WlSeat, ()> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &wl_seat::WlSeat,
        request: wl_seat::Request,
        _: &(),
        _: &DisplayHandle,
        data_init: &mut DataInit<'_, Self>,
    ) {
        if let wl_seat::Request::GetPointer { id } = request {
            state.pointer = Some(data_init.init(id, ()));
        }
    }
}

impl Dispatch<wp_cursor_shape_manager_v1::WpCursorShapeManagerV1, ()> for ServerState {
    fn request(
        _: &mut Self,
        _: &Client,
        _: &wp_cursor_shape_manager_v1::WpCursorShapeManagerV1,
        request: wp_cursor_shape_manager_v1::Request,
        _: &(),
        _: &DisplayHandle,
        data_init: &mut DataInit<'_, Self>,
    ) {
        if let wp_cursor_shape_manager_v1::Request::GetPointer {
            cursor_shape_device,
            ..
        } = request
        {
            data_init.init(cursor_shape_device, ());
        }
    }
}

impl Dispatch<wp_cursor_shape_device_v1::WpCursorShapeDeviceV1, ()> for ServerState {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &wp_cursor_shape_device_v1::WpCursorShapeDeviceV1,
        request: wp_cursor_shape_device_v1::Request,
        _: &(),
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        if let wp_cursor_shape_device_v1::Request::SetShape {
            shape: WEnum::Value(shape),
            ..
        } = request
        {
            state.record(|rec| rec.cursor_shapes.push(shape as u32));
        }
    }
}
