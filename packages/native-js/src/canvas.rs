//! Native backing surfaces for the optional packaged HTML host.
//! All raster storage belongs to JS objects and is freed when their closures drop.
use crate::bridge_profile::Canvas as Func;
use rquickjs::{Ctx, Exception, Object, TypedArray};
use serde_json::Value;
use std::{
    cell::{OnceCell, RefCell},
    rc::{Rc, Weak},
};
use tiny_skia::*;
use ttf_parser::{Face, OutlineBuilder};

#[derive(Default)]
struct FontStore {
    bundled: Vec<Vec<u8>>,
    fallback: Option<Vec<u8>>,
    arial: [OnceCell<Option<Vec<u8>>>; 2],
}
type Fonts = Rc<RefCell<FontStore>>;

impl FontStore {
    // System glyphs are opt-in via panelFont(). Never interpret a CSS
    // family as a path. Legacy panel packets keep the same fallback.
    fn latin(&self, t: &Value) -> Option<Face<'_>> {
        if !cfg!(target_os = "macos")
            || self.fallback.is_none()
            || !matches!(t[7].as_str(), Some("arial" | "sans-serif"))
        {
            return None;
        }
        let bold = number(&t[8]) > 500.;
        let bytes = self.arial[usize::from(bold)].get_or_init(|| {
            let path = if bold {
                "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
            } else {
                "/System/Library/Fonts/Supplemental/Arial.ttf"
            };
            std::fs::read(path).ok()
        });
        Face::parse(bytes.as_ref()?, 0).ok()
    }
}

fn number(v: &Value) -> f32 {
    v.as_f64().unwrap_or(0.) as f32
}
fn transform(v: &Value) -> Transform {
    Transform::from_row(
        number(&v[0]),
        number(&v[1]),
        number(&v[2]),
        number(&v[3]),
        number(&v[4]),
        number(&v[5]),
    )
}

fn path(data: &str) -> Option<Path> {
    use svgtypes::SimplePathSegment::*;
    let mut p = PathBuilder::new();
    for cmd in svgtypes::SimplifyingPathParser::from(data) {
        match cmd.ok()? {
            MoveTo { x, y } => p.move_to(x as f32, y as f32),
            LineTo { x, y } => p.line_to(x as f32, y as f32),
            CurveTo {
                x1,
                y1,
                x2,
                y2,
                x,
                y,
            } => p.cubic_to(
                x1 as f32, y1 as f32, x2 as f32, y2 as f32, x as f32, y as f32,
            ),
            Quadratic { x1, y1, x, y } => p.quad_to(x1 as f32, y1 as f32, x as f32, y as f32),
            ClosePath => p.close(),
        }
    }
    p.finish()
}

fn color(s: &str, alpha: f32) -> Color {
    if let Some(rgb) = s
        .strip_prefix("rgb")
        .and_then(|s| s.trim_start_matches('a').strip_prefix('('))
        .and_then(|s| s.strip_suffix(')'))
    {
        let mut channels = rgb
            .split(',')
            .map(|s| s.trim().parse::<f32>().unwrap_or(0.));
        let mut next = || channels.next().unwrap_or(0.).round() as u8;
        return Color::from_rgba8(
            next(),
            next(),
            next(),
            (255. * alpha * channels.next().unwrap_or(1.)).round() as u8,
        );
    }
    s.parse::<svgtypes::Color>()
        .map(|c| {
            Color::from_rgba8(
                c.red,
                c.green,
                c.blue,
                (c.alpha as f32 * alpha).round() as u8,
            )
        })
        .unwrap_or(Color::BLACK)
}

