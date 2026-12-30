//! Native application images. Decode at load time, move the pixels into the
//! first upload, and keep only the compressed source for subsequent readers.
mod background;
use super::Host;
use crate::bridge_profile::Uploads as Func;
use base64::prelude::*;
use rquickjs::{
    Ctx, Exception, Object, Result, TypedArray,
    function::{Flat, Opt},
};
use std::{
    cell::RefCell,
    rc::{Rc, Weak},
    time::Instant,
};

pub(super) fn webp(bytes: &[u8]) -> std::result::Result<(u32, u32, Vec<u8>), String> {
    decode_webp(bytes, false)
}

fn decode_webp(bytes: &[u8], streaming: bool) -> std::result::Result<(u32, u32, Vec<u8>), String> {
    let fail = |err| format!("WebP decode failed: {err}");
    let mut reader = image_webp::WebPDecoder::new(std::io::Cursor::new(bytes)).map_err(fail)?;
    let (w, h) = reader.dimensions();
    if streaming && (reader.is_animated() || w > 4096 || h > 4096) {
        return Err("Expected a static WebP up to 4096 x 4096".into());
    }
    let count = w
        .checked_mul(h)
        .filter(|&n| n <= 16_777_216)
        .ok_or("WebP dimensions exceed the texture limit")? as usize;
    // Decode opaque RGB into the start of its final allocation, then expand
    // backwards. Writing forwards would overwrite the next unread pixel.
    let mut data = vec![0; count * 4];
    let size = reader
        .output_buffer_size()
        .filter(|&n| n <= data.len())
        .ok_or("Invalid WebP dimensions")?;
    reader.read_image(&mut data[..size]).map_err(fail)?;
    if !reader.has_alpha() {
        for i in (0..count).rev() {
            let rgb = [data[i * 3], data[i * 3 + 1], data[i * 3 + 2], 255];
            data[i * 4..i * 4 + 4].copy_from_slice(&rgb);
        }
    }
    Ok((w, h, data))
}

#[derive(Default)]
struct Stats {
    unpacked: u64,
    unpack_ms: f64,
    images: u64,
    decode_ms: f64,
    redecodes: u64,
    pending: usize,
    compressed: usize,
}

struct Prepared {
    stats: Rc<RefCell<Stats>>,
    source: Vec<u8>,
    first: RefCell<Option<Vec<u8>>>,
}

impl Drop for Prepared {
    fn drop(&mut self) {
        let mut stats = self.stats.borrow_mut();
        stats.compressed -= self.source.len();
        if let Some(first) = self.first.get_mut() {
            stats.pending -= first.len();
        }
    }
}

impl Prepared {
    fn take(&self, ctx: &Ctx<'_>) -> Result<Vec<u8>> {
        if let Some(pixels) = self.first.take() {
            self.stats.borrow_mut().pending -= pixels.len();
            return Ok(pixels);
        }
        self.stats.borrow_mut().redecodes += 1;
        webp(&self.source)
            .map(|(_, _, data)| data)
            .map_err(|e| Exception::throw_message(ctx, &e))
    }
}

