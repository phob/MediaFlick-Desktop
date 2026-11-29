use std::time::{Duration, Instant};

use proptest::prelude::*;
use wayland_protocols::xdg::shell::client::xdg_toplevel::ResizeEdge;

use super::csd::{
    BG_ACTIVE, BG_INACTIVE, BORDER, CLOSE_HOVER, CLOSE_PRESSED, CSD_TITLEBAR_HEIGHT, CaptionButton,
    Rgb, TitlebarAction, TitlebarButtonEvent, TitlebarFrame, TitlebarInput, TitlebarLayout,
    TitlebarVisual, place_title, render_titlebar,
};
use super::csd_text::TitleText;
use super::physical_extent;

const TITLEBAR_H: i32 = 38;
const BORDER_PX: i32 = 6;

fn pixel(frame: &TitlebarFrame, x: usize, y: usize) -> (Rgb, u8) {
    let idx = (y * usize::from(frame.width) + x) * 4;
    let p = &frame.pixels[idx..idx + 4];
    (Rgb(p[2], p[1], p[0]), p[3])
}

fn to_logical(physical: usize, scale_120: u32) -> i32 {
    let scaled = (physical as f64 + 0.5) * 120.0 / f64::from(scale_120);
    scaled.floor() as i32
}

fn changed_pixels(a: &TitlebarFrame, b: &TitlebarFrame) -> Vec<(usize, usize)> {
    assert_eq!((a.width, a.height), (b.width, b.height));
    let w = usize::from(a.width);
    a.pixels
        .as_chunks::<4>()
        .0
        .iter()
        .zip(b.pixels.as_chunks::<4>().0)
        .enumerate()
        .filter(|(_, (pa, pb))| pa != pb)
        .map(|(i, _)| (i % w, i / w))
        .collect()
}

fn visual(title: &str) -> TitlebarVisual<'_> {
    TitlebarVisual {
        title,
        activated: true,
        maximized: false,
        hovered: None,
        pressed: None,
    }
}

fn render(v: &TitlebarVisual<'_>, width: u16, scale: u32) -> TitlebarFrame {
    render_titlebar(v, width, scale, &TitleText::Bitmap)
}

fn button_strategy() -> impl Strategy<Value = CaptionButton> {
    prop_oneof![
        Just(CaptionButton::Minimize),
        Just(CaptionButton::Maximize),
        Just(CaptionButton::Close),
    ]
}

