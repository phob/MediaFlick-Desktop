use std::time::Instant;

use wayland_client::protocol::{wl_pointer, wl_surface};
use wayland_client::{Connection, Dispatch, QueueHandle, WEnum};
use wayland_protocols::wp::cursor_shape::v1::client::wp_cursor_shape_device_v1::Shape;
use wayland_protocols::xdg::shell::client::xdg_toplevel::ResizeEdge;

use super::WaylandUiEvent;
use super::client::{AppState, HostState};
use super::csd::{BTN_LEFT, BTN_RIGHT, RESIZE_BORDER_PX, TitlebarButtonEvent};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum PointerTarget {
    #[default]
    None,
    Root,
    Video,
    Titlebar,
    Ui,
    Popup,
}

impl PointerTarget {
    const fn forwards_to_ui(self) -> bool {
        matches!(self, Self::Root | Self::Video | Self::Ui | Self::Popup)
    }
}

const fn edge_cursor(edge: ResizeEdge) -> Option<Shape> {
    match edge {
        ResizeEdge::Top => Some(Shape::NResize),
        ResizeEdge::TopLeft => Some(Shape::NwResize),
        ResizeEdge::TopRight => Some(Shape::NeResize),
        ResizeEdge::Left => Some(Shape::WResize),
        ResizeEdge::Right => Some(Shape::EResize),
        ResizeEdge::Bottom => Some(Shape::SResize),
        ResizeEdge::BottomLeft => Some(Shape::SwResize),
        ResizeEdge::BottomRight => Some(Shape::SeResize),
        _ => None,
    }
}

impl HostState {
    fn resolve_pointer_target(&self, surface: &wl_surface::WlSurface) -> PointerTarget {
        if self.popup.as_ref().is_some_and(|p| p.surface == *surface) {
            return PointerTarget::Popup;
        }
        let Some(s) = self.surfaces.as_ref() else {
            return PointerTarget::None;
        };
        [
            (&s.ui_surface, PointerTarget::Ui),
            (&s.titlebar_surface, PointerTarget::Titlebar),
            (&s.video_surface, PointerTarget::Video),
            (&s.root_surface, PointerTarget::Root),
        ]
        .into_iter()
        .find_map(|(candidate, target)| (candidate == surface).then_some(target))
        .unwrap_or_default()
    }

    fn content_resize_edge(&self, x: i32, y: i32) -> ResizeEdge {
        let (w, h) = self.content_size();
        let left = x < RESIZE_BORDER_PX;
        let right = x >= i32::from(w) - RESIZE_BORDER_PX;
        let bottom = y >= i32::from(h) - RESIZE_BORDER_PX;
        match (left, right, bottom) {
            (true, _, true) => ResizeEdge::BottomLeft,
            (_, true, true) => ResizeEdge::BottomRight,
            (true, _, _) => ResizeEdge::Left,
            (_, true, _) => ResizeEdge::Right,
            (_, _, true) => ResizeEdge::Bottom,
            _ => ResizeEdge::None,
        }
    }

    fn desired_cursor_shape(&self) -> u32 {
        let (x, y) = (self.pointer_x, self.pointer_y);
        let resizable = self.resizable();
        match self.pointer_target {
            PointerTarget::Titlebar => {
                let edge = if resizable {
                    self.titlebar_layout().resize_edge_at(x, y)
                } else {
                    ResizeEdge::None
                };
                edge_cursor(edge).unwrap_or(Shape::Default) as u32
            }
            PointerTarget::Ui | PointerTarget::Root | PointerTarget::Video if resizable => {
                edge_cursor(self.content_resize_edge(x, y))
                    .map_or(self.last_cursor_shape, |shape| shape as u32)
            }
            _ => self.last_cursor_shape,
        }
    }

    fn refresh_cursor(&mut self) {
        let shape = self.desired_cursor_shape();
        if shape == self.shown_cursor_shape || self.pointer_enter_serial == 0 {
            return;
        }
        if let Some(device) = self.cursor_device.as_ref()
            && let Ok(parsed) = Shape::try_from(shape)
        {
            device.set_shape(self.pointer_enter_serial, parsed);
            self.shown_cursor_shape = shape;
        }
    }

    pub fn apply_cursor_shape(&mut self, shape: u32) {
        self.last_cursor_shape = shape.max(1);
        self.refresh_cursor();
    }

    fn push_pointer_move(&self, leave: bool) {
        self.ui.push_event(WaylandUiEvent::PointerMove {
            x: self.pointer_x,
            y: self.pointer_y,
            modifiers: self.modifiers,
            leave,
        });
    }

    fn pointer_enter(&mut self, serial: u32, surface: &wl_surface::WlSurface, sx: f64, sy: f64) {
        self.pointer_enter_serial = serial;
        self.shown_cursor_shape = 0;
        self.modifiers.left_button = false;
        self.modifiers.middle_button = false;
        self.modifiers.right_button = false;
        self.pointer_target = self.resolve_pointer_target(surface);
        self.pointer_motion(sx, sy);
    }

