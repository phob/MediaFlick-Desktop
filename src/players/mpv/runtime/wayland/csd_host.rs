use std::collections::HashMap;
use std::os::fd::{AsFd, OwnedFd};

use wayland_client::protocol::{wl_shm, wl_shm_pool};

use super::WaylandUiEvent;
use super::client::{HostBufferTag, HostState};
use super::csd::{
    CSD_TITLEBAR_HEIGHT, TitlebarAction, TitlebarInput, TitlebarLayout, TitlebarResponse,
    TitlebarVisual, render_titlebar,
};
use super::csd_text::TitleText;
use super::shm::create_shm_memfd;

pub(super) struct CsdState {
    pub title: String,
    pub input: TitlebarInput,
    pub dirty: bool,
    shown: bool,
    buffers: HashMap<u64, (wl_shm_pool::WlShmPool, OwnedFd)>,
    next_buffer: u64,
    text: Option<TitleText>,
}

impl Default for CsdState {
    fn default() -> Self {
        Self {
            title: "MediaFlick".to_string(),
            input: TitlebarInput::default(),
            dirty: true,
            shown: false,
            buffers: HashMap::new(),
            next_buffer: 1,
            text: None,
        }
    }
}

impl HostState {
    pub const fn csd_active(&self) -> bool {
        !self.has_server_decoration && !self.fullscreen
    }

    pub const fn titlebar_height(&self) -> u16 {
        if self.csd_active() {
            CSD_TITLEBAR_HEIGHT
        } else {
            0
        }
    }

    pub fn content_size(&self) -> (u16, u16) {
        (
            self.logical_w,
            self.logical_h.saturating_sub(self.titlebar_height()).max(1),
        )
    }

    pub const fn resizable(&self) -> bool {
        !self.has_server_decoration && !self.fullscreen && !self.maximized
    }

    pub fn titlebar_layout(&self) -> TitlebarLayout {
        TitlebarLayout::new(self.logical_w)
    }

    pub fn sync_window(&mut self) {
        tracing::debug!(
            target: "wayland.host",
            width = self.logical_w,
            height = self.logical_h,
            content_height = self.content_size().1,
            titlebar_height = self.titlebar_height(),
            fullscreen = self.fullscreen,
            maximized = self.maximized,
            activated = self.activated,
            "configured toplevel"
        );
        if let Some(s) = self.surfaces.as_ref() {
            s.sync_root_geometry(self.logical_w, self.logical_h, self.titlebar_height());
        }
        self.csd.dirty = true;
        self.emit_configure_event();
    }

    pub fn set_csd_title(&mut self, title: &str) {
        if self.csd.title != title {
            title.clone_into(&mut self.csd.title);
            self.csd.dirty = true;
        }
    }

    pub fn flush_titlebar(&mut self) {
        if !self.csd.dirty || !self.configured_once {
            return;
        }
        self.csd.dirty = false;
        if self.csd_active() {
            self.present_titlebar();
        } else {
            self.hide_titlebar();
        }
    }

    fn hide_titlebar(&mut self) {
        let Some(s) = self.surfaces.as_ref() else {
            return;
        };
        if !self.csd.shown {
            return;
        }
        s.titlebar_surface.attach(None, 0, 0);
        s.titlebar_surface.commit();
        self.csd.shown = false;
        tracing::info!(
            target: "wayland.host",
            server_side = self.has_server_decoration,
            fullscreen = self.fullscreen,
            "hid client-side titlebar"
        );
    }

    fn present_titlebar(&mut self) {
        let text = self.csd.text.get_or_insert_with(TitleText::load);
        let visual = TitlebarVisual {
            title: &self.csd.title,
            activated: self.activated,
            maximized: self.maximized,
            hovered: self.csd.input.hovered,
            pressed: self.csd.input.pressed,
        };
        let frame = render_titlebar(&visual, self.logical_w, self.scale_120, text);
        let backend = text.backend();
        let Some(s) = self.surfaces.as_ref() else {
            return;
        };
        let (Some(shm), Ok((fd, size))) = (s.shm.as_ref(), create_shm_memfd(&frame.pixels)) else {
            return;
        };
        let Ok(size) = i32::try_from(size) else {
            return;
        };
        let id = self.csd.next_buffer;
        self.csd.next_buffer = self.csd.next_buffer.saturating_add(1);
        let (w, h) = (i32::from(frame.width), i32::from(frame.height));
        let pool = shm.create_pool(fd.as_fd(), size, &self.qh, ());
        let buffer = pool.create_buffer(
            0,
            w,
            h,
            w.saturating_mul(4),
            wl_shm::Format::Xrgb8888,
            &self.qh,
            HostBufferTag::Titlebar(id),
        );
        s.titlebar_viewport
            .set_destination(i32::from(self.logical_w), i32::from(CSD_TITLEBAR_HEIGHT));
        s.titlebar_surface.attach(Some(&buffer), 0, 0);
        s.titlebar_surface.damage_buffer(0, 0, w, h);
        s.titlebar_surface.commit();
        self.csd.buffers.insert(id, (pool, fd));
        if !self.csd.shown {
            self.csd.shown = true;
            tracing::info!(
                target: "wayland.host",
                backend,
                logical_w = self.logical_w,
                logical_h = CSD_TITLEBAR_HEIGHT,
                buffer_w = frame.width,
                buffer_h = frame.height,
                scale_120 = self.scale_120,
                "showing client-side titlebar"
            );
        }
    }

    pub fn release_titlebar_buffer(&mut self, id: u64) {
        if let Some((pool, _fd)) = self.csd.buffers.remove(&id) {
            pool.destroy();
        }
    }

    pub fn apply_titlebar_response(&mut self, response: TitlebarResponse) {
        if response.redraw {
            self.csd.dirty = true;
        }
        if let Some(action) = response.action {
            self.apply_titlebar_action(action);
        }
    }

    fn apply_titlebar_action(&self, action: TitlebarAction) {
        tracing::debug!(target: "wayland.host", ?action, "titlebar action");
        let Some(s) = self.surfaces.as_ref() else {
            return;
        };
        let seat = s.seat.as_ref();
        match (action, seat) {
            (TitlebarAction::Move { serial }, Some(seat)) => s.xdg_toplevel._move(seat, serial),
            (TitlebarAction::Resize { serial, edge }, Some(seat)) => {
                s.xdg_toplevel.resize(seat, serial, edge);
            }
            (TitlebarAction::WindowMenu { serial, x, y }, Some(seat)) => {
                s.xdg_toplevel.show_window_menu(seat, serial, x, y);
            }
            (TitlebarAction::Minimize, _) => s.xdg_toplevel.set_minimized(),
            (TitlebarAction::ToggleMaximize, _) if self.maximized => {
                s.xdg_toplevel.unset_maximized();
            }
            (TitlebarAction::ToggleMaximize, _) => s.xdg_toplevel.set_maximized(),
            (TitlebarAction::Close, _) => self.ui.push_event(WaylandUiEvent::CloseRequested),
            _ => {}
        }
    }
}