fn title_strategy() -> impl Strategy<Value = String> {
    prop_oneof![
        Just(String::new()),
        "[ -~]{1,24}",
        "[ -~]{60,160}",
        Just("Fröhliche Weihnachten – 映画 🎬 MediaFlick".repeat(4)),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]

    #[test]
    fn caption_buttons_are_ordered_disjoint_and_leave_the_right_resize_border_free(width in 320_u16..3840) {
        let layout = TitlebarLayout::new(width);
        let rects = CaptionButton::ALL.map(|b| layout.button_rect(b));
        for pair in rects.windows(2) {
            prop_assert!(pair[0].x + pair[0].w <= pair[1].x);
        }
        for r in rects {
            prop_assert!(r.w >= 24 && r.y == 0 && r.h == TITLEBAR_H);
        }
        prop_assert!(rects[2].x + rects[2].w <= i32::from(width) - BORDER_PX);
        prop_assert!(rects[0].x >= i32::from(width) / 2);
    }

    #[test]
    fn hover_paint_lands_only_where_the_button_hits(
        width in 320_u16..3840,
        scale in 120_u32..=240,
        button in button_strategy(),
    ) {
        let base = render(&visual("MediaFlick"), width, scale);
        let hovered = render(&TitlebarVisual { hovered: Some(button), ..visual("MediaFlick") }, width, scale);
        let changed = changed_pixels(&base, &hovered);
        prop_assert!(!changed.is_empty(), "hovering {button:?} painted nothing");
        let layout = TitlebarLayout::new(width);
        for &(x, y) in &changed {
            prop_assert_eq!(layout.button_at(to_logical(x, scale), to_logical(y, scale)), Some(button));
        }
        let (min_x, max_x) = changed.iter().fold((usize::MAX, 0), |(lo, hi), &(x, _)| (lo.min(x), hi.max(x)));
        let (min_y, max_y) = changed.iter().fold((usize::MAX, 0), |(lo, hi), &(_, y)| (lo.min(y), hi.max(y)));
        let center = (to_logical((min_x + max_x) / 2, scale), to_logical((min_y + max_y) / 2, scale));
        prop_assert_eq!(layout.button_at(center.0, center.1), Some(button));
        prop_assert_eq!(layout.resize_edge_at(center.0, center.1), ResizeEdge::None);
    }

    #[test]
    fn title_text_stays_left_of_the_caption_buttons(
        width in 320_u16..3840,
        scale in 120_u32..=240,
        title in title_strategy(),
    ) {
        let empty = render(&visual(""), width, scale);
        let titled = render(&visual(&title), width, scale);
        let changed = changed_pixels(&empty, &titled);
        prop_assert_eq!(changed.is_empty(), title.trim().is_empty());
        let layout = TitlebarLayout::new(width);
        let first_button = layout.button_rect(CaptionButton::Minimize).x;
        for &(x, y) in &changed {
            let (lx, ly) = (to_logical(x, scale), to_logical(y, scale));
            prop_assert!(lx < first_button, "title pixel at logical x {lx} reaches the buttons at {first_button}");
            prop_assert_eq!(layout.button_at(lx, ly), None);
            prop_assert!(ly < TITLEBAR_H - 1);
        }
    }

    #[test]
    fn frames_are_opaque_at_physical_resolution_with_focus_colors(
        width in 320_u16..3840,
        scale in 120_u32..=240,
        activated: bool,
        maximized: bool,
        hovered in proptest::option::of(button_strategy()),
        pressed in proptest::option::of(button_strategy()),
        title in title_strategy(),
    ) {
        let v = TitlebarVisual { title: &title, activated, maximized, hovered, pressed };
        let frame = render(&v, width, scale);
        prop_assert_eq!(frame.width, physical_extent(i32::from(width), scale));
        prop_assert_eq!(frame.height, physical_extent(i32::from(CSD_TITLEBAR_HEIGHT), scale));
        prop_assert_eq!(frame.pixels.len(), usize::from(frame.width) * usize::from(frame.height) * 4);
        prop_assert!(frame.pixels.as_chunks::<4>().0.iter().all(|p| p[3] == 255));
        let bg = if activated { BG_ACTIVE } else { BG_INACTIVE };
        prop_assert_eq!(pixel(&frame, 0, 0), (bg, 255));
        prop_assert_eq!(pixel(&frame, 0, usize::from(frame.height) - 1), (BORDER, 255));
        prop_assert_eq!(pixel(&frame, usize::from(frame.width) - 1, usize::from(frame.height) - 1), (BORDER, 255));
    }

    #[test]
    fn maximize_state_changes_only_the_maximize_button(width in 320_u16..3840, scale in 120_u32..=240) {
        let normal = render(&visual("MediaFlick"), width, scale);
        let maxed = render(&TitlebarVisual { maximized: true, ..visual("MediaFlick") }, width, scale);
        let changed = changed_pixels(&normal, &maxed);
        prop_assert!(!changed.is_empty());
        let layout = TitlebarLayout::new(width);
        for (x, y) in changed {
            prop_assert_eq!(layout.button_at(to_logical(x, scale), to_logical(y, scale)), Some(CaptionButton::Maximize));
        }
    }

    #[test]
    fn placed_title_fits_its_box_and_centers_when_it_can(
        total_w in 320_i32..8000,
        box_x in 0_i32..40,
        box_w in 0_i32..6000,
        text_w in 0_i32..9000,
    ) {
        let (x, w) = place_title(total_w, box_x, box_w, text_w);
        prop_assert!(w <= text_w && w <= box_w.max(0));
        prop_assert!(x >= box_x && x + w <= box_x + box_w.max(0));
        let centered = (total_w - text_w) / 2;
        if centered >= box_x && centered + text_w <= box_x + box_w {
            prop_assert_eq!((x, w), (centered, text_w));
        }
    }

    #[test]
    fn caption_action_fires_only_on_release_inside_the_pressed_button(
        width in 320_u16..3840,
        press_x in 0_i32..3840,
        release_x in 0_i32..3840,
        press_y in 6_i32..37,
        release_y in 0_i32..60,
    ) {
        let layout = TitlebarLayout::new(width);
        let mut input = TitlebarInput::default();
        let now = Instant::now();
        let pressed_on = layout.button_at(press_x, press_y);
        let down = input.button(layout, press(press_x, press_y, 1, now));
        prop_assert_ne!(down.action, Some(TitlebarAction::Close));
        let up = input.button(layout, release(release_x, release_y, now));
        let expected = match pressed_on {
            Some(b) if layout.button_at(release_x, release_y) == Some(b) => Some(action_for(b)),
            _ => None,
        };
        prop_assert_eq!(up.action, expected);
        prop_assert_eq!(input.pressed, None);
    }
}