fn brush(style: &Value, alpha: f32) -> Shader<'static> {
    let Some(stops) = style["stops"].as_array() else {
        return Shader::SolidColor(color(style.as_str().unwrap_or(""), alpha));
    };
    let mut stops: Vec<_> = stops
        .iter()
        .map(|v| (number(&v[0]), color(v[1].as_str().unwrap_or(""), alpha)))
        .collect();
    stops.sort_by(|a, b| a.0.total_cmp(&b.0));
    if stops.len() < 2 {
        return Shader::SolidColor(stops.first().map(|c| c.1).unwrap_or(Color::TRANSPARENT));
    }
    let stops = stops
        .into_iter()
        .map(|(x, c)| GradientStop::new(x, c))
        .collect();
    let p = &style["points"];
    let a = Point::from_xy(number(&p[0]), number(&p[1]));
    if p[5].is_number() {
        RadialGradient::new(
            a,
            Point::from_xy(number(&p[3]), number(&p[4])),
            number(&p[5]),
            stops,
            SpreadMode::Pad,
            Transform::identity(),
        )
    } else {
        LinearGradient::new(
            a,
            Point::from_xy(number(&p[2]), number(&p[3])),
            stops,
            SpreadMode::Pad,
            Transform::identity(),
        )
    }
    .unwrap_or(Shader::SolidColor(Color::TRANSPARENT))
}

struct Glyph<'a> {
    out: &'a mut PathBuilder,
    scale: f32,
    x: f32,
}
impl OutlineBuilder for Glyph<'_> {
    fn move_to(&mut self, x: f32, y: f32) {
        self.out.move_to(self.x + x * self.scale, -y * self.scale)
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.out.line_to(self.x + x * self.scale, -y * self.scale)
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.out.quad_to(
            self.x + x1 * self.scale,
            -y1 * self.scale,
            self.x + x * self.scale,
            -y * self.scale,
        )
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.out.cubic_to(
            self.x + x1 * self.scale,
            -y1 * self.scale,
            self.x + x2 * self.scale,
            -y2 * self.scale,
            self.x + x * self.scale,
            -y * self.scale,
        )
    }
    fn close(&mut self) {
        self.out.close()
    }
}
fn text(fonts: &Fonts, t: &Value) -> (f32, Option<Path>) {
    let bytes = fonts.borrow();
    let faces: Vec<_> = bytes
        .bundled
        .iter()
        .filter_map(|b| Face::parse(b, 0).ok())
        .collect();
    let fallback = bytes
        .fallback
        .as_deref()
        .and_then(|b| Face::parse(b, 0).ok());
    let latin = bytes.latin(t);
    let kerning = latin.as_ref().and_then(|face| {
        face.tables()
            .kern?
            .subtables
            .into_iter()
            .find(|table| table.horizontal && !table.variable && !table.has_cross_stream)
    });
    let size = number(&t[3]);
    let mut p = PathBuilder::new();
    let mut width = 0.;
    let mut previous = None;
    for ch in t[0].as_str().unwrap_or("").chars() {
        // Keep the registered fonts first and the existing CJK face for
        // non-Latin characters. Never kern across a font boundary.
        let local = latin
            .as_ref()
            .filter(|_| matches!(ch as u32, 0..=0x24f | 0x1e00..=0x1eff | 0x2000..=0x206f));
        let glyph = faces
            .iter()
            .chain(local)
            .chain(fallback.as_ref())
            .find_map(|f| f.glyph_index(ch).map(|i| (f, i)));
        if let Some((face, id)) = glyph {
            let scale = size / f32::from(face.units_per_em());
            let left = previous.take();
            if local.is_some_and(|f| std::ptr::eq(f, face)) {
                if let (Some(left), Some(table)) = (left, &kerning) {
                    width += f32::from(table.glyphs_kerning(left, id).unwrap_or(0)) * scale;
                }
                previous = Some(id);
            }
            face.outline_glyph(
                id,
                &mut Glyph {
                    out: &mut p,
                    scale,
                    x: width,
                },
            );
            width += face.glyph_hor_advance(id).unwrap_or(0) as f32 * scale;
        } else {
            previous = None;
            width += if ch.is_ascii() { 0.55 * size } else { size };
        }
    }
    let w = t[6].as_f64().map_or(width, |n| width.min(n as f32));
    let x = number(&t[1])
        - match t[4].as_str() {
            Some("center") => w / 2.,
            Some("right" | "end") => w,
            _ => 0.,
        };
    let y = number(&t[2])
        + size
            * match t[5].as_str() {
                Some("middle") => 0.35,
                Some("top" | "hanging") => 0.85,
                Some("bottom") => -0.15,
                _ => 0.,
            };
    (
        width,
        p.finish()
            .and_then(|p| p.transform(Transform::from_row(w / width.max(0.001), 0., 0., 1., x, y))),
    )
}