pub(super) fn bind<'js>(api: &Object<'js>, host: Weak<RefCell<Host>>) -> Result<()> {
    background::bind(api)?;
    let stats = Rc::<RefCell<Stats>>::default();
    let report = stats.clone();
    api.set(
        "imageStats",
        Func::from(move || {
            let v = report.borrow();
            serde_json::json!({
                "unpackedBytes": v.unpacked, "unpackMs":v.unpack_ms,
                "preparedImages":v.images, "prepareMs":v.decode_ms,
                "repeatDecodes":v.redecodes, "pendingBytes":v.pending,
                "retainedSourceBytes":v.compressed
            })
            .to_string()
        }),
    )?;
    let packed = stats.clone();
    api.set(
        "unpack",
        Func::from(move |ctx: Ctx<'js>, encoded: String| {
            let start = Instant::now();
            let bytes = BASE64_STANDARD
                .decode(encoded.as_bytes())
                .map_err(|_| Exception::throw_message(&ctx, "Invalid packaged base64"))?;
            let n = bytes.len();
            let data = TypedArray::new(ctx, bytes)?;
            let mut counter = packed.borrow_mut();
            counter.unpacked += n as u64;
            counter.unpack_ms += start.elapsed().as_secs_f64() * 1000.;
            Ok::<_, rquickjs::Error>(data)
        }),
    )?;
    api.set(
        "prepareWebP",
        Func::from(move |ctx: Ctx<'js>, input: TypedArray<'js, u8>| {
            let bytes = input
                .as_bytes()
                .ok_or_else(|| Exception::throw_message(&ctx, "Detached WebP source"))?;
            if bytes.get(8..12) != Some(b"WEBP") {
                return Ok::<Option<Object<'js>>, rquickjs::Error>(None);
            }
            let start = Instant::now();
            let (width, height, pixels) =
                webp(bytes).map_err(|e| Exception::throw_message(&ctx, &e))?;
            {
                let mut counter = stats.borrow_mut();
                counter.images += 1;
                counter.decode_ms += start.elapsed().as_secs_f64() * 1000.;
                counter.pending += pixels.len();
                counter.compressed += bytes.len();
            }
            let image = Rc::new(Prepared {
                stats: stats.clone(),
                source: bytes.to_vec(),
                first: RefCell::new(Some(pixels)),
            });
            let source = Object::new(ctx.clone())?;
            source.set("width", width)?;
            source.set("height", height)?;
            let read = image.clone();
            source.set(
                "pixels",
                Func::from(move |ctx: Ctx<'js>| {
                    let pixels = read.take(&ctx)?;
                    TypedArray::new(ctx, pixels)
                }),
            )?;
            let state = host.clone();
            source.set(
                "upload",
                Func::from(
                    move |ctx: Ctx,
                          id: u32,
                          vertices: TypedArray<f32>,
                          indices: TypedArray<u32>,
                          w: u32,
                          h: u32,
                          Flat((map_id, flags)): Flat<(u32, Opt<u32>)>| {
                        let fail = |s: &str| Exception::throw_message(&ctx, s);
                        if (w, h) != (width, height)
                            || vertices.as_raw().is_none()
                            || indices.as_raw().is_none()
                        {
                            return Err(fail("Invalid image upload"));
                        }
                        let host = state.upgrade().ok_or_else(|| fail("Expired host"))?;
                        let rgba = image.take(&ctx)?;
                        let ix: &[u32] = indices.as_ref();
                        let mut host = host.borrow_mut();
                        host.bridge
                            .upload_sampled(
                                id,
                                vertices.as_ref(),
                                ix.to_vec(),
                                w,
                                h,
                                rgba,
                                map_id,
                                flags.0.unwrap_or_default(),
                            )
                            .map_err(|e| fail(&e))?;
                        host.uploads += 1;
                        Ok::<_, rquickjs::Error>(())
                    },
                ),
            )?;
            Ok(Some(source))
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use image_webp::{ColorType, WebPEncoder};
    use rquickjs::{Context, Runtime};

    #[test]
    fn packed_texture_lifetime_and_repeat_read() {
        let rt = Runtime::new().unwrap();
        Context::full(&rt).unwrap().with(|ctx| {
            let api = ctx.globals();
            bind(&api, Weak::new()).unwrap();
            let mut bytes = Vec::new();
            WebPEncoder::new(&mut bytes)
                .encode(&[12, 34, 56, 78, 90, 123], 2, 1, ColorType::Rgb8)
                .unwrap();
            api.set("encoded", BASE64_STANDARD.encode(&bytes)).unwrap();
            api.set("size", bytes.len()).unwrap();
            assert!(
                ctx.eval::<bool, _>(
                    r#"
                const stats = () => JSON.parse(imageStats());
                const bytes = unpack(encoded);
                let src = prepareWebP(bytes);
                const ready = stats();
                bytes.fill(0);
                const first = src.pixels();
                const drained = stats();
                const expected = '12,34,56,255,78,90,123,255';
                const exact = first.join() === expected;
                first.fill(0);
                const reread = src.pixels().join() === expected;
                src = null;
                const done = stats();
                let rejected = false;
                try { unpack('!'); } catch { rejected = true; }
                const other = prepareWebP(bytes);
                let unused = prepareWebP(unpack(encoded));
                unused = null;
                ready.pendingBytes===8 && ready.unpackedBytes===size &&
                  ready.retainedSourceBytes===size && ready.preparedImages===1 &&
                  drained.pendingBytes===0 && drained.repeatDecodes===0 &&
                  done.repeatDecodes===1 && done.retainedSourceBytes===0 &&
                  stats().pendingBytes===0 && exact && reread && rejected && !other
            "#
                )
                .unwrap()
            );
        });
    }
}
