use std::ffi::{CString, c_char, c_int, c_void};
use std::sync::OnceLock;

use libloading::os::unix::{Library, RTLD_LAZY, RTLD_LOCAL};

use super::csd::{Canvas, Rgb, place_title};

const RTLD_NODELETE: c_int = 0x1000;
const PANGO_SCALE: f64 = 1024.0;
const PANGO_ELLIPSIZE_END: c_int = 3;
const CAIRO_FORMAT_ARGB32: c_int = 0;
const ELLIPSIS: [u8; 5] = [0x40, 0x00, 0x40, 0x00, 0x40];
const FALLBACK_GLYPH: usize = '?' as usize - 0x20;

#[rustfmt::skip]
const FONT_5X7: [[u8; 5]; 95] = [
    [0x00, 0x00, 0x00, 0x00, 0x00], [0x00, 0x00, 0x5f, 0x00, 0x00], [0x00, 0x07, 0x00, 0x07, 0x00], [0x14, 0x7f, 0x14, 0x7f, 0x14],
    [0x24, 0x2a, 0x7f, 0x2a, 0x12], [0x23, 0x13, 0x08, 0x64, 0x62], [0x36, 0x49, 0x55, 0x22, 0x50], [0x00, 0x05, 0x03, 0x00, 0x00],
    [0x00, 0x1c, 0x22, 0x41, 0x00], [0x00, 0x41, 0x22, 0x1c, 0x00], [0x08, 0x2a, 0x1c, 0x2a, 0x08], [0x08, 0x08, 0x3e, 0x08, 0x08],
    [0x00, 0x50, 0x30, 0x00, 0x00], [0x08, 0x08, 0x08, 0x08, 0x08], [0x00, 0x60, 0x60, 0x00, 0x00], [0x20, 0x10, 0x08, 0x04, 0x02],
    [0x3e, 0x51, 0x49, 0x45, 0x3e], [0x00, 0x42, 0x7f, 0x40, 0x00], [0x42, 0x61, 0x51, 0x49, 0x46], [0x21, 0x41, 0x45, 0x4b, 0x31],
    [0x18, 0x14, 0x12, 0x7f, 0x10], [0x27, 0x45, 0x45, 0x45, 0x39], [0x3c, 0x4a, 0x49, 0x49, 0x30], [0x01, 0x71, 0x09, 0x05, 0x03],
    [0x36, 0x49, 0x49, 0x49, 0x36], [0x06, 0x49, 0x49, 0x29, 0x1e], [0x00, 0x36, 0x36, 0x00, 0x00], [0x00, 0x56, 0x36, 0x00, 0x00],
    [0x08, 0x14, 0x22, 0x41, 0x00], [0x14, 0x14, 0x14, 0x14, 0x14], [0x00, 0x41, 0x22, 0x14, 0x08], [0x02, 0x01, 0x51, 0x09, 0x06],
    [0x32, 0x49, 0x79, 0x41, 0x3e], [0x7e, 0x11, 0x11, 0x11, 0x7e], [0x7f, 0x49, 0x49, 0x49, 0x36], [0x3e, 0x41, 0x41, 0x41, 0x22],
    [0x7f, 0x41, 0x41, 0x22, 0x1c], [0x7f, 0x49, 0x49, 0x49, 0x41], [0x7f, 0x09, 0x09, 0x09, 0x01], [0x3e, 0x41, 0x49, 0x49, 0x7a],
    [0x7f, 0x08, 0x08, 0x08, 0x7f], [0x00, 0x41, 0x7f, 0x41, 0x00], [0x20, 0x40, 0x41, 0x3f, 0x01], [0x7f, 0x08, 0x14, 0x22, 0x41],
    [0x7f, 0x40, 0x40, 0x40, 0x40], [0x7f, 0x02, 0x0c, 0x02, 0x7f], [0x7f, 0x04, 0x08, 0x10, 0x7f], [0x3e, 0x41, 0x41, 0x41, 0x3e],
    [0x7f, 0x09, 0x09, 0x09, 0x06], [0x3e, 0x41, 0x51, 0x21, 0x5e], [0x7f, 0x09, 0x19, 0x29, 0x46], [0x46, 0x49, 0x49, 0x49, 0x31],
    [0x01, 0x01, 0x7f, 0x01, 0x01], [0x3f, 0x40, 0x40, 0x40, 0x3f], [0x1f, 0x20, 0x40, 0x20, 0x1f], [0x3f, 0x40, 0x38, 0x40, 0x3f],
    [0x63, 0x14, 0x08, 0x14, 0x63], [0x07, 0x08, 0x70, 0x08, 0x07], [0x61, 0x51, 0x49, 0x45, 0x43], [0x00, 0x7f, 0x41, 0x41, 0x00],
    [0x02, 0x04, 0x08, 0x10, 0x20], [0x00, 0x41, 0x41, 0x7f, 0x00], [0x04, 0x02, 0x01, 0x02, 0x04], [0x40, 0x40, 0x40, 0x40, 0x40],
    [0x00, 0x01, 0x02, 0x04, 0x00], [0x20, 0x54, 0x54, 0x54, 0x78], [0x7f, 0x48, 0x44, 0x44, 0x38], [0x38, 0x44, 0x44, 0x44, 0x20],
    [0x38, 0x44, 0x44, 0x48, 0x7f], [0x38, 0x54, 0x54, 0x54, 0x18], [0x08, 0x7e, 0x09, 0x01, 0x02], [0x0c, 0x52, 0x52, 0x52, 0x3e],
    [0x7f, 0x08, 0x04, 0x04, 0x78], [0x00, 0x44, 0x7d, 0x40, 0x00], [0x20, 0x40, 0x44, 0x3d, 0x00], [0x7f, 0x10, 0x28, 0x44, 0x00],
    [0x00, 0x41, 0x7f, 0x40, 0x00], [0x7c, 0x04, 0x18, 0x04, 0x78], [0x7c, 0x08, 0x04, 0x04, 0x78], [0x38, 0x44, 0x44, 0x44, 0x38],
    [0x7c, 0x14, 0x14, 0x14, 0x08], [0x08, 0x14, 0x14, 0x18, 0x7c], [0x7c, 0x08, 0x04, 0x04, 0x08], [0x48, 0x54, 0x54, 0x54, 0x20],
    [0x04, 0x3f, 0x44, 0x40, 0x20], [0x3c, 0x40, 0x40, 0x20, 0x7c], [0x1c, 0x20, 0x40, 0x20, 0x1c], [0x3c, 0x40, 0x30, 0x40, 0x3c],
    [0x44, 0x28, 0x10, 0x28, 0x44], [0x0c, 0x50, 0x50, 0x50, 0x3c], [0x44, 0x64, 0x54, 0x4c, 0x44], [0x00, 0x08, 0x36, 0x41, 0x00],
    [0x00, 0x00, 0x7f, 0x00, 0x00], [0x00, 0x41, 0x36, 0x08, 0x00], [0x08, 0x04, 0x08, 0x10, 0x08],
];