type Rasters = Rc<RefCell<Vec<Weak<RefCell<Surface>>>>>;
struct Surface {
    pixels: Pixmap,
    clips: Vec<Mask>,
    fonts: Fonts,
}
impl Surface {
    // Canvas-to-canvas copies keep premultiplied pixels in Rust. In particular,
    // drawing a tile from a large atlas does not read the whole image into JS.
    fn blit(&mut self, source: &Pixmap, a: &Value) {
        let cropped;
        let img = if let Some(r) = a["crop"].as_array().filter(|v| v.len() == 4) {
            let Some(region) = IntRect::from_xywh(
                number(&r[0]) as i32,
                number(&r[1]) as i32,
                number(&r[2]) as u32,
                number(&r[3]) as u32,
            )
            .and_then(|rc| source.clone_rect(rc)) else {
                return;
            };
            cropped = region;
            &cropped
        } else {
            source
        };
        let put = a["raw"] == true;
        let paint = PixmapPaint {
            opacity: number(&a["alpha"]),
            blend_mode: if put {
                BlendMode::Source
            } else {
                BlendMode::SourceOver
            },
            quality: FilterQuality::Bilinear,
        };
        let clip = if put {
            None
        } else {
            a["depth"]
                .as_u64()
                .and_then(|d| (d as usize).checked_sub(1))
                .and_then(|i| self.clips.get(i))
        };
        self.pixels
            .draw_pixmap(0, 0, img.as_ref(), &paint, transform(&a["matrix"]), clip);
    }

    fn draw(&mut self, a: Value) -> f32 {
        let mode = a["op"].as_str().unwrap_or("");
        let tr = transform(&a["matrix"]);
        let mut width = 0.;
        let shape = if a["text"].is_array() {
            let (w, p) = text(&self.fonts, &a["text"]);
            width = w;
            p
        } else if let Some(d) = a["d"].as_str() {
            path(d)
        } else {
            let r = &a["rect"];
            Rect::from_xywh(number(&r[0]), number(&r[1]), number(&r[2]), number(&r[3]))
                .map(PathBuilder::from_rect)
        };
        let keep = a["depth"].as_u64().unwrap_or(0) as usize;
        self.clips.truncate(keep);
        if mode == "measure" {
            return width;
        }
        let rule = if a["evenOdd"] == true {
            FillRule::EvenOdd
        } else {
            FillRule::Winding
        };
        let clip = self.clips.last();
        if mode == "clip" {
            let mut mask = Mask::new(self.pixels.width(), self.pixels.height())
                .expect("same size as backing surface");
            if let Some(p) = shape {
                if let Some(old) = clip {
                    mask.data_mut().copy_from_slice(old.data());
                    mask.intersect_path(&p, rule, true, tr);
                } else {
                    mask.fill_path(&p, rule, true, tr);
                }
            }
            self.clips.push(mask);
            return width;
        }
        let Some(shape) = shape else {
            return width;
        };
        let paint = Paint {
            shader: brush(&a["style"], number(&a["alpha"])),
            blend_mode: if mode == "clear" {
                BlendMode::Clear
            } else {
                match a["composite"].as_str() {
                    Some("destination-out") => BlendMode::DestinationOut,
                    Some("source-in") => BlendMode::SourceIn,
                    Some("destination-in") => BlendMode::DestinationIn,
                    Some("multiply") => BlendMode::Multiply,
                    Some("lighter") => BlendMode::Plus,
                    _ => BlendMode::SourceOver,
                }
            },
            ..Paint::default()
        };
        if mode == "stroke" {
            let stroke = Stroke {
                width: number(&a["lineWidth"]),
                line_cap: match a["cap"].as_str() {
                    Some("round") => LineCap::Round,
                    Some("square") => LineCap::Square,
                    _ => LineCap::Butt,
                },
                line_join: match a["join"].as_str() {
                    Some("round") => LineJoin::Round,
                    Some("bevel") => LineJoin::Bevel,
                    _ => LineJoin::Miter,
                },
                dash: a["dash"]
                    .as_array()
                    .and_then(|v| StrokeDash::new(v.iter().map(number).collect(), 0.)),
                ..Stroke::default()
            };
            self.pixels.stroke_path(&shape, &paint, &stroke, tr, clip);
        } else {
            self.pixels.fill_path(&shape, &paint, rule, tr, clip);
        }
        width
    }
}