fn action_for(button: CaptionButton) -> TitlebarAction {
    match button {
        CaptionButton::Minimize => TitlebarAction::Minimize,
        CaptionButton::Maximize => TitlebarAction::ToggleMaximize,
        CaptionButton::Close => TitlebarAction::Close,
    }
}

fn press(x: i32, y: i32, serial: u32, now: Instant) -> TitlebarButtonEvent {
    TitlebarButtonEvent {
        x,
        y,
        button: 0x110,
        pressed: true,
        serial,
        now,
        resizable: true,
    }
}

fn release(x: i32, y: i32, now: Instant) -> TitlebarButtonEvent {
    TitlebarButtonEvent {
        pressed: false,
        serial: 0,
        ..press(x, y, 0, now)
    }
}

fn center(layout: TitlebarLayout, button: CaptionButton) -> (i32, i32) {
    let r = layout.button_rect(button);
    (r.x + r.w / 2, r.y + r.h / 2)
}

#[test]
fn caption_buttons_act_on_release_not_on_press() {
    let layout = TitlebarLayout::new(1280);
    let now = Instant::now();
    for (button, action) in [
        (CaptionButton::Minimize, TitlebarAction::Minimize),
        (CaptionButton::Maximize, TitlebarAction::ToggleMaximize),
        (CaptionButton::Close, TitlebarAction::Close),
    ] {
        let mut input = TitlebarInput::default();
        let (x, y) = center(layout, button);
        let down = input.button(layout, press(x, y, 7, now));
        assert!(down.redraw && down.action.is_none(), "{button:?} press");
        assert_eq!(input.pressed, Some(button));
        let up = input.button(layout, release(x, y, now));
        assert_eq!(up.action, Some(action));
        assert!(up.redraw);
    }
}

#[test]
fn dragging_off_a_pressed_button_cancels_it() {
    let layout = TitlebarLayout::new(1280);
    let now = Instant::now();
    let mut input = TitlebarInput::default();
    let (cx, cy) = center(layout, CaptionButton::Close);
    let (mx, my) = center(layout, CaptionButton::Minimize);
    input.button(layout, press(cx, cy, 3, now));
    assert_eq!(input.motion(layout, mx, my, true).action, None);
    let up = input.button(layout, release(mx, my, now));
    assert_eq!(up.action, None);
    assert!(up.redraw);
    assert_eq!(input.pressed, None);
}

#[test]
fn double_click_on_empty_titlebar_toggles_maximize_within_400ms_and_4px() {
    let layout = TitlebarLayout::new(1280);
    let t0 = Instant::now();
    let cases = [
        (
            Duration::from_millis(200),
            3,
            Some(TitlebarAction::ToggleMaximize),
        ),
        (
            Duration::from_millis(399),
            0,
            Some(TitlebarAction::ToggleMaximize),
        ),
        (Duration::from_millis(450), 0, None),
        (Duration::from_millis(100), 9, None),
    ];
    for (gap, dx, expected) in cases {
        let mut input = TitlebarInput::default();
        assert_eq!(input.button(layout, press(300, 20, 1, t0)).action, None);
        input.button(layout, release(300, 20, t0));
        let second = input.button(layout, press(300 + dx, 20, 2, t0 + gap));
        assert_eq!(second.action, expected, "gap {gap:?} dx {dx}");
    }
    let mut input = TitlebarInput::default();
    for i in 0..2 {
        input.button(layout, press(300, 20, i, t0));
        input.button(layout, release(300, 20, t0));
    }
    let third = input.button(layout, press(300, 20, 9, t0 + Duration::from_millis(50)));
    assert_eq!(third.action, None, "a third click starts a new sequence");
}

