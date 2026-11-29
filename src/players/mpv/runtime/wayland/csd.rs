use std::time::{Duration, Instant};

use wayland_protocols::xdg::shell::client::xdg_toplevel::ResizeEdge;

use super::csd_text::{TextArea, TitleText};
use super::physical_extent;

pub(super) const CSD_TITLEBAR_HEIGHT: u16 = 38;
pub(super) const RESIZE_BORDER_PX: i32 = 6;
pub(super) const BTN_LEFT: u32 = 0x110;
pub(super) const BTN_RIGHT: u32 = 0x111;
const BUTTON_SLOT: i32 = 34;
const BUTTON_RIGHT_PAD: i32 = 6;
const TITLE_MARGIN: i32 = 12;
const DOUBLE_CLICK: Duration = Duration::from_millis(400);
const CLICK_SLOP_PX: i32 = 4;
const DRAG_THRESHOLD_SQ: i32 = 16;
const BUTTON_RADIUS: f64 = 12.0;
const TITLE_FONT_PX: f64 = 13.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Rgb(pub u8, pub u8, pub u8);

pub(super) const BG_ACTIVE: Rgb = Rgb(0x0f, 0x15, 0x12);
pub(super) const BG_INACTIVE: Rgb = Rgb(0x0a, 0x10, 0x0d);
pub(super) const BORDER: Rgb = Rgb(0x20, 0x2c, 0x27);
const FG_ACTIVE: Rgb = Rgb(0xe6, 0xed, 0xe9);
const FG_INACTIVE: Rgb = Rgb(0x83, 0x95, 0x8b);
const HOVER_FILL: Rgb = Rgb(0x20, 0x2c, 0x27);
const PRESSED_FILL: Rgb = Rgb(0x2c, 0x3b, 0x34);
pub(super) const CLOSE_HOVER: Rgb = Rgb(0xc4, 0x2b, 0x1c);
pub(super) const CLOSE_PRESSED: Rgb = Rgb(0xa3, 0x22, 0x15);
const CLOSE_GLYPH: Rgb = Rgb(0xff, 0xff, 0xff);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum CaptionButton {
    Minimize,
    Maximize,
    Close,
}

impl CaptionButton {
    pub const ALL: [Self; 3] = [Self::Minimize, Self::Maximize, Self::Close];

    const fn index(self) -> i32 {
        match self {
            Self::Minimize => 0,
            Self::Maximize => 1,
            Self::Close => 2,
        }
    }