    fn pointer_leave(&mut self) {
        match self.pointer_target {
            PointerTarget::Titlebar => {
                if self.csd.input.leave() {
                    self.csd.dirty = true;
                }
            }
            PointerTarget::None => {}
            _ => self.push_pointer_move(true),
        }
        self.pointer_target = PointerTarget::None;
    }

    fn pointer_motion(&mut self, sx: f64, sy: f64) {
        let (ox, oy) = match self.pointer_target {
            PointerTarget::Popup => self.popup.as_ref().map_or((0, 0), |p| (p.x, p.y)),
            PointerTarget::Root => (0, -i32::from(self.titlebar_height())),
            _ => (0, 0),
        };
        self.pointer_x = ox.saturating_add(sx.round() as i32);
        self.pointer_y = oy.saturating_add(sy.round() as i32);
        self.refresh_cursor();
        if self.pointer_target == PointerTarget::Titlebar {
            let response = self.csd.input.motion(
                self.titlebar_layout(),
                self.pointer_x,
                self.pointer_y,
                self.resizable(),
            );
            self.apply_titlebar_response(response);
        } else if self.pointer_target.forwards_to_ui() {
            self.push_pointer_move(false);
        }
    }

    fn pointer_button(&mut self, serial: u32, button: u32, pressed: bool) {
        match button {
            BTN_LEFT => self.modifiers.left_button = pressed,
            BTN_RIGHT => self.modifiers.right_button = pressed,
            0x112 => self.modifiers.middle_button = pressed,
            _ => {}
        }
        let (x, y) = (self.pointer_x, self.pointer_y);
        match self.pointer_target {
            PointerTarget::None => {}
            PointerTarget::Titlebar => {
                let event = TitlebarButtonEvent {
                    x,
                    y,
                    button,
                    pressed,
                    serial,
                    now: Instant::now(),
                    resizable: self.resizable(),
                };
                let response = self.csd.input.button(self.titlebar_layout(), event);
                self.apply_titlebar_response(response);
            }
            target => {
                let edge = self.content_resize_edge(x, y);
                if pressed
                    && button == BTN_LEFT
                    && target != PointerTarget::Popup
                    && self.resizable()
                    && edge != ResizeEdge::None
                    && let Some(s) = self.surfaces.as_ref()
                    && let Some(seat) = s.seat.as_ref()
                {
                    s.xdg_toplevel.resize(seat, serial, edge);
                    return;
                }
                self.ui.push_event(WaylandUiEvent::PointerButton {
                    x,
                    y,
                    button,
                    pressed,
                    modifiers: self.modifiers,
                });
            }
        }
    }

    pub fn flush_wheel(&mut self) {
        let dx = if self.wheel_x_120 != 0 {
            self.wheel_x_120
        } else {
            let v = (self.wheel_x_acc * 8.0).round() as i32;
            self.wheel_x_acc = 0.0;
            v
        };
        let dy = if self.wheel_y_120 != 0 {
            self.wheel_y_120
        } else {
            let v = (self.wheel_y_acc * 8.0).round() as i32;
            self.wheel_y_acc = 0.0;
            v
        };
        self.wheel_x_120 = 0;
        self.wheel_y_120 = 0;
        if (dx != 0 || dy != 0) && self.pointer_target.forwards_to_ui() {
            self.ui.push_event(WaylandUiEvent::PointerWheel {
                x: self.pointer_x,
                y: self.pointer_y,
                delta_x: -dx,
                delta_y: -dy,
                modifiers: self.modifiers,
            });
        }
    }
}

impl Dispatch<wl_pointer::WlPointer, ()> for AppState {
    fn event(
        state: &mut Self,
        _: &wl_pointer::WlPointer,
        event: wl_pointer::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let host = &mut state.host;
        match event {
            wl_pointer::Event::Enter {
                serial,
                surface,
                surface_x,
                surface_y,
            } => host.pointer_enter(serial, &surface, surface_x, surface_y),
            wl_pointer::Event::Leave { .. } => host.pointer_leave(),
            wl_pointer::Event::Motion {
                surface_x,
                surface_y,
                ..
            } => host.pointer_motion(surface_x, surface_y),
            wl_pointer::Event::Button {
                serial,
                button,
                state: btn_state,
                ..
            } => host.pointer_button(
                serial,
                button,
                matches!(btn_state, WEnum::Value(wl_pointer::ButtonState::Pressed)),
            ),
            wl_pointer::Event::Axis { axis, value, .. } => match axis {
                WEnum::Value(wl_pointer::Axis::VerticalScroll) => host.wheel_y_acc += value,
                WEnum::Value(wl_pointer::Axis::HorizontalScroll) => host.wheel_x_acc += value,
                _ => {}
            },
            wl_pointer::Event::AxisValue120 { axis, value120 } => match axis {
                WEnum::Value(wl_pointer::Axis::VerticalScroll) => host.wheel_y_120 += value120,
                WEnum::Value(wl_pointer::Axis::HorizontalScroll) => host.wheel_x_120 += value120,
                _ => {}
            },
            wl_pointer::Event::Frame => host.flush_wheel(),
            _ => {}
        }
    }
}
