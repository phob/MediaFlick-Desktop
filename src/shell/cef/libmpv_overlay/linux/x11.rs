use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::rc::{Rc, Weak};
use std::sync::Arc;
use std::sync::atomic::Ordering;

use cef::*;
use x11rb::connection::Connection;
use x11rb::protocol::{Event, xproto::*};

use crate::playback::{NativeWindowHandle, OverlayRect, PlaybackCoordinator, PlayerCommand};
use crate::preferences::{AppSettings, WebUiWindowSettings};
use crate::shell::cef::{BrowserState, request_main_window_close};

use super::display;
use super::input;
use super::scale::Scale;
use super::window::OverlayWindow;

const SYNC_MS: i64 = 16;
const INITIAL_PRESENT_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(16);
const PRESENT_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(200);
thread_local! {
    static SURFACE: RefCell<Weak<X11Surface>> = const { RefCell::new(Weak::new()) };
}

pub(super) fn reveal() {
    let surface = SURFACE.with(|slot| slot.borrow().upgrade());
    if let Some(surface) = surface {
        surface.reveal();
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Geometry {
    pub(super) x: i16,
    pub(super) y: i16,
    pub(super) width: u16,
    pub(super) height: u16,
    pub(super) visible: bool,
    fullscreen: bool,
    maximized: bool,
}

pub(super) struct InFlightOverlay {
    pub(super) reply: crate::playback::NativeOverlayReply,
    pub(super) return_to_frame: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum OverlaySlotState {
    Ready,
    Busy,
    Failed,
}

pub(super) struct X11Surface {
    state: BrowserState,
    playback: Arc<PlaybackCoordinator>,
    window: RefCell<Option<OverlayWindow>>,
    browser: RefCell<Option<Browser>>,
    geometry: Cell<Geometry>,
    scale: Cell<Scale>,
    outputs: RefCell<Vec<display::Output>>,
    pub(super) closing: Cell<bool>,
    pub(super) frame: RefCell<Vec<u8>>,
    pub(super) frame_size: Cell<(u16, u16)>,
    pub(super) popup: RefCell<Vec<u8>>,
    pub(super) popup_rect: RefCell<Rect>,
    pub(super) popup_visible: Cell<bool>,
    last_popup_visible: Cell<bool>,
    transparent_pixels: Cell<usize>,
    transparent_tracked: Cell<bool>,
    painted: Cell<bool>,
    pub(super) revealed: Cell<bool>,
    window_settings: Cell<WebUiWindowSettings>,
    pressed: RefCell<HashSet<u8>>,
    last_click: Cell<(u8, u32, i16, i16, i32)>,
    placement_invalidated: Cell<bool>,
    pub(super) in_flight: RefCell<Option<InFlightOverlay>>,
    pub(super) deferred_present: Cell<bool>,
}

impl X11Surface {
    pub(super) fn new(
        settings: &AppSettings,
        playback: Arc<PlaybackCoordinator>,
        state: BrowserState,
    ) -> Rc<Self> {
        let (width, height) = settings.webui_window.size();
        Rc::new(Self {
            state,
            playback,
            window: RefCell::new(None),
            browser: RefCell::new(None),
            geometry: Cell::new(Geometry {
                width: width.clamp(1, 16384) as u16,
                height: height.clamp(1, 16384) as u16,
                ..Geometry::default()
            }),
            closing: Cell::new(false),
            scale: Cell::new(Scale::default()),
            outputs: RefCell::new(Vec::new()),
            frame: RefCell::new(Vec::new()),
            frame_size: Cell::new((0, 0)),
            popup: RefCell::new(Vec::new()),
            popup_rect: RefCell::new(Rect::default()),
            popup_visible: Cell::new(false),
            last_popup_visible: Cell::new(false),
            transparent_pixels: Cell::new(0),
            transparent_tracked: Cell::new(false),
            painted: Cell::new(false),
            revealed: Cell::new(false),
            window_settings: Cell::new(settings.webui_window),
            pressed: RefCell::new(HashSet::new()),
            last_click: Cell::new((0, 0, 0, 0, 0)),
            placement_invalidated: Cell::new(true),
            in_flight: RefCell::new(None),
            deferred_present: Cell::new(false),
        })
    }

    pub(super) fn bind(&self, parent: NativeWindowHandle) -> Result<(), String> {
        let content = u32::try_from(parent.content()).map_err(|e| e.to_string())?;
        let parent = u32::try_from(parent.raw()).map_err(|e| e.to_string())?;
        let window = OverlayWindow::new(parent, content).map_err(|e| e.to_string())?;
        let geometry = self.geometry.get();
        window
            .conn
            .unmap_window(parent)
            .map_err(|e| e.to_string())?;
        let position = self.window_settings.get().position().unwrap_or((0, 0));
        window
            .conn
            .configure_window(
                parent,
                &ConfigureWindowAux::new()
                    .x(position.0)
                    .y(position.1)
                    .width(u32::from(geometry.width))
                    .height(u32::from(geometry.height)),
            )
            .map_err(|e| e.to_string())?;
        window
            .restore(self.window_settings.get())
            .map_err(|e| e.to_string())?;
        window
            .resize_content(geometry.width, geometry.height)
            .map_err(|e| e.to_string())?;
        window.set_icon();
        *self.window.borrow_mut() = Some(window);
        self.refresh_scale();
        let _ = crate::players::mpv::take_window_close_request();
        super::ACTIVE.store(true, Ordering::Release);
        Ok(())
    }

    pub(super) fn render_handler(self: &Rc<Self>) -> Option<RenderHandler> {
        Some(LinuxRenderHandler::new(Rc::clone(self)))
    }

    pub(super) fn create_browser(self: &Rc<Self>, client: &mut Client) -> Option<Browser> {
        self.sync_geometry().ok()?;
        let parent = self.window.borrow().as_ref()?.parent;
        let browser = super::create_windowless_browser(client, u64::from(parent), false)?;
        *self.browser.borrow_mut() = Some(browser.clone());
        SURFACE.with(|slot| *slot.borrow_mut() = Rc::downgrade(self));
        self.schedule();
        Some(browser)
    }

    pub(super) fn show(&self) {
        let _ = self.sync_geometry();
        if let Some(host) = self.browser_host() {
            host.set_focus(1);
        }
    }

    fn reveal(&self) {
        self.revealed.set(true);
        if !self.drain_pending_overlay_before_reveal() || self.closing.get() {
            return;
        }
        if let Some(window) = self.window.borrow().as_ref() {
            let _ = window.conn.map_window(window.parent);
            let _ = window.activate();
        }
        let _ = self.sync_geometry();
        if let Some(window) = self.window.borrow().as_ref() {
            let _ =
                window
                    .conn
                    .set_input_focus(InputFocus::PARENT, window.window, x11rb::CURRENT_TIME);
            let _ = window.conn.flush();
        }
        if let Some(host) = self.browser_host() {
            host.set_focus(1);
        }
    }

    pub(super) fn drain_pending_overlay_before_reveal(&self) -> bool {
        self.drain_pending_overlay_with_timeout(PRESENT_TIMEOUT)
    }

    pub(super) fn drain_pending_overlay_with_timeout(&self, budget: std::time::Duration) -> bool {
        let deadline = std::time::Instant::now() + budget;
        let pending = self.in_flight.borrow_mut().take();
        if let Some(pending) = pending {
            match pending.reply.recv_timeout(budget) {
                Ok(Ok(frame)) => {
                    if pending.return_to_frame {
                        let mut current = self.frame.borrow_mut();
                        if current.is_empty()
                            && self.frame_size.get() == (frame.width, frame.height)
                        {
                            *current = frame.pixels;
                        }
                    }
                }
                Ok(Err(error)) => {
                    tracing::error!(target: "cef.osr", "native UI composition failed: {error}");
                    self.close();
                    return false;
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    tracing::error!(
                        target: "cef.osr",
                        "native UI composition failed: native UI presentation did not complete: channel disconnected"
                    );
                    self.close();
                    return false;
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    tracing::warn!(
                        target: "cef.osr",
                        "timed out waiting for pending pre-reveal native UI presentation; revealing anyway"
                    );
                    *self.in_flight.borrow_mut() = Some(pending);
                    return true;
                }
            }
        }
        if self.deferred_present.replace(false) {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            let (width, height) = self.frame_size.get();
            self.present_regions_with_timeout(
                &[Rect {
                    x: 0,
                    y: 0,
                    width: i32::from(width),
                    height: i32::from(height),
                }],
                remaining,
            );
        }
        !self.closing.get()
    }

    pub(super) fn set_title(&self, title: &str) {
        if let Some(window) = self.window.borrow().as_ref() {
            let _ = window.set_title(title);
        }
    }

    pub(super) fn destroy(&self) {
        self.closing.set(true);
        self.in_flight.borrow_mut().take();
        self.deferred_present.set(false);
        self.browser.borrow_mut().take();
        self.window.borrow_mut().take();
        super::save_window_bounds(self.window_settings.get());
        super::ACTIVE.store(false, Ordering::Release);
    }

    pub(super) fn set_cursor(&self, cursor: CursorType) {
        let glyph = if cursor == CursorType::IBEAM {
            152
        } else if cursor == CursorType::HAND {
            60
        } else if cursor == CursorType::CROSS {
            34
        } else {
            68
        };
        if let Some(window) = self.window.borrow().as_ref() {
            let _ = window.cursor((cursor != CursorType::NONE).then_some(glyph));
        }
    }

    fn browser_host(&self) -> Option<BrowserHost> {
        self.browser.borrow().as_ref()?.host()
    }

    fn refresh_scale(&self) {
        *self.outputs.borrow_mut() = display::outputs();
        let next = self
            .window
            .borrow()
            .as_ref()
            .and_then(|window| Scale::query(&window.conn).ok());
        if let Some(next) = next {
            self.update_scale(self.scale_for_geometry(next, self.geometry.get()));
        }
    }

    fn scale_for_geometry(&self, scale: Scale, geometry: Geometry) -> Scale {
        let x = scale.logical(i32::from(geometry.x) + i32::from(geometry.width) / 2);
        let y = scale.logical(i32::from(geometry.y) + i32::from(geometry.height) / 2);
        scale.with_native_density(display::density_at(&self.outputs.borrow(), x, y))
    }

    fn update_scale(&self, next: Scale) -> bool {
        if next == self.scale.get() {
            return false;
        }
        self.scale.set(next);
        *self.frame.borrow_mut() = Vec::new();
        self.frame_size.set((0, 0));
        self.transparent_pixels.set(0);
        self.transparent_tracked.set(false);
        self.last_popup_visible.set(false);
        *self.popup.borrow_mut() = Vec::new();
        if let Some(host) = self.browser_host() {
            host.notify_screen_info_changed();
            host.was_resized();
        }
        true
    }

    fn schedule(self: &Rc<Self>) {
        let mut task = LinuxSurfaceTask::new(Rc::clone(self));
        if crate::shell::cef::post_delayed_ui_task(&mut task, SYNC_MS)
            == crate::shell::cef::PostOutcome::Failed
        {
            tracing::warn!(target: "cef.osr", "failed to schedule the Linux overlay");
        }
    }

    fn request_close(&self) {
        let browser = self.browser.borrow().clone();
        request_main_window_close(Some(&self.state), browser, || {
            if let Some(window) = self.window.borrow().as_ref()
                && let Err(error) = window.iconify()
            {
                tracing::warn!(target: "cef.osr", "failed to minimize the Linux window: {error}");
            }
        });
    }

    fn close(&self) {
        if !self.closing.replace(true)
            && let Some(host) = self.browser_host()
        {
            if let Ok(mut state) = self.state.lock() {
                state.close.request_force_close();
            }
            host.close_browser(1);
        }
    }

    fn sync_geometry(&self) -> Result<(), String> {
        let (geometry, resize_settled) = {
            let window = self.window.borrow();
            let window = window.as_ref().ok_or("Linux overlay is detached")?;
            let (x, y, width, height, visible) = window.geometry().map_err(|e| e.to_string())?;
            let (fullscreen, maximized) = window.state().map_err(|e| e.to_string())?;
            let next = Geometry {
                x,
                y,
                width,
                height,
                visible,
                fullscreen,
                maximized,
            };
            let misaligned = self.placement_invalidated.replace(false)
                && !window.is_aligned(&next).map_err(|e| e.to_string())?;
            if next != self.geometry.get() || misaligned {
                window
                    .place(width, height, visible)
                    .map_err(|e| e.to_string())?;
            }
            (next, window.resize_settled())
        };
        let old = self.geometry.replace(geometry);
        let scale_changed = self.update_scale(self.scale_for_geometry(self.scale.get(), geometry));
        if geometry.visible && !geometry.fullscreen && resize_settled {
            let mut settings = self.window_settings.get();
            settings.record_bounds(
                i32::from(geometry.x),
                i32::from(geometry.y),
                i32::from(geometry.width),
                i32::from(geometry.height),
                geometry.maximized,
            );
            self.window_settings.set(settings);
        }
        if let Some(host) = self.browser_host() {
            if !scale_changed && (old.width != geometry.width || old.height != geometry.height) {
                *self.frame.borrow_mut() = Vec::new();
                self.frame_size.set((0, 0));
                host.was_resized();
            }
            if old.x != geometry.x || old.y != geometry.y {
                host.notify_move_or_resize_started();
            }
            if old.visible != geometry.visible {
                host.was_hidden(i32::from(!geometry.visible));
            }
        }
        Ok(())
    }

    fn tick(&self) -> bool {
        if self.closing.get() {
            return false;
        }
        if !self.flush_in_flight_overlay() {
            return false;
        }
        if crate::players::mpv::take_window_close_request() {
            self.request_close();
        }
        if self.sync_geometry().is_err() {
            self.close();
            return false;
        }
        for _ in 0..256 {
            let event = self
                .window
                .borrow()
                .as_ref()
                .and_then(|w| w.conn.poll_for_event().ok().flatten());
            let Some(event) = event else {
                break;
            };
            self.handle_event(&event);
            if self.closing.get() {
                return false;
            }
        }
        true
    }

    fn handle_event(&self, event: &Event) {
        let Some(host) = self.browser_host() else {
            return;
        };
        match event {
            Event::MotionNotify(e) => host.send_mouse_move_event(
                Some(&MouseEvent {
                    x: self.scale.get().logical(i32::from(e.event_x)),
                    y: self.scale.get().logical(i32::from(e.event_y)),
                    modifiers: input::modifiers(e.state),
                }),
                0,
            ),
            Event::LeaveNotify(e) => host.send_mouse_move_event(
                Some(&MouseEvent {
                    x: self.scale.get().logical(i32::from(e.event_x)),
                    y: self.scale.get().logical(i32::from(e.event_y)),
                    modifiers: input::modifiers(e.state),
                }),
                1,
            ),
            Event::ButtonPress(e) => self.button(&host, e, false),
            Event::ButtonRelease(e) => self.button(&host, e, true),
            Event::KeyPress(e) => self.key(&host, e, false),
            Event::KeyRelease(e) => self.key(&host, e, true),
            Event::FocusIn(_) | Event::FocusOut(_) => self.sync_focus(&host),
            Event::Expose(_) => self.present(),
            Event::ConfigureNotify(e)
                if self
                    .window
                    .borrow()
                    .as_ref()
                    .is_some_and(|w| e.window == w.root) =>
            {
                self.refresh_scale();
            }
            Event::ConfigureNotify(_) | Event::MapNotify(_) => self.placement_invalidated.set(true),
            Event::PropertyNotify(e) if e.atom == u32::from(AtomEnum::RESOURCE_MANAGER) => {
                self.refresh_scale()
            }
            Event::ClientMessage(e) => {
                let close = self
                    .window
                    .borrow()
                    .as_ref()
                    .is_some_and(|w| e.data.as_data32()[0] == w.delete);
                if close {
                    self.request_close();
                }
            }
            _ => {}
        }
    }

    fn sync_focus(&self, host: &BrowserHost) {
        let focused = self
            .window
            .borrow()
            .as_ref()
            .map(OverlayWindow::focus_browser);
        match focused {
            Some(Ok(focused)) => {
                if !focused {
                    self.pressed.borrow_mut().clear();
                }
                host.set_focus(i32::from(focused));
            }
            Some(Err(error)) => {
                tracing::warn!(target: "cef.osr", "failed to synchronize Linux browser focus: {error}");
            }
            None => {}
        }
    }

    fn button(&self, host: &BrowserHost, e: &ButtonPressEvent, up: bool) {
        let mouse = MouseEvent {
            x: self.scale.get().logical(i32::from(e.event_x)),
            y: self.scale.get().logical(i32::from(e.event_y)),
            modifiers: input::modifiers(e.state),
        };
        if !up {
            if let Some(window) = self.window.borrow().as_ref() {
                let _ = window
                    .conn
                    .set_input_focus(InputFocus::PARENT, window.window, e.time);
                let _ = window.conn.flush();
            }
            host.set_focus(1);
        }
        match e.detail {
            4..=7 if !up => {
                let (x, y) = match e.detail {
                    4 => (0, 120),
                    5 => (0, -120),
                    6 => (120, 0),
                    _ => (-120, 0),
                };
                host.send_mouse_wheel_event(Some(&mouse), x, y);
            }
            1..=3 => {
                if e.detail == 3
                    && matches!(
                        self.playback.snapshot().now_playing,
                        Some(crate::playback::NowPlaying::Video)
                    )
                {
                    if !up {
                        self.playback
                            .control(PlayerCommand::SetPause(!self.playback.snapshot().paused));
                    }
                    return;
                }
                let button = match e.detail {
                    1 => MouseButtonType::LEFT,
                    2 => MouseButtonType::MIDDLE,
                    _ => MouseButtonType::RIGHT,
                };
                let (previous, time, x, y, count) = self.last_click.get();
                let count = if up {
                    count
                } else if previous == e.detail
                    && e.time.wrapping_sub(time) <= 500
                    && (i32::from(x) - i32::from(e.event_x)).abs() <= self.scale.get().physical(4)
                    && (i32::from(y) - i32::from(e.event_y)).abs() <= self.scale.get().physical(4)
                {
                    count % 3 + 1
                } else {
                    1
                };
                if !up {
                    self.last_click
                        .set((e.detail, e.time, e.event_x, e.event_y, count));
                }
                host.send_mouse_click_event(Some(&mouse), button, i32::from(up), count);
            }
            _ => {}
        }
    }

    fn key(&self, host: &BrowserHost, e: &KeyPressEvent, up: bool) {
        let repeated = if up {
            self.pressed.borrow_mut().remove(&e.detail);
            false
        } else {
            !self.pressed.borrow_mut().insert(e.detail)
        };
        let symbols = self
            .window
            .borrow()
            .as_ref()
            .and_then(|w| input::keysym(&w.conn, e));
        let Some(symbols) = symbols else {
            return;
        };
        if e.state.contains(KeyButMask::MOD1) && symbols.0 == 0xffc1 {
            if !up {
                self.request_close();
            }
            return;
        }
        input::send_key(host, e, symbols, up, repeated);
    }

    fn paint(
        &self,
        kind: PaintElementType,
        dirty: &[Rect],
        buffer: *const u8,
        width: i32,
        height: i32,
    ) {
        if buffer.is_null() || !(1..=16384).contains(&width) || !(1..=16384).contains(&height) {
            return;
        }
        if !self.painted.replace(true) {
            tracing::info!(target: "cef.osr", width, height, "received first Linux CEF frame");
        }
        let length = width as usize * height as usize * 4;
        // SAFETY: CEF provides width * height premultiplied BGRA pixels valid
        // until OnPaint returns. Retain a copy, never its borrowed pointer.
        let pixels = unsafe { std::slice::from_raw_parts(buffer, length) };
        if kind == PaintElementType::VIEW {
            let geometry = self.geometry.get();
            let scale = self.scale.get();
            let size = (
                scale.raster_extent(geometry.width),
                scale.raster_extent(geometry.height),
            );
            if i32::from(size.0) != width || i32::from(size.1) != height {
                return;
            }
            self.frame_size.set(size);
            let mut frame = self.frame.borrow_mut();
            let resized = frame.len() != length;
            if resized {
                frame.clear();
                frame.extend_from_slice(pixels);
                self.transparent_pixels
                    .set(count_transparent_pixels(pixels));
                self.transparent_tracked.set(true);
            } else if self.transparent_tracked.get() {
                let mut transparent = self.transparent_pixels.get();
                update_regions_tracking(
                    &mut frame,
                    pixels,
                    size.0,
                    size.1,
                    dirty,
                    &mut transparent,
                );
                self.transparent_pixels.set(transparent);
            } else {
                update_regions(&mut frame, pixels, size.0, size.1, dirty);
            }
            drop(frame);
            if !self.popup_visible.get() && !resized {
                self.present_regions(dirty);
                return;
            }
        } else if kind == PaintElementType::POPUP {
            let rect = self.scale.get().raster_rect(&self.popup_rect.borrow());
            if rect.width != width || rect.height != height {
                return;
            }
            self.popup.borrow_mut().clear();
            self.popup.borrow_mut().extend_from_slice(pixels);
        }
        self.present();
    }

    pub(super) fn present(&self) {
        let (width, height) = self.frame_size.get();
        self.present_regions(&[Rect {
            x: 0,
            y: 0,
            width: i32::from(width),
            height: i32::from(height),
        }]);
    }

    pub(super) fn poll_in_flight_overlay(&self) -> OverlaySlotState {
        let poll = {
            let in_flight = self.in_flight.borrow();
            let Some(pending) = in_flight.as_ref() else {
                return OverlaySlotState::Ready;
            };
            match pending.reply.try_recv() {
                Ok(result) => Some(Ok(result)),
                Err(std::sync::mpsc::TryRecvError::Empty) => None,
                Err(std::sync::mpsc::TryRecvError::Disconnected) => Some(Err(
                    "native UI presentation did not complete: channel disconnected".to_string(),
                )),
            }
        };
        let Some(completed) = poll else {
            return OverlaySlotState::Busy;
        };
        let return_to_frame = self
            .in_flight
            .borrow_mut()
            .take()
            .is_some_and(|pending| pending.return_to_frame);
        match completed {
            Ok(Ok(frame)) => {
                if return_to_frame {
                    let mut current = self.frame.borrow_mut();
                    if current.is_empty() && self.frame_size.get() == (frame.width, frame.height) {
                        *current = frame.pixels;
                    }
                }
                OverlaySlotState::Ready
            }
            Ok(Err(error)) | Err(error) => {
                tracing::error!(target: "cef.osr", "native UI composition failed: {error}");
                self.close();
                OverlaySlotState::Failed
            }
        }
    }

    pub(super) fn flush_in_flight_overlay(&self) -> bool {
        match self.poll_in_flight_overlay() {
            OverlaySlotState::Ready => {
                if self.deferred_present.replace(false) {
                    self.present();
                }
                !self.closing.get()
            }
            OverlaySlotState::Busy => true,
            OverlaySlotState::Failed => false,
        }
    }

    fn present_regions(&self, dirty: &[Rect]) {
        let timeout = if self.revealed.get() {
            PRESENT_TIMEOUT
        } else {
            INITIAL_PRESENT_TIMEOUT
        };
        self.present_regions_with_timeout(dirty, timeout);
    }

    pub(super) fn present_regions_with_timeout(
        &self,
        dirty: &[Rect],
        timeout: std::time::Duration,
    ) {
        if self.closing.get() {
            return;
        }
        match self.poll_in_flight_overlay() {
            OverlaySlotState::Ready => {}
            OverlaySlotState::Busy => {
                self.deferred_present.set(true);
                return;
            }
            OverlaySlotState::Failed => return,
        }
        let (width, height) = self.frame_size.get();
        let frame = std::mem::take(&mut *self.frame.borrow_mut());
        if width == 0 || height == 0 || frame.len() != usize::from(width) * usize::from(height) * 4
        {
            *self.frame.borrow_mut() = frame;
            return;
        }
        let popup_visible = self.popup_visible.get();
        let had_popup = self.last_popup_visible.replace(popup_visible);
        let was_deferred = self.deferred_present.get();
        let dirty_rects = if popup_visible || had_popup || was_deferred || dirty.is_empty() {
            Vec::new()
        } else {
            collect_dirty_overlay_rects(dirty, width, height)
        };
        let exposes_video = (!popup_visible && self.transparent_tracked.get())
            .then(|| self.transparent_pixels.get() > 0);
        let geometry = self.geometry.get();
        let display_size = (geometry.width > 0 && geometry.height > 0)
            .then_some((geometry.width, geometry.height));
        let pixels = if popup_visible {
            let mut composed = frame.clone();
            blend_popup(
                &mut composed,
                width,
                height,
                &self.popup.borrow(),
                &self.scale.get().raster_rect(&self.popup_rect.borrow()),
            );
            *self.frame.borrow_mut() = frame;
            composed
        } else {
            frame
        };
        match self.playback.present_overlay(
            crate::playback::NativeOverlayFrame {
                pixels,
                width,
                height,
                dirty: dirty_rects,
                exposes_video,
                display_size,
            },
            timeout,
        ) {
            Ok(crate::playback::OverlayPresentation::Presented(frame)) => {
                if !popup_visible {
                    *self.frame.borrow_mut() = frame.pixels;
                }
                self.deferred_present.set(false);
            }
            Ok(crate::playback::OverlayPresentation::TimedOut(reply)) => {
                if self.revealed.get() {
                    tracing::warn!(
                        target: "cef.osr",
                        width,
                        height,
                        "timed out waiting for native UI presentation; skipping frame"
                    );
                } else {
                    tracing::debug!(
                        target: "cef.osr",
                        width,
                        height,
                        "continuing pre-reveal native UI presentation asynchronously"
                    );
                }
                *self.in_flight.borrow_mut() = Some(InFlightOverlay {
                    reply,
                    return_to_frame: !popup_visible,
                });
            }
            Err(error) => {
                tracing::error!(target: "cef.osr", "native UI composition failed: {error}");
                self.close();
            }
        }
    }
}

fn clipped_rect(rect: &Rect, width: u16, height: u16) -> Option<Rect> {
    let x = rect.x.max(0);
    let y = rect.y.max(0);
    let right = rect.x.saturating_add(rect.width).min(i32::from(width));
    let bottom = rect.y.saturating_add(rect.height).min(i32::from(height));
    (right > x && bottom > y).then_some(Rect {
        x,
        y,
        width: right - x,
        height: bottom - y,
    })
}

pub(super) fn update_regions(
    frame: &mut [u8],
    pixels: &[u8],
    width: u16,
    height: u16,
    dirty: &[Rect],
) {
    for rect in dirty.iter().filter_map(|r| clipped_rect(r, width, height)) {
        for y in rect.y..rect.y + rect.height {
            let offset = (y as usize * usize::from(width) + rect.x as usize) * 4;
            let end = offset + rect.width as usize * 4;
            frame[offset..end].copy_from_slice(&pixels[offset..end]);
        }
    }
}

fn count_transparent_pixels(pixels: &[u8]) -> usize {
    pixels
        .as_chunks::<4>()
        .0
        .iter()
        .filter(|pixel| pixel[3] == 0)
        .count()
}

fn update_regions_tracking(
    frame: &mut [u8],
    pixels: &[u8],
    width: u16,
    height: u16,
    dirty: &[Rect],
    transparent_pixels: &mut usize,
) {
    for rect in dirty.iter().filter_map(|r| clipped_rect(r, width, height)) {
        for y in rect.y..rect.y + rect.height {
            let offset = (y as usize * usize::from(width) + rect.x as usize) * 4;
            let end = offset + rect.width as usize * 4;
            let dst = &mut frame[offset..end];
            let src = &pixels[offset..end];
            let old_zero = count_transparent_pixels(dst);
            let new_zero = count_transparent_pixels(src);
            dst.copy_from_slice(src);
            *transparent_pixels = transparent_pixels
                .saturating_sub(old_zero)
                .saturating_add(new_zero);
        }
    }
}

fn collect_dirty_overlay_rects(dirty: &[Rect], width: u16, height: u16) -> Vec<OverlayRect> {
    let mut rects = Vec::with_capacity(dirty.len());
    for rect in dirty.iter().filter_map(|r| clipped_rect(r, width, height)) {
        let Ok(x) = u16::try_from(rect.x) else {
            return Vec::new();
        };
        let Ok(y) = u16::try_from(rect.y) else {
            return Vec::new();
        };
        let Ok(w) = u16::try_from(rect.width) else {
            return Vec::new();
        };
        let Ok(h) = u16::try_from(rect.height) else {
            return Vec::new();
        };
        if x == 0 && y == 0 && w == width && h == height {
            return Vec::new();
        }
        rects.push(OverlayRect {
            x,
            y,
            width: w,
            height: h,
        });
    }
    rects
}

pub(super) fn blend_popup(frame: &mut [u8], width: u16, height: u16, popup: &[u8], rect: &Rect) {
    if rect.width <= 0
        || rect.height <= 0
        || popup.len() != rect.width as usize * rect.height as usize * 4
    {
        return;
    }
    for y in rect.y.max(0)..(rect.y.saturating_add(rect.height)).min(i32::from(height)) {
        for x in rect.x.max(0)..(rect.x.saturating_add(rect.width)).min(i32::from(width)) {
            let src = ((y - rect.y) as usize * rect.width as usize + (x - rect.x) as usize) * 4;
            let dst = (y as usize * usize::from(width) + x as usize) * 4;
            let inverse_alpha = 255 - u16::from(popup[src + 3]);
            for channel in 0..4 {
                frame[dst + channel] = (u16::from(popup[src + channel])
                    + (u16::from(frame[dst + channel]) * inverse_alpha + 127) / 255)
                    .min(255) as u8;
            }
        }
    }
}

wrap_task! {
    struct LinuxSurfaceTask { surface: Rc<X11Surface> }
    impl Task { fn execute(&self) { if self.surface.tick() { self.surface.schedule(); } } }
}

wrap_render_handler! {
    struct LinuxRenderHandler { surface: Rc<X11Surface> }
    impl RenderHandler {
        fn view_rect(&self, _browser: Option<&mut Browser>, rect: Option<&mut Rect>) {
            if let Some(rect) = rect { let g = self.surface.geometry.get();
                let scale = self.surface.scale.get();
                *rect = Rect { x: 0, y: 0, width: scale.logical_extent(g.width), height: scale.logical_extent(g.height) }; }
        }
        fn screen_info(&self, _browser: Option<&mut Browser>, info: Option<&mut ScreenInfo>) -> i32 {
            let Some(info) = info else { return 0; };
            let g = self.surface.geometry.get();
            let scale = self.surface.scale.get();
            info.device_scale_factor = scale.factor();
            info.depth = 32;
            info.depth_per_component = 8;
            info.rect = Rect { x: scale.logical(i32::from(g.x)), y: scale.logical(i32::from(g.y)), width: scale.logical_extent(g.width), height: scale.logical_extent(g.height) };
            info.available_rect = info.rect.clone();
            1
        }
        fn screen_point(&self, _browser: Option<&mut Browser>, view_x: i32, view_y: i32,
            screen_x: Option<&mut i32>, screen_y: Option<&mut i32>) -> i32 {
            let (Some(x), Some(y)) = (screen_x, screen_y) else { return 0; };
            let g = self.surface.geometry.get(); let scale = self.surface.scale.get();
            *x = i32::from(g.x) + scale.physical(view_x); *y = i32::from(g.y) + scale.physical(view_y); 1
        }
        fn on_paint(&self, _browser: Option<&mut Browser>, type_: PaintElementType,
            dirty_rects: Option<&[Rect]>, buffer: *const u8, width: i32, height: i32) {
            self.surface.paint(type_, dirty_rects.unwrap_or_default(), buffer, width, height);
        }
        fn on_popup_show(&self, _browser: Option<&mut Browser>, show: i32) {
            self.surface.popup_visible.set(show != 0); self.surface.present();
        }
        fn on_popup_size(&self, _browser: Option<&mut Browser>, rect: Option<&Rect>) {
            if let Some(rect) = rect { *self.surface.popup_rect.borrow_mut() = rect.clone(); }
        }
    }
}