#[derive(Clone, Copy, Debug)]
pub(super) struct TextArea {
    pub total_w: i32,
    pub box_x: i32,
    pub box_w: i32,
    pub height: i32,
    pub font_px: f64,
}

pub(super) enum TitleText {
    Pango(&'static PangoCairo),
    Bitmap,
}

impl TitleText {
    pub fn load() -> Self {
        static PANGO_CAIRO: OnceLock<Result<PangoCairo, String>> = OnceLock::new();
        match PANGO_CAIRO.get_or_init(PangoCairo::load) {
            Ok(api) => Self::Pango(api),
            Err(error) => {
                tracing::info!(
                    target: "wayland.host",
                    error = %error,
                    "Pango/Cairo unavailable; drawing the titlebar text with the built-in bitmap font"
                );
                Self::Bitmap
            }
        }
    }

    pub const fn backend(&self) -> &'static str {
        match self {
            Self::Pango(_) => "pango-cairo",
            Self::Bitmap => "bitmap",
        }
    }

    pub fn draw(&self, canvas: &mut Canvas, text: &str, area: TextArea, color: Rgb) {
        if text.trim().is_empty() || area.box_w <= 0 || area.height <= 0 {
            return;
        }
        match self {
            Self::Pango(api) => api.draw(canvas, text, area, color),
            Self::Bitmap => draw_bitmap(canvas, text, area, color),
        }
    }
}

fn glyph(c: char) -> [u8; 5] {
    match c {
        '\u{2026}' => ELLIPSIS,
        ' '..='~' => FONT_5X7[c as usize - 0x20],
        _ => FONT_5X7[FALLBACK_GLYPH],
    }
}

fn fit_chars(text: &str, max_w: i32, advance: i32, cell: i32) -> Vec<char> {
    let chars: Vec<char> = text.chars().collect();
    let width = |n: usize| i32::try_from(n).unwrap_or(i32::MAX).saturating_mul(advance) - cell;
    if width(chars.len()) <= max_w {
        return chars;
    }
    let mut kept = chars.len();
    while kept > 0 && width(kept + 1) > max_w {
        kept -= 1;
    }
    let mut fitted: Vec<char> = chars.into_iter().take(kept).collect();
    fitted.push('\u{2026}');
    fitted
}