fn raster<'js>(
    ctx: Ctx<'js>,
    w: u32,
    h: u32,
    fonts: Fonts,
    rasters: Rasters,
) -> rquickjs::Result<Object<'js>> {
    let obj = Object::new(ctx.clone())?;
    let pixels = w
        .checked_mul(h)
        .filter(|&n| n <= 16_777_216)
        .and_then(|_| Pixmap::new(w, h))
        .ok_or_else(|| Exception::throw_message(&ctx, "Invalid canvas dimensions"))?;
    let s = Rc::new(RefCell::new(Surface {
        pixels,
        clips: Vec::new(),
        fonts,
    }));
    // Weak slots are reused once their JS canvas becomes unreachable.
    let id = {
        let mut slots = rasters.borrow_mut();
        match slots.iter().position(|r| r.strong_count() == 0) {
            Some(i) => {
                slots[i] = Rc::downgrade(&s);
                i
            }
            None => {
                slots.push(Rc::downgrade(&s));
                slots.len() - 1
            }
        }
    };
    obj.set("id", id)?;
    let state = s.clone();
    obj.set(
        "blit",
        Func::from(move |ctx: Ctx, id: usize, args: String| {
            let a = serde_json::from_str(&args)
                .map_err(|_| Exception::throw_message(&ctx, "Invalid blit arguments"))?;
            let src = rasters
                .borrow()
                .get(id)
                .and_then(Weak::upgrade)
                .ok_or_else(|| Exception::throw_message(&ctx, "Invalid canvas source"))?;
            if Rc::ptr_eq(&src, &state) {
                let copy = src.borrow().pixels.clone();
                state.borrow_mut().blit(&copy, &a);
            } else {
                state.borrow_mut().blit(&src.borrow().pixels, &a);
            }
            Ok::<_, rquickjs::Error>(())
        }),
    )?;
    // Avoid serializing JSON for the hot procedural texture primitive.
    let state = s.clone();
    obj.set(
        "solid",
        Func::from(move |params: TypedArray<f32>, css: String| {
            let values: &[f32] = params.as_ref();
            let &[a, b, c, d, e, f, x, y, w, h, alpha, depth] = values else {
                return;
            };
            let Some(rect) = Rect::from_xywh(x, y, w, h) else {
                return;
            };
            let mut surface = state.borrow_mut();
            let Surface { pixels, clips, .. } = &mut *surface;
            clips.truncate(depth as usize);
            let mut paint = Paint::default();
            paint.set_color(color(&css, alpha));
            pixels.fill_rect(
                rect,
                &paint,
                Transform::from_row(a, b, c, d, e, f),
                clips.last(),
            );
        }),
    )?;
    let state = s.clone();
    obj.set(
        "draw",
        Func::from(move |ctx: Ctx, args: String| {
            let a = serde_json::from_str(&args)
                .map_err(|_| Exception::throw_message(&ctx, "Invalid canvas draw command"))?;
            Ok::<_, rquickjs::Error>(state.borrow_mut().draw(a))
        }),
    )?;
    let state = s.clone();
    obj.set(
        "read",
        Func::from(move |ctx: Ctx<'js>, x: i32, y: i32, rw: u32, rh: u32| {
            let len = rw
                .checked_mul(rh)
                .filter(|&n| n <= 16_777_216)
                .ok_or_else(|| Exception::throw_message(&ctx, "Invalid readback size"))?;
            let state = state.borrow();
            let mut data = vec![0u8; len as usize * 4];
            for (i, b) in data.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                let px = x.wrapping_add((i as u32 % rw) as i32) as u32;
                let py = y.wrapping_add((i as u32 / rw) as i32) as u32;
                if px < w && py < h {
                    let p = state.pixels.pixels()[(py * w + px) as usize].demultiply();
                    b.copy_from_slice(&[p.red(), p.green(), p.blue(), p.alpha()]);
                }
            }
            TypedArray::new(ctx, data)
        }),
    )?;
    obj.set(
        "write",
        Func::from(
            move |ctx: Ctx, input: TypedArray<u8>, iw: u32, ih: u32, args: String| {
                let a: Value = serde_json::from_str(&args)
                    .map_err(|_| Exception::throw_message(&ctx, "Invalid canvas image command"))?;
                let src: &[u8] = input.as_ref();
                let size = IntSize::from_wh(iw, ih)
                    .filter(|_| {
                        iw.checked_mul(ih).and_then(|n| n.checked_mul(4)) == Some(src.len() as u32)
                    })
                    .ok_or_else(|| Exception::throw_message(&ctx, "Invalid raster"))?;
                let mut rgba = src.to_vec();
                for c in rgba.as_chunks_mut::<4>().0 {
                    let alpha = c[3] as u16;
                    for n in &mut c[..3] {
                        *n = ((*n as u16 * alpha + 127) / 255) as u8;
                    }
                }
                let img = Pixmap::from_vec(rgba, size).expect("validated pixel count");
                s.borrow_mut().blit(&img, &a);
                Ok::<_, rquickjs::Error>(())
            },
        ),
    )?;
    Ok(obj)
}