#[test]
fn drag_starts_a_move_once_after_four_pixels_with_the_press_serial() {
    let layout = TitlebarLayout::new(1280);
    let now = Instant::now();
    let mut input = TitlebarInput::default();
    input.button(layout, press(400, 20, 42, now));
    assert_eq!(input.motion(layout, 402, 21, true).action, None);
    assert_eq!(
        input.motion(layout, 404, 20, true).action,
        Some(TitlebarAction::Move { serial: 42 })
    );
    assert_eq!(input.motion(layout, 420, 20, true).action, None);
    let mut idle = TitlebarInput::default();
    assert_eq!(idle.motion(layout, 500, 20, true).action, None);
}

#[test]
fn right_click_opens_the_window_menu_at_the_pointer() {
    let layout = TitlebarLayout::new(1280);
    let mut input = TitlebarInput::default();
    let event = TitlebarButtonEvent {
        button: 0x111,
        ..press(500, 19, 11, Instant::now())
    };
    assert_eq!(
        input.button(layout, event).action,
        Some(TitlebarAction::WindowMenu {
            serial: 11,
            x: 500,
            y: 19
        })
    );
}

#[test]
fn borders_resize_only_when_resizable() {
    let layout = TitlebarLayout::new(1280);
    let now = Instant::now();
    let cases = [
        ((640, 2), ResizeEdge::Top),
        ((2, 2), ResizeEdge::TopLeft),
        ((1278, 3), ResizeEdge::TopRight),
        ((1, 20), ResizeEdge::Left),
        ((1279, 20), ResizeEdge::Right),
    ];
    for ((x, y), edge) in cases {
        let mut input = TitlebarInput::default();
        assert_eq!(
            input.button(layout, press(x, y, 5, now)).action,
            Some(TitlebarAction::Resize { serial: 5, edge }),
            "at ({x}, {y})"
        );
        let mut maximized = TitlebarInput::default();
        let fixed = TitlebarButtonEvent {
            resizable: false,
            ..press(x, y, 5, now)
        };
        assert!(
            !matches!(
                maximized.button(layout, fixed).action,
                Some(TitlebarAction::Resize { .. })
            ),
            "maximized at ({x}, {y})"
        );
    }
    assert_eq!(layout.resize_edge_at(640, 20), ResizeEdge::None);
}

#[test]
fn hover_tracks_buttons_and_leave_clears_state() {
    let layout = TitlebarLayout::new(1280);
    let mut input = TitlebarInput::default();
    let (mx, my) = center(layout, CaptionButton::Minimize);
    assert!(input.motion(layout, mx, my, true).redraw);
    assert_eq!(input.hovered, Some(CaptionButton::Minimize));
    assert!(!input.motion(layout, mx + 1, my, true).redraw);
    assert!(input.motion(layout, 300, 20, true).redraw);
    assert_eq!(input.hovered, None);
    input.motion(layout, mx, my, true);
    input.button(layout, press(mx, my, 1, Instant::now()));
    assert!(input.leave());
    assert_eq!((input.hovered, input.pressed), (None, None));
    assert!(!input.leave());
}

#[test]
fn close_hover_and_press_use_the_warm_red_fills() {
    for (v, color) in [
        (
            TitlebarVisual {
                hovered: Some(CaptionButton::Close),
                ..visual("x")
            },
            CLOSE_HOVER,
        ),
        (
            TitlebarVisual {
                hovered: Some(CaptionButton::Close),
                pressed: Some(CaptionButton::Close),
                ..visual("x")
            },
            CLOSE_PRESSED,
        ),
    ] {
        let frame = render(&v, 1280, 120);
        let layout = TitlebarLayout::new(1280);
        let r = layout.button_rect(CaptionButton::Close);
        let (cx, cy) = (r.x + r.w / 2 - 8, r.y + r.h / 2);
        let px = pixel(
            &frame,
            usize::try_from(cx).unwrap(),
            usize::try_from(cy).unwrap(),
        );
        assert_eq!(px, (color, 255));
    }
}