fn draw_bitmap(canvas: &mut Canvas, text: &str, area: TextArea, color: Rgb) {
    let cell = ((area.font_px / 9.0).round() as i32).max(1);
    let advance = 6 * cell;
    let natural = i32::try_from(text.chars().count())
        .unwrap_or(i32::MAX)
        .saturating_mul(advance)
        - cell;
    let (x, max_w) = place_title(area.total_w, area.box_x, area.box_w, natural);
    let fitted = fit_chars(text, max_w, advance, cell);
    let top = (area.height - 7 * cell) / 2;
    let clip_right = area.box_x + area.box_w;
    for (index, c) in fitted.into_iter().enumerate() {
        let gx = x + i32::try_from(index)
            .unwrap_or(i32::MAX)
            .saturating_mul(advance);
        for (col, bits) in (0_i32..).zip(glyph(c)) {
            for row in (0..7).filter(|row| bits >> row & 1 == 1) {
                fill_cell(
                    canvas,
                    gx + col * cell,
                    top + row * cell,
                    cell,
                    (clip_right, area.height),
                    color,
                );
            }
        }
    }
}

fn fill_cell(canvas: &mut Canvas, x: i32, y: i32, cell: i32, clip: (i32, i32), color: Rgb) {
    for py in y.max(0)..(y + cell).min(clip.1) {
        for px in x.max(0)..(x + cell).min(clip.0) {
            if let (Ok(px), Ok(py)) = (usize::try_from(px), usize::try_from(py)) {
                canvas.blend(px, py, color, 1.0);
            }
        }
    }
}

type Ptr = *mut c_void;

pub(super) struct PangoCairo {
    image_surface_create_for_data: unsafe extern "C" fn(*mut u8, c_int, c_int, c_int, c_int) -> Ptr,
    surface_flush: unsafe extern "C" fn(Ptr),
    surface_destroy: unsafe extern "C" fn(Ptr),
    create: unsafe extern "C" fn(Ptr) -> Ptr,
    destroy: unsafe extern "C" fn(Ptr),
    set_source_rgb: unsafe extern "C" fn(Ptr, f64, f64, f64),
    rectangle: unsafe extern "C" fn(Ptr, f64, f64, f64, f64),
    clip: unsafe extern "C" fn(Ptr),
    move_to: unsafe extern "C" fn(Ptr, f64, f64),
    create_layout: unsafe extern "C" fn(Ptr) -> Ptr,
    show_layout: unsafe extern "C" fn(Ptr, Ptr),
    font_from_string: unsafe extern "C" fn(*const c_char) -> Ptr,
    font_set_absolute_size: unsafe extern "C" fn(Ptr, f64),
    font_free: unsafe extern "C" fn(Ptr),
    layout_set_font: unsafe extern "C" fn(Ptr, Ptr),
    layout_set_text: unsafe extern "C" fn(Ptr, *const c_char, c_int),
    layout_set_single_paragraph: unsafe extern "C" fn(Ptr, c_int),
    layout_set_width: unsafe extern "C" fn(Ptr, c_int),
    layout_set_ellipsize: unsafe extern "C" fn(Ptr, c_int),
    layout_pixel_size: unsafe extern "C" fn(Ptr, *mut c_int, *mut c_int),
    object_unref: unsafe extern "C" fn(Ptr),
    _libraries: [Library; 4],
}

fn open(name: &str) -> Result<Library, String> {
    // SAFETY: These are the system Cairo, GObject, Pango and PangoCairo libraries, whose initializers have no preconditions; RTLD_NODELETE keeps them mapped after any handle drops, because GLib and Pango run thread-exit cleanup inside them.
    unsafe { Library::open(Some(name), RTLD_LAZY | RTLD_LOCAL | RTLD_NODELETE) }
        .map_err(|error| format!("{name}: {error}"))
}

fn symbol<T: Copy>(library: &Library, name: &str) -> Result<T, String> {
    // SAFETY: Each caller names a C function whose documented prototype matches `T`, and the library outlives the copied pointer.
    unsafe { library.get::<T>(name.as_bytes()) }
        .map(|found| *found)
        .map_err(|error| format!("{name}: {error}"))
}