    const fn action(self) -> TitlebarAction {
        match self {
            Self::Minimize => TitlebarAction::Minimize,
            Self::Maximize => TitlebarAction::ToggleMaximize,
            Self::Close => TitlebarAction::Close,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct LogicalRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl LogicalRect {
    pub const fn contains(self, x: i32, y: i32) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct TitlebarLayout {
    pub width: i32,
}

impl TitlebarLayout {
    pub fn new(width: u16) -> Self {
        Self {
            width: i32::from(width),
        }
    }

    pub fn button_rect(self, button: CaptionButton) -> LogicalRect {
        let first = self.width - BUTTON_RIGHT_PAD - BUTTON_SLOT * 3;
        LogicalRect {
            x: first + BUTTON_SLOT * button.index(),
            y: 0,
            w: BUTTON_SLOT,
            h: i32::from(CSD_TITLEBAR_HEIGHT),
        }
    }

    pub fn button_at(self, x: i32, y: i32) -> Option<CaptionButton> {
        CaptionButton::ALL
            .into_iter()
            .find(|button| self.button_rect(*button).contains(x, y))
    }

    pub fn title_box(self) -> LogicalRect {
        let right = self.button_rect(CaptionButton::Minimize).x - TITLE_MARGIN;
        LogicalRect {
            x: TITLE_MARGIN,
            y: 0,
            w: (right - TITLE_MARGIN).max(0),
            h: i32::from(CSD_TITLEBAR_HEIGHT) - 1,
        }
    }

    pub fn resize_edge_at(self, x: i32, y: i32) -> ResizeEdge {
        let top = y < RESIZE_BORDER_PX;
        let left = x < RESIZE_BORDER_PX;
        let right = x >= self.width - RESIZE_BORDER_PX;
        match (top, left, right) {
            (true, true, _) => ResizeEdge::TopLeft,
            (true, _, true) => ResizeEdge::TopRight,
            (true, _, _) => ResizeEdge::Top,
            (_, true, _) => ResizeEdge::Left,
            (_, _, true) => ResizeEdge::Right,
            _ => ResizeEdge::None,
        }
    }
}

pub(super) fn place_title(total_w: i32, box_x: i32, box_w: i32, text_w: i32) -> (i32, i32) {
    let box_w = box_w.max(0);
    let text_w = text_w.max(0);
    let centered = (total_w - text_w) / 2;
    if centered >= box_x && centered + text_w <= box_x + box_w {
        return (centered, text_w);
    }
    let width = text_w.min(box_w);
    (box_x + (box_w - width) / 2, width)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum TitlebarAction {
    Move { serial: u32 },
    Resize { serial: u32, edge: ResizeEdge },
    WindowMenu { serial: u32, x: i32, y: i32 },
    Minimize,
    ToggleMaximize,
    Close,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct TitlebarResponse {
    pub redraw: bool,
    pub action: Option<TitlebarAction>,
}

impl TitlebarResponse {
    const fn act(action: TitlebarAction) -> Self {
        Self {
            redraw: false,
            action: Some(action),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct TitlebarButtonEvent {
    pub x: i32,
    pub y: i32,
    pub button: u32,
    pub pressed: bool,
    pub serial: u32,
    pub now: Instant,
    pub resizable: bool,
}

impl TitlebarButtonEvent {
    fn border_edge(self, layout: TitlebarLayout) -> Option<ResizeEdge> {
        let edge = layout.resize_edge_at(self.x, self.y);
        (self.resizable && edge != ResizeEdge::None).then_some(edge)
    }
}

#[derive(Debug, Default)]
pub(super) struct TitlebarInput {
    pub hovered: Option<CaptionButton>,
    pub pressed: Option<CaptionButton>,
    drag: Option<(u32, i32, i32)>,
    last_click: Option<(Instant, i32, i32)>,
}

impl TitlebarInput {
    pub fn motion(
        &mut self,
        layout: TitlebarLayout,
        x: i32,
        y: i32,
        resizable: bool,
    ) -> TitlebarResponse {
        let on_border = resizable && layout.resize_edge_at(x, y) != ResizeEdge::None;
        let hovered = if on_border {
            None
        } else {
            layout.button_at(x, y)
        };
        let redraw = hovered != self.hovered;
        self.hovered = hovered;
        let action = match self.drag {
            Some((serial, px, py)) if (x - px).pow(2) + (y - py).pow(2) >= DRAG_THRESHOLD_SQ => {
                self.drag = None;
                self.last_click = None;
                Some(TitlebarAction::Move { serial })
            }
            _ => None,
        };
        TitlebarResponse { redraw, action }
    }

    pub fn button(
        &mut self,
        layout: TitlebarLayout,
        event: TitlebarButtonEvent,
    ) -> TitlebarResponse {
        match (event.button, event.pressed) {
            (BTN_LEFT, true) => self.left_press(layout, event),
            (BTN_LEFT, false) => self.left_release(layout, event),
            (BTN_RIGHT, true) if event.border_edge(layout).is_none() => {
                self.drag = None;
                TitlebarResponse::act(TitlebarAction::WindowMenu {
                    serial: event.serial,
                    x: event.x,
                    y: event.y,
                })
            }
            _ => TitlebarResponse::default(),
        }
    }

    fn left_press(
        &mut self,
        layout: TitlebarLayout,
        event: TitlebarButtonEvent,
    ) -> TitlebarResponse {
        self.drag = None;
        if let Some(edge) = event.border_edge(layout) {
            self.last_click = None;
            return TitlebarResponse::act(TitlebarAction::Resize {
                serial: event.serial,
                edge,
            });
        }
        if let Some(button) = layout.button_at(event.x, event.y) {
            self.last_click = None;
            self.pressed = Some(button);
            return TitlebarResponse {
                redraw: true,
                action: None,
            };
        }
        let double = self.last_click.is_some_and(|(at, px, py)| {
            event.now.saturating_duration_since(at) <= DOUBLE_CLICK
                && (event.x - px).abs() <= CLICK_SLOP_PX
                && (event.y - py).abs() <= CLICK_SLOP_PX
        });
        if double {
            self.last_click = None;
            return TitlebarResponse::act(TitlebarAction::ToggleMaximize);
        }
        self.last_click = Some((event.now, event.x, event.y));
        self.drag = Some((event.serial, event.x, event.y));
        TitlebarResponse::default()
    }

    fn left_release(
        &mut self,
        layout: TitlebarLayout,
        event: TitlebarButtonEvent,
    ) -> TitlebarResponse {
        self.drag = None;
        let Some(button) = self.pressed.take() else {
            return TitlebarResponse::default();
        };
        TitlebarResponse {
            redraw: true,
            action: (layout.button_at(event.x, event.y) == Some(button)).then(|| button.action()),
        }
    }

    pub fn leave(&mut self) -> bool {
        let redraw = self.hovered.is_some() || self.pressed.is_some();
        self.hovered = None;
        self.pressed = None;
        self.drag = None;
        redraw
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct TitlebarVisual<'a> {
    pub title: &'a str,
    pub activated: bool,
    pub maximized: bool,
    pub hovered: Option<CaptionButton>,
    pub pressed: Option<CaptionButton>,
}

#[derive(Debug)]
pub(super) struct Canvas {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<u8>,
}

impl Canvas {
    fn filled(width: usize, height: usize, color: Rgb) -> Self {
        Self {
            width,
            height,
            pixels: [color.2, color.1, color.0, 255].repeat(width * height),
        }
    }

    pub fn blend(&mut self, x: usize, y: usize, color: Rgb, coverage: f64) {
        if coverage <= 0.0 || x >= self.width || y >= self.height {
            return;
        }
        let alpha = coverage.min(1.0);
        let idx = (y * self.width + x) * 4;
        for (offset, channel) in [(0, color.2), (1, color.1), (2, color.0)] {
            let dst = f64::from(self.pixels[idx + offset]);
            self.pixels[idx + offset] = (dst + (f64::from(channel) - dst) * alpha).round() as u8;
        }
    }
}

#[derive(Debug)]
pub(super) struct TitlebarFrame {
    pub width: u16,
    pub height: u16,
    pub pixels: Vec<u8>,
}

pub(super) fn render_titlebar(
    visual: &TitlebarVisual<'_>,
    logical_w: u16,
    scale_120: u32,
    text: &TitleText,
) -> TitlebarFrame {
    let scale = f64::from(if scale_120 == 0 { 120 } else { scale_120 }) / 120.0;
    let width = physical_extent(i32::from(logical_w), scale_120);
    let height = physical_extent(i32::from(CSD_TITLEBAR_HEIGHT), scale_120);
    let (bg, fg) = if visual.activated {
        (BG_ACTIVE, FG_ACTIVE)
    } else {
        (BG_INACTIVE, FG_INACTIVE)
    };
    let mut canvas = Canvas::filled(usize::from(width), usize::from(height), bg);
    let border = (scale.round() as usize).clamp(1, canvas.height);
    for y in canvas.height - border..canvas.height {
        for x in 0..canvas.width {
            canvas.blend(x, y, BORDER, 1.0);
        }
    }
    let layout = TitlebarLayout::new(logical_w);
    let title_box = layout.title_box();
    let to_px = |v: i32| (f64::from(v) * scale).round() as i32;
    let area = TextArea {
        total_w: i32::from(width),
        box_x: to_px(title_box.x),
        box_w: to_px(title_box.x + title_box.w) - to_px(title_box.x),
        height: i32::from(height) - i32::try_from(border).unwrap_or(1),
        font_px: TITLE_FONT_PX * scale,
    };
    text.draw(&mut canvas, visual.title, area, fg);
    for button in CaptionButton::ALL {
        draw_button(
            &mut canvas,
            layout.button_rect(button),
            button,
            visual,
            scale,
            fg,
        );
    }
    TitlebarFrame {
        width,
        height,
        pixels: canvas.pixels,
    }
}

fn button_colors(
    button: CaptionButton,
    visual: &TitlebarVisual<'_>,
    fg: Rgb,
) -> (Option<Rgb>, Rgb) {
    let hovered = visual.hovered == Some(button);
    let pressed = hovered && visual.pressed == Some(button);
    let close = button == CaptionButton::Close;
    let fill = match (pressed, hovered, close) {
        (true, _, true) => Some(CLOSE_PRESSED),
        (true, _, false) => Some(PRESSED_FILL),
        (false, true, true) => Some(CLOSE_HOVER),
        (false, true, false) => Some(HOVER_FILL),
        _ => None,
    };
    let glyph = if close && fill.is_some() {
        CLOSE_GLYPH
    } else {
        fg
    };
    (fill, glyph)
}

fn draw_button(
    canvas: &mut Canvas,
    rect: LogicalRect,
    button: CaptionButton,
    visual: &TitlebarVisual<'_>,
    scale: f64,
    fg: Rgb,
) {
    let (fill, glyph) = button_colors(button, visual, fg);
    let stroke = scale.round().max(1.0);
    let snap = |v: f64| {
        if stroke % 2.0 == 1.0 {
            v.floor() + 0.5
        } else {
            v.round()
        }
    };
    let cx = snap((f64::from(rect.x) + f64::from(rect.w) / 2.0) * scale);
    let cy = snap(f64::from(CSD_TITLEBAR_HEIGHT) / 2.0 * scale);
    let radius = BUTTON_RADIUS * scale;
    let icon = Icon::for_button(button, visual.maximized, |v| (v * scale).round());
    let x0 = (cx - radius - 1.0).max(0.0) as usize;
    let y0 = (cy - radius - 1.0).max(0.0) as usize;
    let x1 = ((cx + radius + 1.0) as usize).min(canvas.width);
    let y1 = ((cy + radius + 1.0) as usize).min(canvas.height);
    for y in y0..y1 {
        for x in x0..x1 {
            let (dx, dy) = (x as f64 + 0.5 - cx, y as f64 + 0.5 - cy);
            if let Some(fill) = fill {
                canvas.blend(x, y, fill, radius + 0.5 - dx.hypot(dy));
            }
            canvas.blend(x, y, glyph, stroke / 2.0 + 0.5 - icon.distance(dx, dy));
        }
    }
}

enum Icon {
    Minimize { half: f64 },
    Maximize { half: f64 },
    Restore { half: f64, offset: f64 },
    Close { half: f64 },
}

impl Icon {
    fn for_button(button: CaptionButton, maximized: bool, unit: impl Fn(f64) -> f64) -> Self {
        match (button, maximized) {
            (CaptionButton::Minimize, _) => Self::Minimize { half: unit(5.0) },
            (CaptionButton::Maximize, false) => Self::Maximize { half: unit(4.0) },
            (CaptionButton::Maximize, true) => Self::Restore {
                half: unit(3.0),
                offset: unit(1.0).max(1.0),
            },
            (CaptionButton::Close, _) => Self::Close { half: unit(4.0) },
        }
    }

    fn distance(&self, x: f64, y: f64) -> f64 {
        match *self {
            Self::Minimize { half } => segment_distance(x, y, (-half, 0.0), (half, 0.0)),
            Self::Maximize { half } => box_distance(x, y, half).abs(),
            Self::Restore { half, offset } => {
                let front = box_distance(x + offset, y - offset, half);
                let back = box_distance(x - offset, y + offset, half).abs();
                if front > 0.0 {
                    front.min(back)
                } else {
                    front.abs()
                }
            }
            Self::Close { half } => segment_distance(x, y, (-half, -half), (half, half))
                .min(segment_distance(x, y, (-half, half), (half, -half))),
        }
    }
}

fn segment_distance(x: f64, y: f64, a: (f64, f64), b: (f64, f64)) -> f64 {
    let (abx, aby) = (b.0 - a.0, b.1 - a.1);
    let (apx, apy) = (x - a.0, y - a.1);
    let len_sq = abx.mul_add(abx, aby * aby);
    let t = if len_sq == 0.0 {
        0.0
    } else {
        (apx.mul_add(abx, apy * aby) / len_sq).clamp(0.0, 1.0)
    };
    (apx - abx * t).hypot(apy - aby * t)
}

fn box_distance(x: f64, y: f64, half: f64) -> f64 {
    let (qx, qy) = (x.abs() - half, y.abs() - half);
    qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0)
}