#[test]
fn system_pango_title_is_ellipsized_inside_the_title_box() {
    let text = TitleText::load();
    if text.backend() != "pango-cairo" {
        eprintln!("Pango/Cairo not installed; the bitmap properties above cover this host");
        return;
    }
    let long = "MediaFlick – Fröhliche Weihnachten 映画 ".repeat(8);
    for (width, scale) in [(320_u16, 120_u32), (1280, 150), (1920, 240)] {
        let empty = render_titlebar(&visual(""), width, scale, &text);
        let titled = render_titlebar(&visual(&long), width, scale, &text);
        let changed = changed_pixels(&empty, &titled);
        assert!(!changed.is_empty(), "Pango drew nothing at {width}@{scale}");
        let first_button = TitlebarLayout::new(width)
            .button_rect(CaptionButton::Minimize)
            .x;
        for (x, y) in changed {
            assert!(to_logical(x, scale) < first_button && to_logical(y, scale) < TITLEBAR_H - 1);
        }
    }
}

#[test]
fn title_text_dropped_on_exiting_threads_keeps_the_process_alive() {
    for round in 0..2 {
        let drawn = std::thread::spawn(|| {
            let text = TitleText::load();
            let frame = render_titlebar(&visual("MediaFlick"), 1280, 120, &text);
            frame.pixels.len()
        })
        .join()
        .unwrap();
        assert_eq!(drawn, 1280 * 38 * 4, "round {round}");
    }
}

#[test]
#[ignore = "writes titlebar frames for inspection into MEDIAFLICK_CSD_EVIDENCE_DIR"]
fn write_titlebar_evidence_frames() {
    use std::io::Write as _;
    let dir = std::path::PathBuf::from(std::env::var_os("MEDIAFLICK_CSD_EVIDENCE_DIR").unwrap());
    let system = TitleText::load();
    let long = "Breaking Bad – S05E14 – Ozymandias – a deliberately long window title".repeat(3);
    let base = visual("MediaFlick");
    let hover = |button| TitlebarVisual {
        hovered: Some(button),
        ..base
    };
    let inactive = TitlebarVisual {
        activated: false,
        ..base
    };
    let pressed = TitlebarVisual {
        pressed: Some(CaptionButton::Close),
        ..hover(CaptionButton::Close)
    };
    let maximized = TitlebarVisual {
        maximized: true,
        ..base
    };
    let bitmap = TitleText::Bitmap;
    let cases = [
        ("active", base, 1280, 120, &system),
        ("inactive", inactive, 1280, 120, &system),
        (
            "hover-minimize",
            hover(CaptionButton::Minimize),
            1280,
            120,
            &system,
        ),
        (
            "hover-maximize",
            hover(CaptionButton::Maximize),
            1280,
            120,
            &system,
        ),
        (
            "hover-close",
            hover(CaptionButton::Close),
            1280,
            120,
            &system,
        ),
        ("pressed-close", pressed, 1280, 120, &system),
        ("maximized-restore-icon", maximized, 1280, 120, &system),
        ("long-title-ellipsized", visual(&long), 1280, 120, &system),
        ("narrow-320", visual(&long), 320, 120, &system),
        ("scale-125", base, 1280, 150, &system),
        ("scale-150", base, 1280, 180, &system),
        ("scale-200", hover(CaptionButton::Close), 1280, 240, &system),
        (
            "bitmap-fallback",
            visual("MediaFlick – bitmap fallback"),
            1280,
            120,
            &bitmap,
        ),
        ("bitmap-fallback-200", base, 1280, 240, &bitmap),
    ];
    let mut manifest = std::fs::File::create(dir.join("frames.tsv")).unwrap();
    for (name, v, width, scale, text) in cases {
        let frame = render_titlebar(&v, width, scale, text);
        std::fs::File::create(dir.join(format!("{name}.bgra")))
            .unwrap()
            .write_all(&frame.pixels)
            .unwrap();
        writeln!(
            manifest,
            "{name}\t{}\t{}\t{width}\t{scale}\t{}",
            frame.width,
            frame.height,
            text.backend()
        )
        .unwrap();
    }
}