impl PangoCairo {
    fn load() -> Result<Self, String> {
        let cairo = open("libcairo.so.2")?;
        let gobject = open("libgobject-2.0.so.0")?;
        let pango = open("libpango-1.0.so.0")?;
        let pangocairo = open("libpangocairo-1.0.so.0")?;
        Ok(Self {
            image_surface_create_for_data: symbol(&cairo, "cairo_image_surface_create_for_data")?,
            surface_flush: symbol(&cairo, "cairo_surface_flush")?,
            surface_destroy: symbol(&cairo, "cairo_surface_destroy")?,
            create: symbol(&cairo, "cairo_create")?,
            destroy: symbol(&cairo, "cairo_destroy")?,
            set_source_rgb: symbol(&cairo, "cairo_set_source_rgb")?,
            rectangle: symbol(&cairo, "cairo_rectangle")?,
            clip: symbol(&cairo, "cairo_clip")?,
            move_to: symbol(&cairo, "cairo_move_to")?,
            create_layout: symbol(&pangocairo, "pango_cairo_create_layout")?,
            show_layout: symbol(&pangocairo, "pango_cairo_show_layout")?,
            font_from_string: symbol(&pango, "pango_font_description_from_string")?,
            font_set_absolute_size: symbol(&pango, "pango_font_description_set_absolute_size")?,
            font_free: symbol(&pango, "pango_font_description_free")?,
            layout_set_font: symbol(&pango, "pango_layout_set_font_description")?,
            layout_set_text: symbol(&pango, "pango_layout_set_text")?,
            layout_set_single_paragraph: symbol(&pango, "pango_layout_set_single_paragraph_mode")?,
            layout_set_width: symbol(&pango, "pango_layout_set_width")?,
            layout_set_ellipsize: symbol(&pango, "pango_layout_set_ellipsize")?,
            layout_pixel_size: symbol(&pango, "pango_layout_get_pixel_size")?,
            object_unref: symbol(&gobject, "g_object_unref")?,
            _libraries: [cairo, gobject, pango, pangocairo],
        })
    }

    fn draw(&self, canvas: &mut Canvas, text: &str, area: TextArea, color: Rgb) {
        let (Ok(text), Ok(family)) = (
            CString::new(text.replace('\0', "")),
            CString::new("Sans Bold"),
        ) else {
            return;
        };
        let (Ok(width), Ok(height)) = (
            c_int::try_from(canvas.width),
            c_int::try_from(canvas.height),
        ) else {
            return;
        };
        let stride = width.saturating_mul(4);
        // SAFETY: `canvas.pixels` holds `height * stride` bytes of ARGB32 and outlives the Cairo surface, which is destroyed before this block ends; every Pango and Cairo object created here is released here.
        unsafe {
            let surface = (self.image_surface_create_for_data)(
                canvas.pixels.as_mut_ptr(),
                CAIRO_FORMAT_ARGB32,
                width,
                height,
                stride,
            );
            let cr = (self.create)(surface);
            (self.rectangle)(
                cr,
                f64::from(area.box_x),
                0.0,
                f64::from(area.box_w),
                f64::from(area.height),
            );
            (self.clip)(cr);
            (self.set_source_rgb)(
                cr,
                f64::from(color.0) / 255.0,
                f64::from(color.1) / 255.0,
                f64::from(color.2) / 255.0,
            );
            let layout = (self.create_layout)(cr);
            let font = (self.font_from_string)(family.as_ptr());
            (self.font_set_absolute_size)(font, area.font_px * PANGO_SCALE);
            (self.layout_set_font)(layout, font);
            (self.font_free)(font);
            (self.layout_set_single_paragraph)(layout, 1);
            (self.layout_set_text)(layout, text.as_ptr(), -1);
            let (mut text_w, mut text_h) = (0, 0);
            (self.layout_pixel_size)(layout, &raw mut text_w, &raw mut text_h);
            let (x, max_w) = place_title(area.total_w, area.box_x, area.box_w, text_w);
            if max_w < text_w {
                (self.layout_set_width)(layout, max_w.saturating_mul(1024));
                (self.layout_set_ellipsize)(layout, PANGO_ELLIPSIZE_END);
                (self.layout_pixel_size)(layout, &raw mut text_w, &raw mut text_h);
            }
            (self.move_to)(cr, f64::from(x), f64::from((area.height - text_h) / 2));
            (self.show_layout)(cr, layout);
            (self.object_unref)(layout);
            (self.destroy)(cr);
            (self.surface_flush)(surface);
            (self.surface_destroy)(surface);
        }
    }
}