pub(super) struct CanvasPool(Rasters);

impl CanvasPool {
    // The JS host holds the source canvas alive across this synchronous call.
    // Keep the pixmap premultiplied for drawing and create one owned copy for
    // the texture. No pixel snapshot is cached on a JS object.
    pub(super) fn texture(&self, id: usize, width: u32, height: u32) -> Option<Vec<u8>> {
        let surface = self.0.borrow().get(id)?.upgrade()?;
        let state = surface.borrow();
        let image = &state.pixels;
        if (image.width(), image.height()) != (width, height) {
            return None;
        }
        let mut result = Vec::with_capacity(image.data().len());
        for pixel in image.pixels() {
            let c = pixel.demultiply();
            result.extend_from_slice(&[c.red(), c.green(), c.blue(), c.alpha()]);
        }
        Some(result)
    }
}
/// Hosts without file-based system fonts can supply a platform text shaper.
/// It fills tightly packed RGBA rows and returns the actual width (0 on failure).
pub type PanelRasterizer = fn(&str, u32, u32, u32, &mut [u8]) -> u32;
static PANEL_RASTERIZER: std::sync::OnceLock<PanelRasterizer> = std::sync::OnceLock::new();

/// Install once before opening the first native scene.
pub fn install_panel_rasterizer(draw: PanelRasterizer) -> Result<(), PanelRasterizer> {
    PANEL_RASTERIZER.set(draw)
}

fn panel_mask<'js>(
    ctx: Ctx<'js>,
    text: String,
    size: u32,
    limit: u32,
) -> rquickjs::Result<Option<Object<'js>>> {
    let Some(draw) = PANEL_RASTERIZER.get() else {
        return Ok(None);
    };
    if !(1..=512).contains(&size) || !(1..=8192).contains(&limit) {
        return Ok(None);
    }
    let height = size + 2 * size.div_ceil(4);
    let mut rgba = vec![0; (4 * limit * height) as usize];
    let width = draw(&text, size, limit, height, &mut rgba);
    if !(1..=limit).contains(&width) {
        return Ok(None);
    }
    rgba.truncate((4 * width * height) as usize);
    let out = Object::new(ctx.clone())?;
    out.set("width", width)?;
    out.set("height", height)?;
    out.set("data", TypedArray::new(ctx, rgba)?)?;
    Ok(Some(out))
}

pub(super) fn bind<'js>(api: &Object<'js>) -> rquickjs::Result<CanvasPool> {
    api.set(
        "samePixels",
        Func::from(|a: TypedArray<u32>, b: TypedArray<u32>| {
            matches!((a.as_bytes(), b.as_bytes()), (Some(a), Some(b)) if a == b)
        }),
    )?;
    if PANEL_RASTERIZER.get().is_some() {
        api.set("panelMask", Func::from(panel_mask))?;
    }
    let fonts = Fonts::default();
    let rasters = Rasters::default();
    let pool = CanvasPool(rasters.clone());
    // Lazy system fallback for the optional panel text path. Bundled faces
    // take precedence. Keep font files on the device, outside game bundles.
    let fallback = fonts.clone();
    let loaded = std::cell::Cell::new(None);
    api.set(
        "panelFont",
        Func::from(move || {
            let available = loaded.get().unwrap_or_else(|| {
                let paths: &[&str] = if cfg!(target_os = "macos") {
                    &[
                        "/System/Library/Fonts/Hiragino Sans GB.ttc",
                        "/System/Library/Fonts/STHeiti Light.ttc",
                    ]
                } else if cfg!(target_os = "android") {
                    &[
                        "/system/fonts/NotoSansCJK-Regular.ttc",
                        "/system/fonts/NotoSansSC-Regular.otf",
                        "/system/fonts/Roboto-Regular.ttf",
                    ]
                } else if cfg!(target_os = "linux") {
                    &[
                        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
                        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
                    ]
                } else if cfg!(target_os = "windows") {
                    &["C:/Windows/Fonts/msyh.ttc", "C:/Windows/Fonts/arial.ttf"]
                } else {
                    &[]
                };
                let found = paths.iter().any(|path| {
                    let Ok(bytes) = std::fs::read(path) else {
                        return false;
                    };
                    if Face::parse(&bytes, 0).is_err() {
                        return false;
                    }
                    fallback.borrow_mut().fallback = Some(bytes);
                    true
                });
                loaded.set(Some(found));
                found
            });
            available || !fallback.borrow().bundled.is_empty()
        }),
    )?;
    let db = fonts.clone();
    api.set(
        "addFont",
        Func::from(move |font: TypedArray<u8>| {
            let bytes: &[u8] = font.as_ref();
            if Face::parse(bytes, 0).is_err() {
                return false;
            }
            let mut faces = db.borrow_mut();
            if !faces.bundled.iter().any(|face| face == bytes) {
                faces.bundled.insert(0, bytes.to_vec());
            }
            true
        }),
    )?;
    api.set(
        "canvas",
        Func::from(move |ctx: Ctx<'js>, w: u32, h: u32| {
            raster(ctx, w, h, fonts.clone(), rasters.clone())
        }),
    )?;
    Ok(pool)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rquickjs::{CatchResultExt, Context, Runtime};

    #[test]
    fn panel_pixels_compare_typed_array_views_not_buffers() {
        let rt = Runtime::new().unwrap();
        let js = Context::full(&rt).unwrap();
        js.with(|ctx| {
            bind(&ctx.globals()).unwrap();
            assert!(
                ctx.eval::<bool, _>(
                    "const a = new Uint32Array([0,1,1,2]);
                 samePixels(a.subarray(1,2), a.subarray(2,3)) &&
                 !samePixels(a.subarray(1,2), a.subarray(3)) &&
                 !samePixels(a.subarray(1,2), a.subarray(1,3))"
                )
                .unwrap()
            );
        });
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn canvas_arial_weight_kerning_and_cjk_fallback() {
        let rt = Runtime::new().unwrap();
        let js = Context::full(&rt).unwrap();
        js.with(|ctx| {
            bind(&ctx.globals()).unwrap();
            ctx.eval::<(), _>(
                r#"
                if (!panelFont()) throw Error('Missing system fallback');
                const s = canvas(128, 64);
                const measure = (str, family, weight) => s.draw(JSON.stringify({
                    op: "measure", text: [str, 0, 0, 26, 'left', 'middle', null, family, weight]
                }));
                const regular = measure('Vision', 'arial', 400);
                const bold = measure('Vision', 'arial', 700);
                if (!(bold > regular && regular > 0)) throw Error('Weight ignored');
                if (measure('Vision', 'sans-serif', 900) !== bold) throw Error('Bold mapping');
                if (measure('AV', 'arial', 400) >= measure('A', 'arial', 400) +
                    measure('V', 'arial', 400)) throw Error('Missing kerning');
                if (measure('汉字') !== measure('汉字', 'arial', 700)) throw Error('CJK changed');
                "#,
            )
            .catch(&ctx)
            .unwrap();
        });
    }

    #[test]
    fn upload_pixels_match_the_straight_alpha_readback() {
        let rt = Runtime::new().unwrap();
        let js = Context::full(&rt).unwrap();
        js.with(|ctx| {
            let pool = bind(&ctx.globals()).unwrap();
            let id: usize = ctx
                .eval(
                    r#"
                    globalThis.s = canvas(2, 1);
                    s.solid(new Float32Array([1,0,0,1,0,0,0,0,1,1,0.5,0]), '#ff0000');
                    s.id
                    "#,
                )
                .unwrap();
            let pixels: TypedArray<u8> = ctx.eval("s.read(0,0,2,1)").unwrap();
            let expected: &[u8] = pixels.as_ref();
            assert_eq!(pool.texture(id, 2, 1).unwrap(), expected);
            assert!(pool.texture(id, 1, 2).is_none());
            ctx.eval::<(), _>("delete globalThis.s;void 0").unwrap();
            assert!(pool.texture(id, 2, 1).is_none());
        });
    }

    #[test]
    fn surface_lifetime_clipping_and_straight_alpha() {
        let rt = Runtime::new().unwrap();
        let ctx = Context::full(&rt).unwrap();
        ctx.with(|ctx| {
            let api = Object::new(ctx.clone()).unwrap();
            bind(&api).unwrap();
            ctx.globals().set("api", api).unwrap();
            ctx.eval::<(), _>(
                r##"
                const surface = api.canvas(3, 2);
                function check(actual, expected) {
                    if (actual.toString() !== expected.toString()) {
                        throw new Error(actual + ' != ' + expected);
                    }
                }
                const draw = (op, style, depth, shape) => surface.draw(JSON.stringify({
                    op, style, depth, matrix:[1,0,0,1,0,0],alpha:1,...shape
                }));
                draw("clip", "#000", 0, {d:"M0 0H1V2H0Z"});
                draw("fill","rgba(255,0,0,.5)",1,{rect:[0,0,3,2]});
                check(surface.read(0,0,2,1),[255,0,0,128,0,0,0,0]);
                surface.solid(new Float32Array([1,0,0,1,2,0,0,0,1,1,1,0]),"#0f0");
                check(surface.read(2,0,1,1),[0,255,0,255]);
                const data=new Uint8Array([0,0,255,255]);
                surface.write(data,1,1,JSON.stringify({raw:true,alpha:1,matrix:[1,0,0,1,1,1]}));
                check(surface.read(1,1,1,1),data);
                const copy=api.canvas(1,1);
                copy.blit(surface.id,JSON.stringify({crop:[1,1,1,1],matrix:[1,0,0,1,0,0],alpha:1}));
                check(copy.read(0,0,1,1),data);
                check(surface.read(-1,0,1,1),[0,0,0,0]);
                let rejected=false;
                try{api.canvas(99999,99999);}catch{rejected=true;}
                if(!rejected)throw Error('Large surface not rejected');
            "##,
            )
            .catch(&ctx)
            .unwrap();
        });
    }
}
