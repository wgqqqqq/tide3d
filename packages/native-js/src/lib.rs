//! QuickJS host for *trusted, packaged* three.js scenes. No browser or JS JIT.
//! Each view owns one JS runtime, a persistent scene and one GPU renderer.
#![cfg(not(target_arch = "wasm32"))]
#![forbid(unsafe_code)]

pub mod agent;
mod asset_pack;
mod audio;
mod bridge_profile;
mod canvas;
pub mod checkpoints;
mod frames;
#[cfg(feature = "nsh")]
pub mod nsh;
pub use canvas::{PanelRasterizer, install_panel_rasterizer};
pub use frames::OffscreenFrames;
mod geometry;
#[cfg(test)]
mod heap_probe;
mod image;
mod kernel;
mod materials;
mod packing;
mod phases;
mod points;
pub mod replay;
mod simulation;
mod skin;
mod storage;
mod targets;
#[cfg(target_os = "android")]
pub use targets::with_offscreen_stage;
mod tree;
mod visibility;

use bridge_profile::{Draw, Materials, Uploads};
use rquickjs::{
    CatchResultExt, Context, Ctx, Exception, Function, Object, Persistent, Runtime, TypedArray,
    Value,
    function::{Flat, Opt},
};
use std::{cell::RefCell, collections::HashMap, rc::Rc};
use tide3d::{Frame, wgpu};
use tide3d_three::Bridge;

/// Let desktop repros select one wgpu backend without changing adapter policy.
#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub fn desktop_instance() -> wgpu::Instance {
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    descriptor.backends = descriptor.backends.with_env();
    wgpu::Instance::new(descriptor)
}

#[derive(Default, Debug)]
pub struct Stats {
    pub path: String,
    pub draws: usize,
    pub instances: usize,
    pub dispatches: u32,
    pub instance_bytes: usize,
    pub uploads: usize,
}

struct Host {
    bridge: Bridge,
    passes: targets::Passes,
    view: Vec<f32>,
    palette: Vec<f32>,
    view_revision: u64,
    uploads: usize,
    bytes: usize,
    pending: bool,
    retired: Vec<Release>,
    epoch: u64,
}

enum Release {
    Batch(u32),
    Environment,
    Probe(u32),
    Projector,
    Renderer,
}

impl Host {
    // Native JS submits the final view before the host borrows its window
    // frame. Delay destructive edits until those draws have been encoded.
    fn retire(&mut self, resource: Release) {
        if self.pending {
            self.retired.push(resource);
        } else {
            self.release(resource);
        }
    }

    fn release(&mut self, resource: Release) {
        match resource {
            Release::Batch(id) => self.bridge.remove(id),
            Release::Environment => self.bridge.clear_environment(),
            Release::Probe(id) => self.bridge.environment_release(id),
            Release::Projector => self.bridge.clear_projector(),
            Release::Renderer => {
                self.bridge.clear();
                self.passes.clear();
                self.view = Vec::new();
                self.palette = Vec::new();
                self.view_revision += 1;
                self.uploads = 0;
                self.bytes = 0;
                self.epoch += 1;
            }
        }
    }

    fn finish(&mut self) {
        self.pending = false;
        for resource in std::mem::take(&mut self.retired) {
            self.release(resource);
        }
    }
}

// QuickJS can notify us twice for a single promise if a catch is attached
// after rejection. Retain the JS identity only until this turn's job queue
// drains. Using the rejection reason as the key would conflate two promises
// that rejected with the same Error.
type Rejections = Rc<RefCell<HashMap<Persistent<Value<'static>>, String>>>;

fn track_rejections(runtime: &Runtime) -> Rejections {
    let pending = Rejections::default();
    let weak = Rc::downgrade(&pending);
    runtime.set_host_promise_rejection_tracker(Some(Box::new(
        move |ctx, promise, reason, handled| {
            let Some(pending) = weak.upgrade() else {
                return;
            };
            let key = Persistent::save(&ctx, promise);
            if handled {
                pending.borrow_mut().remove(&key);
            } else {
                let message = reason
                    .as_exception()
                    .map(|e| e.to_string())
                    .unwrap_or_else(|| format!("{reason:?}"));
                pending.borrow_mut().insert(key, message);
            }
        },
    )));
    pending
}

// Parallel GLB decodes can enqueue thousands of Promise reactions per model.
// Bound each checkpoint, but only fail if work remains at the exact limit.
const MAX_JOBS_PER_TURN: usize = 65_536;

fn drain_jobs(runtime: &Runtime, rejected: &Rejections) -> Result<(), String> {
    for _ in 0..MAX_JOBS_PER_TURN {
        if !runtime.execute_pending_job().map_err(|e| e.to_string())? {
            break;
        }
    }
    if runtime.is_job_pending() {
        return Err(format!(
            "Excessive pending JS jobs after {MAX_JOBS_PER_TURN} microtasks"
        ));
    }
    let errors = std::mem::take(&mut *rejected.borrow_mut());
    if errors.is_empty() {
        return Ok(());
    }
    Err(errors.into_values().collect::<Vec<_>>().join("\n"))
}

pub struct NativeScene {
    // Persistent promise handles must be dropped before their context and runtime.
    rejected: Rejections,
    context: Context,
    runtime: Runtime,
    host: Rc<RefCell<Host>>,
    size: (u32, u32),
    game: bool,
    step_ms: f64,
    bridge_profile: Option<bridge_profile::Profile>,
    startup_ms: [f64; 4],
    sample: Option<Vec<std::time::Instant>>,
}

fn decode_embedded_image<'js>(
    ctx: Ctx<'js>,
    bytes: TypedArray<'js, u8>,
    mime: String,
    remaining: u32,
) -> rquickjs::Result<Object<'js>> {
    let bytes = bytes
        .as_bytes()
        .ok_or_else(|| Exception::throw_message(&ctx, "Detached image source"))?;
    if mime == "image/webp" {
        let (w, h, data) = image::webp(bytes).map_err(|e| Exception::throw_message(&ctx, &e))?;
        if data.len() > remaining as usize {
            return Err(Exception::throw_message(
                &ctx,
                "WebP exceeds remaining image budget",
            ));
        }
        let image = Object::new(ctx.clone())?;
        image.set("width", w)?;
        image.set("height", h)?;
        image.set("data", TypedArray::new(ctx, data)?)?;
        return Ok(image);
    }
    let image = tide3d_gltf::decode_embedded_image(bytes, &mime, remaining as usize)
        .map_err(|e| Exception::throw_message(&ctx, &e))?;
    let out = Object::new(ctx.clone())?;
    out.set("width", image.width)?;
    out.set("height", image.height)?;
    out.set("data", TypedArray::new(ctx, image.rgba)?)?;
    Ok(out)
}

fn decode<'js>(ctx: Ctx<'js>, input: TypedArray<'js, u8>) -> rquickjs::Result<Object<'js>> {
    let bytes = input
        .as_bytes()
        .ok_or_else(|| Exception::throw_message(&ctx, "Detached image source"))?;
    // Standalone textures and glTF images share the bounded Rust decoder.
    const MAX_RGBA_BYTES: u32 = 256 * 1024 * 1024;
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return decode_embedded_image(ctx, input, "image/png".into(), MAX_RGBA_BYTES);
    }
    if bytes.starts_with(b"\xff\xd8\xff") {
        return decode_embedded_image(ctx, input, "image/jpeg".into(), MAX_RGBA_BYTES);
    }
    if bytes.get(8..12) == Some(b"WEBP") {
        let (w, h, data) = image::webp(bytes).map_err(|e| Exception::throw_message(&ctx, &e))?;
        let image = Object::new(ctx.clone())?;
        image.set("width", w)?;
        image.set("height", h)?;
        image.set("data", TypedArray::new(ctx, data)?)?;
        return Ok(image);
    }
    // GIF support is limited to the first full frame.
    let mut options = gif::DecodeOptions::new();
    options.set_color_output(gif::ColorOutput::RGBA);
    let data: &[u8] = input.as_ref();
    let mut reader = options
        .read_info(data)
        .map_err(|e| Exception::throw_message(&ctx, &e.to_string()))?;
    let size = (reader.width(), reader.height());
    let frame = reader
        .read_next_frame()
        .map_err(|e| Exception::throw_message(&ctx, &e.to_string()))?
        .filter(|f| (f.width, f.height) == size)
        .ok_or_else(|| Exception::throw_message(&ctx, "Expected a full GIF frame"))?;
    let image = Object::new(ctx.clone())?;
    image.set("width", size.0)?;
    image.set("height", size.1)?;
    image.set("data", TypedArray::new_copy(ctx, &frame.buffer)?)?;
    Ok(image)
}

fn bind(
    ctx: &Ctx<'_>,
    host: &Rc<RefCell<Host>>,
    width: u32,
    height: u32,
    adapter: String,
) -> rquickjs::Result<()> {
    let globals = ctx.globals();
    globals.set("innerWidth", width)?;
    globals.set("innerHeight", height)?;
    let api = Object::new(ctx.clone())?;
    let canvases = canvas::bind(&api)?;
    kernel::bind(&api, host)?;
    let state = host.clone();
    api.set(
        "uploadCanvas",
        Uploads::from(
            move |id: u32,
                  vertices: TypedArray<f32>,
                  indices: TypedArray<u32>,
                  w: u32,
                  h: u32,
                  surface: usize,
                  Flat((map_id, flags)): Flat<(u32, Opt<u32>)>| {
                let ctx = vertices.ctx();
                let fail = |s: &str| Exception::throw_message(ctx, s);
                if vertices.as_raw().is_none() || indices.as_raw().is_none() {
                    return Err(fail("Detached canvas geometry"));
                }
                let rgba = canvases
                    .texture(surface, w, h)
                    .ok_or_else(|| fail("Invalid canvas source"))?;
                let ix: &[u32] = indices.as_ref();
                let mut host = state.borrow_mut();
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
    audio::bind(&api)?;
    agent::bind(&api, Rc::downgrade(host))?;
    materials::bind(&api, host)?;
    skin::bind(&api, Rc::downgrade(host))?;
    packing::bind(&api)?;
    points::bind(&api, Rc::downgrade(host))?;
    tree::bind_host(&api, Rc::downgrade(host))?;
    visibility::bind(&api)?;
    let state = host.clone();
    api.set(
        "mip_base",
        Uploads::from(
            move |ctx: Ctx,
                  id: u32,
                  width: u32,
                  height: u32,
                  flags: u32,
                  pixels: TypedArray<u8>| {
                let data = pixels
                    .as_bytes()
                    .ok_or_else(|| Exception::throw_message(&ctx, "Detached mip levels"))?;
                state
                    .borrow_mut()
                    .bridge
                    .mip_base(id, width, height, flags, data)
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "environment_retain",
        Materials::from(move |ctx: Ctx| {
            state
                .borrow_mut()
                .bridge
                .environment_retain()
                .map_err(|e| Exception::throw_message(&ctx, &e))
        }),
    )?;
    let state = host.clone();
    api.set(
        "environment_bind",
        Materials::from(move |id: u32| state.borrow_mut().bridge.environment_bind(id)),
    )?;
    let state = host.clone();
    api.set(
        "environment_release",
        Materials::from(move |id: u32| state.borrow_mut().retire(Release::Probe(id))),
    )?;
    let state = host.clone();
    api.set(
        "environment_image",
        Uploads::from(
            move |ctx: Ctx,
                  width: u32,
                  height: u32,
                  pixels: TypedArray<u8>,
                  srgb: bool,
                  flip_y: bool| {
                let bytes = pixels
                    .as_bytes()
                    .ok_or_else(|| Exception::throw_message(&ctx, "Detached environment image"))?;
                if width == 0 && height == 0 && bytes.is_empty() {
                    state.borrow_mut().retire(Release::Environment);
                    return Ok(());
                }
                state
                    .borrow_mut()
                    .bridge
                    .environment_image(width, height, bytes, srgb, flip_y)
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "projector_image",
        Uploads::from(
            move |ctx: Ctx, width: u32, height: u32, pixels: TypedArray<u8>, srgb: bool| {
                let bytes = pixels
                    .as_bytes()
                    .ok_or_else(|| Exception::throw_message(&ctx, "Detached spotlight map"))?;
                if width == 0 && height == 0 && bytes.is_empty() {
                    state.borrow_mut().retire(Release::Projector);
                    return Ok(());
                }
                state
                    .borrow_mut()
                    .bridge
                    .projector_image(width, height, bytes, srgb)
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "environment_sky",
        Uploads::from(move |ctx: Ctx, inputs: TypedArray<f32>, sigma: f32| {
            state
                .borrow_mut()
                .bridge
                .environment_sky(inputs.as_ref(), sigma)
                .map_err(|e| Exception::throw_message(&ctx, &e))
        }),
    )?;
    let state = host.clone();
    api.set(
        "environment_cube",
        Uploads::from(
            move |ctx: Ctx,
                  side: u32,
                  pixels: TypedArray<u8>,
                  hdr: bool,
                  srgb: bool,
                  sigma: f32| {
                let bytes = pixels
                    .as_bytes()
                    .ok_or_else(|| Exception::throw_message(&ctx, "Detached cubemap faces"))?;
                state
                    .borrow_mut()
                    .bridge
                    .environment_cube(side, bytes, hdr, srgb, sigma)
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "environment_hdr",
        Uploads::from(
            move |ctx: Ctx,
                  width: u32,
                  height: u32,
                  pixels: TypedArray<u8>,
                  flip_y: bool,
                  transmission: Opt<bool>| {
                let bytes = pixels
                    .as_bytes()
                    .ok_or_else(|| Exception::throw_message(&ctx, "Detached HDR image"))?;
                state
                    .borrow_mut()
                    .bridge
                    .environment_hdr_probe(
                        width,
                        height,
                        bytes,
                        flip_y,
                        transmission.0.unwrap_or(false),
                    )
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "environment_light",
        Materials::from(move |ctx: Ctx, intensity: f32, rotation: f32| {
            state
                .borrow_mut()
                .bridge
                .environment_light(intensity, rotation)
                .map_err(|e| Exception::throw_message(&ctx, &e))
        }),
    )?;
    let state = host.clone();
    api.set(
        "compressed_formats",
        Draw::from(move || state.borrow().bridge.compressed_formats()),
    )?;
    let state = host.clone();
    api.set(
        "compressed_base",
        Uploads::from(
            move |id: u32,
                  width: u32,
                  height: u32,
                  format_code: u32,
                  srgb: bool,
                  flags: u32,
                  blocks: TypedArray<u8>| {
                let ctx = blocks.ctx();
                let bytes = blocks
                    .as_bytes()
                    .ok_or_else(|| Exception::throw_message(ctx, "Detached compressed image"))?;
                state
                    .borrow_mut()
                    .bridge
                    .compressed_base(id, width, height, format_code, srgb, flags, bytes)
                    .map_err(|e| Exception::throw_message(ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "compressed_pbr_image",
        Uploads::from(
            move |ctx: Ctx,
                  id: u32,
                  width: u32,
                  height: u32,
                  format_code: u32,
                  srgb: bool,
                  blocks: TypedArray<u8>| {
                let bytes = blocks
                    .as_bytes()
                    .ok_or_else(|| Exception::throw_message(&ctx, "Detached compressed image"))?;
                state
                    .borrow_mut()
                    .bridge
                    .compressed_pbr_image(id, width, height, format_code, srgb, bytes)
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "compressed_residency",
        Draw::from(move || state.borrow().bridge.compressed_residency().to_vec()),
    )?;
    let state = host.clone();
    api.set(
        "pbr_image",
        Uploads::from(
            move |ctx: Ctx, id: u32, width: u32, height: u32, pixels: TypedArray<u8>| {
                let bytes = pixels
                    .as_bytes()
                    .ok_or_else(|| Exception::throw_message(&ctx, "Detached surface image"))?;
                state
                    .borrow_mut()
                    .bridge
                    .pbr_image(id, width, height, bytes)
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "physical_maps",
        Materials::from(
            move |ctx: Ctx, id: u32, images: TypedArray<u32>, params: TypedArray<f32>| {
                state
                    .borrow_mut()
                    .bridge
                    .physical_maps(id, images.as_ref(), params.as_ref())
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "pbr_ao",
        Materials::from(
            move |id: u32,
                  rough: u32,
                  metal: u32,
                  normal: u32,
                  params: TypedArray<f32>,
                  emission: u32,
                  ao: u32| {
                state
                    .borrow_mut()
                    .bridge
                    .pbr_ao(id, rough, metal, normal, params.as_ref(), emission, ao)
                    .map_err(|e| Exception::throw_message(params.ctx(), &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "pbr_mips",
        Uploads::from(
            move |ctx: Ctx,
                  id: u32,
                  width: u32,
                  height: u32,
                  pixels: TypedArray<u8>,
                  srgb: bool| {
                let bytes = pixels
                    .as_bytes()
                    .ok_or_else(|| Exception::throw_message(&ctx, "Detached surface image"))?;
                state
                    .borrow_mut()
                    .bridge
                    .pbr_texture(id, width, height, bytes, Some(srgb))
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "pbr_maps",
        Materials::from(
            move |ctx: Ctx,
                  id: u32,
                  rough: u32,
                  metal: u32,
                  normal: u32,
                  params: TypedArray<f32>,
                  emission: u32| {
                state
                    .borrow_mut()
                    .bridge
                    .pbr_maps(id, rough, metal, normal, params.as_ref(), emission)
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "shade",
        Materials::from(
            move |ctx: Ctx,
                  id: u32,
                  program: String,
                  rest: TypedArray<f32>,
                  uniforms: TypedArray<f32>,
                  pixels: TypedArray<u8>| {
                state
                    .borrow_mut()
                    .bridge
                    .shade(
                        id,
                        &program,
                        rest.as_ref(),
                        uniforms.as_ref(),
                        pixels.as_ref(),
                    )
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    targets::bind(&api, host)?;
    api.set("decode", Uploads::from(decode))?;
    api.set("decodeGLBImage", Uploads::from(decode_embedded_image))?;
    image::bind(&api, Rc::downgrade(host))?;
    api.set("adapterName", adapter)?;
    let state = host.clone();
    api.set(
        "upload",
        Uploads::from(
            move |id: u32,
                  vertices: TypedArray<f32>,
                  indices: TypedArray<u32>,
                  w: u32,
                  h: u32,
                  image: TypedArray<u8>,
                  Flat((map_id, flags)): Flat<(Opt<u32>, Opt<u32>)>| {
                let mut host = state.borrow_mut();
                let ix: &[u32] = indices.as_ref();
                let rgba: &[u8] = image.as_ref();
                host.bridge
                    .upload_sampled(
                        id,
                        vertices.as_ref(),
                        ix.to_vec(),
                        w,
                        h,
                        rgba.to_vec(),
                        map_id.0.unwrap_or_default(),
                        flags.0.unwrap_or_default(),
                    )
                    .map_err(|e| Exception::throw_message(vertices.as_value().ctx(), &e))?;
                host.uploads += 1;
                Ok::<_, rquickjs::Error>(())
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "sync_autonomous",
        Uploads::from(
            move |ctx: Ctx,
                  id: u32,
                  slot: u32,
                  bounds: TypedArray<f32>,
                  values: TypedArray<f32>| {
                if bounds.as_raw().is_none() || values.as_raw().is_none() {
                    return Err(Exception::throw_message(&ctx, "Detached flow data"));
                }
                let mut host = state.borrow_mut();
                let n = host
                    .bridge
                    .sync_autonomous(id, slot, bounds.as_ref(), values.as_ref())
                    .map_err(|e| Exception::throw_message(&ctx, &e))?;
                host.bytes += n;
                Ok::<_, rquickjs::Error>(n)
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "seek_autonomous",
        Uploads::from(move |ctx: Ctx, id: u32, tick: u32| {
            let mut host = state.borrow_mut();
            let n = host
                .bridge
                .seek_autonomous(id, tick)
                .map_err(|e| Exception::throw_message(&ctx, &e))?;
            host.bytes += n;
            Ok::<_, rquickjs::Error>(n)
        }),
    )?;
    let state = host.clone();
    api.set(
        "sync",
        Uploads::from(
            move |ctx: Ctx,
                  id: u32,
                  slot: u32,
                  world: TypedArray<f32>,
                  matrix: TypedArray<f32>,
                  colors: TypedArray<f32>| {
                let mut host = state.borrow_mut();
                let n = host
                    .bridge
                    .sync(id, slot, world.as_ref(), matrix.as_ref(), colors.as_ref())
                    .map_err(|e| Exception::throw_message(&ctx, &e))?;
                host.bytes += n;
                Ok::<_, rquickjs::Error>(n)
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "transform_setup",
        Uploads::from(
            move |ctx: Ctx, id: u32, program: TypedArray<f64>, attributes: TypedArray<f64>| {
                if program.as_raw().is_none() || attributes.as_raw().is_none() {
                    return Err(Exception::throw_message(&ctx, "Detached transform data"));
                }
                state
                    .borrow_mut()
                    .bridge
                    .transform_setup(id, program.as_ref(), attributes.as_ref())
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "transform_sync",
        Uploads::from(
            move |ctx: Ctx, id: u32, slot: u32, parent: TypedArray<f32>, time: f64| {
                if parent.as_raw().is_none() {
                    return Err(Exception::throw_message(&ctx, "Detached transform parent"));
                }
                let mut host = state.borrow_mut();
                let bytes = host
                    .bridge
                    .transform_sync(id, slot, parent.as_ref(), time)
                    .map_err(|e| Exception::throw_message(&ctx, &e))?;
                host.bytes += bytes;
                Ok::<_, rquickjs::Error>(bytes)
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "sync_channel",
        Uploads::from(
            move |ctx: Ctx,
                  id: u32,
                  world: TypedArray<f32>,
                  matrix: TypedArray<f32>,
                  colors: TypedArray<f32>| {
                let mut host = state.borrow_mut();
                let n = host
                    .bridge
                    .sync_channel(id, world.as_ref(), matrix.as_ref(), colors.as_ref())
                    .map_err(|e| Exception::throw_message(&ctx, &e))?;
                host.bytes += n;
                Ok::<_, rquickjs::Error>(n)
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "pose",
        Uploads::from(
            move |ctx: Ctx, id: u32, rest: TypedArray<f32>, bones: TypedArray<f32>| {
                state
                    .borrow_mut()
                    .bridge
                    .pose(id, rest.as_ref(), bones.as_ref())
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "update_indices",
        Uploads::from(move |ctx: Ctx, id: u32, indices: TypedArray<u32>| {
            state
                .borrow_mut()
                .bridge
                .update_indices(id, indices.as_ref())
                .map_err(|e| Exception::throw_message(&ctx, &e))
        }),
    )?;
    let state = host.clone();
    api.set(
        "renderer_available",
        Draw::from(move || !state.borrow().pending),
    )?;
    let state = host.clone();
    api.set(
        "release_renderer",
        Draw::from(move || state.borrow_mut().retire(Release::Renderer)),
    )?;
    let state = host.clone();
    api.set(
        "residency",
        Draw::from(move || state.borrow().bridge.residency().to_vec()),
    )?;
    let state = host.clone();
    api.set(
        "remove",
        Draw::from(move |id: u32| state.borrow_mut().retire(Release::Batch(id))),
    )?;
    let state = host.clone();
    api.set(
        "render",
        Draw::from(
            move |ctx: Ctx, view: TypedArray<f32>, palette: TypedArray<f32>| {
                let mut host = state.borrow_mut();
                if host.pending {
                    return Err(Exception::throw_message(
                        &ctx,
                        "Only one render per native frame is supported",
                    ));
                }
                host.passes.use_scene();
                host.view.clear();
                host.palette.clear();
                host.view.extend_from_slice(view.as_ref());
                host.palette.extend_from_slice(palette.as_ref());
                host.view_revision += 1;
                host.pending = true;
                Ok(true)
            },
        ),
    )?;
    // The public counters describe the same submission. Borrow the bridge
    // once and return an owned snapshot, with no JS calls during the borrow.
    let state = host.clone();
    api.set(
        "draw_stats",
        Draw::from(move || {
            let host = state.borrow();
            let bridge = &host.bridge;
            rquickjs::prelude::List((
                bridge.draws(),
                bridge.path(),
                bridge.instances(),
                bridge.dispatches(),
            ))
        }),
    )?;
    globals.set("__native", api)
}

impl NativeScene {
    pub fn new(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        source: &str,
        width: u32,
        height: u32,
    ) -> Result<Self, String> {
        Self::new_with_storage(device, queue, source, width, height, None)
    }

    /// Live hosts may supply an application save directory. Ordinary bundles
    /// and replay measurements keep storage disabled by default.
    pub fn new_with_storage(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        source: &str,
        width: u32,
        height: u32,
        storage_dir: Option<std::path::PathBuf>,
    ) -> Result<Self, String> {
        Self::new_configured(
            device,
            queue,
            source,
            (width, height),
            storage_dir,
            None,
            false,
            |_| {},
        )
    }

    /// Supply optional save storage, an external host-managed asset pack, and
    /// bridge profiling in one entry point.
    pub fn new_with_host(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        source: &str,
        size: (u32, u32),
        storage_dir: Option<std::path::PathBuf>,
        asset_pack: Option<std::sync::Arc<tide3d::asset_pack::AssetPackReader>>,
        profile: bool,
    ) -> Result<Self, String> {
        Self::new_configured(
            device,
            queue,
            source,
            size,
            storage_dir,
            asset_pack,
            profile,
            |_| {},
        )
    }

    /// Opt into per-step native callback timings when installing QuickJS bindings.
    /// Passing false preserves the normal call path without per-call probes.
    pub fn new_with_bridge_profile(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        source: &str,
        width: u32,
        height: u32,
        enabled: bool,
    ) -> Result<Self, String> {
        Self::new_configured(
            device,
            queue,
            source,
            (width, height),
            None,
            None,
            enabled,
            |_| {},
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn new_configured(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        source: &str,
        (width, height): (u32, u32),
        storage_dir: Option<std::path::PathBuf>,
        asset_pack: Option<std::sync::Arc<tide3d::asset_pack::AssetPackReader>>,
        profile: bool,
        configure: impl FnOnce(&Runtime),
    ) -> Result<Self, String> {
        let start = std::time::Instant::now();
        let mut eval_start = start;
        let runtime = Runtime::new().map_err(|e| e.to_string())?;
        configure(&runtime);
        // Larger trusted local apps opt in via the generated bundle header.
        let heap_mb = if source.starts_with("/* tide3d:large-scene */") {
            1024
        } else {
            256
        };
        runtime.set_memory_limit(heap_mb * 1024 * 1024);
        // Startup creates many short-lived temporaries. Avoid repeated cycle
        // scans while the first modules are still being loaded.
        runtime.set_gc_threshold(if heap_mb > 256 { 32 << 20 } else { 8 << 20 });
        let rejected = track_rejections(&runtime);
        let context = Context::full(&runtime).map_err(|e| e.to_string())?;
        let host = Rc::new(RefCell::new(Host {
            bridge: Bridge::new(device, queue),
            passes: targets::Passes::new(device, queue),
            view: Vec::new(),
            palette: Vec::new(),
            view_revision: 0,
            uploads: 0,
            bytes: 0,
            pending: false,
            retired: Vec::new(),
            epoch: 0,
        }));
        let bridge_profile = profile
            .then(|| context.with(|ctx| bridge_profile::Profile::install(&ctx)))
            .transpose()?;
        context.with(|ctx| {
            bind(
                &ctx,
                &host,
                width,
                height,
                format!("{:?}", device.adapter_info().backend),
            )
            .catch(&ctx)
            .map_err(|e| e.to_string())?;
            // The replay clock is frozen between RAF callbacks. Expose a separate
            // monotonic CPU timer only to instrumented desktop measurements.
            if std::env::var_os("TIDE_VIEW_RECORD").is_some()
                && std::env::var("TIDE_VIEW_SURFACE_REPLAY").as_deref() == Ok("1")
            {
                ctx.globals()
                    .set(
                        "__tideMeasureNow",
                        bridge_profile::Other::from(move || start.elapsed().as_secs_f64() * 1000.),
                    )
                    .map_err(|e| e.to_string())?;
            }
            if let Some(dir) = storage_dir {
                storage::bind(&ctx, dir)
                    .catch(&ctx)
                    .map_err(|e| e.to_string())?;
            }
            if let Some(pack) = asset_pack {
                asset_pack::bind(&ctx, pack)
                    .catch(&ctx)
                    .map_err(|e| e.to_string())?;
            }
            ctx.eval::<(), _>(include_str!("host.js"))
                .catch(&ctx)
                .map_err(|e| e.to_string())?;
            eval_start = std::time::Instant::now();
            ctx.eval::<(), _>(source)
                .catch(&ctx)
                .map_err(|e| e.to_string())
        })?;
        let eval_end = std::time::Instant::now();
        drain_jobs(&runtime, &rejected)?;
        let ready = std::time::Instant::now();
        // Dispose of cycles left by staging large applications before the
        // first render. Small bundles retain the normal incremental policy.
        if heap_mb > 256 {
            runtime.run_gc();
        }
        let startup_ms = [
            eval_start - start,
            eval_end - eval_start,
            ready - eval_end,
            ready.elapsed(),
        ]
        .map(|d| d.as_secs_f64() * 1000.);
        let game = context.with(|ctx| {
            ctx.eval::<bool, _>("globalThis.__tideHost?.game === true")
                .catch(&ctx)
                .map_err(|e| e.to_string())
        })?;
        Ok(Self {
            runtime,
            context,
            host,
            rejected,
            size: (width, height),
            game,
            step_ms: 0.,
            bridge_profile,
            startup_ms,
            sample: None,
        })
    }

    fn drain(&self) -> Result<(), String> {
        drain_jobs(&self.runtime, &self.rejected)
    }

    fn call<A>(&self, name: &str, args: A) -> Result<(), String>
    where
        A: for<'js> rquickjs::function::IntoArgs<'js>,
    {
        self.context.with(|ctx| {
            ctx.globals()
                .get::<_, Function>(name)
                .and_then(|f| f.call::<_, ()>(args))
                .catch(&ctx)
                .map_err(|e| e.to_string())
        })?;
        self.drain()
    }

    /// Optional data recorded by an instrumented replay. Ordinary scenes return null.
    pub fn probe(&self) -> Result<serde_json::Value, String> {
        self.context.with(|ctx| {
            let json = ctx
                .eval::<String, _>("JSON.stringify(globalThis.__tideReplayProbe ?? null)")
                .catch(&ctx)
                .map_err(|e| e.to_string())?;
            serde_json::from_str(&json).map_err(|e| e.to_string())
        })
    }

    /// Set by the SDK when the bundle starts its own game loop.
    pub fn is_game(&self) -> bool {
        self.game
    }

    /// After draw and its microtasks, does JS need another animation frame?
    /// An idle host must still redraw on input, resize and resume.
    pub fn frame_pending(&self) -> Result<bool, String> {
        self.context.with(|ctx| {
            ctx.globals()
                .get("__framePending")
                .catch(&ctx)
                .map_err(|e| e.to_string())
        })
    }

    /// Games may opt into using Escape for their own pause and navigation.
    pub fn handles_escape(&self) -> bool {
        self.game
            && self.context.with(|ctx| {
                ctx.eval::<bool, _>("globalThis.__tideHost?.captureEscape === true")
                    .unwrap_or(false)
            })
    }

    /// Last QuickJS step (including synchronous bridge work) and primary
    /// scene draw. Offscreen passes have independent renderers.
    pub fn draw_profile(&self) -> (f64, tide3d::driven::FrameGraph) {
        (self.step_ms, self.host.borrow().bridge.frame_graph())
    }

    /// Take the latest profiled QuickJS step once. Includes microtasks and
    /// argument/result conversion inside native callbacks. JS getters called by
    /// a binding are charged to it. Nested bindings are counted only once.
    /// The remainder includes script, dispatch, GC and instrumentation overhead.
    /// Host presentation, submission and GPU work are outside this interval.
    pub fn take_bridge_profile(&mut self) -> Option<serde_json::Value> {
        self.bridge_profile.as_mut()?.take()
    }

    /// Time 120 live draw callbacks after a 30-frame warmup. These intervals
    /// include host pacing. They are neither GPU timings nor presentation fences.
    pub fn sample_frames(&mut self) {
        self.sample = Some(Vec::with_capacity(151));
    }

    fn record_frame(&mut self) {
        let Some(times) = self.sample.as_mut() else {
            return;
        };
        times.push(std::time::Instant::now());
        if times.len() < 151 {
            return;
        }
        let mut intervals: Vec<_> = times[30..]
            .windows(2)
            .map(|w| (w[1] - w[0]).as_secs_f64() * 1000.)
            .collect();
        let fps = 120000. / intervals.iter().sum::<f64>();
        intervals.sort_by(f64::total_cmp);
        eprintln!(
            "Tide3D sample {}",
            serde_json::json!({
                "frames":120,"size": self.size,"fps":fps,"p50":intervals[59],"p95":intervals[113],"p99":intervals[118]
            })
        );
        self.sample = None;
    }

    /// A physical key edge. Send DOM key codes such as KeyR and ArrowLeft.
    pub fn keyboard(&self, code: &str, pressed: bool) -> Result<(), String> {
        self.call("__keyboard", (code, pressed))
    }

    pub fn blur(&self) -> Result<(), String> {
        self.call("__blur", ())
    }

    /// Touch coordinates are relative to the full surface, with a top-left origin.
    pub fn touch(
        &self,
        id: u64,
        phase: tide3d::platform::TouchPhase,
        x: f64,
        y: f64,
    ) -> Result<(), String> {
        use tide3d::platform::TouchPhase::*;
        let phase = match phase {
            Start => "start",
            Move => "move",
            End => "end",
            Cancel => "cancel",
        };
        self.call(
            "__touch",
            (id as f64, phase, x.clamp(0., 1.), y.clamp(0., 1.)),
        )
    }

    /// Primary pointer edge in the same surface pixels as pointer_move.
    pub fn pointer_button(&self, x: f64, y: f64, down: bool) -> Result<(), String> {
        self.call("__pointerButton", (x, y, down))
    }

    pub fn pointer_cancel(&self, x: f64, y: f64) -> Result<(), String> {
        self.call("__pointerCancel", (x, y))
    }

    pub fn pointer_move(&self, x: f64, y: f64) -> Result<(), String> {
        self.call("__pointer", (x, y))
    }
    #[cfg(feature = "frame-tape")]
    pub fn pass_stats(&self) -> [u64; 5] {
        self.host.borrow().passes.pass_stats()
    }

    /// Probe work and residency of the current scene renderer.
    pub fn environment_stats(&self) -> tide3d::EnvironmentCacheStats {
        self.host.borrow().bridge.environment_stats()
    }

    /// Return and reset instance submission counters since the previous call.
    pub fn take_stream_profile(&self) -> tide3d_three::StreamProfile {
        self.host.borrow_mut().bridge.take_stream_profile()
    }

    /// The host owns the target and presentation. Call once per frame, then submit.
    pub fn draw(&mut self, frame: Frame<'_>, time_ms: f64) -> Result<Stats, String> {
        self.host.borrow_mut().passes.set_format(frame.format)?;
        if self.size != frame.size {
            self.size = frame.size;
            self.call("__resize", frame.size)?;
        }
        self.record_frame();
        if let Some(profile) = &mut self.bridge_profile {
            profile.begin();
        }
        let step = std::time::Instant::now();
        let result = self.call("__step", (time_ms,));
        self.step_ms = step.elapsed().as_secs_f64() * 1000.;
        if let Some(profile) = &mut self.bridge_profile {
            profile.finish(self.step_ms);
        }
        result?;
        let mut state = self.host.borrow_mut();
        let result = state.present(frame);
        state.finish();
        result
    }
}

impl Host {
    fn present(&mut self, frame: Frame<'_>) -> Result<Stats, String> {
        let Host {
            passes,
            bridge,
            view,
            palette,
            bytes,
            uploads,
            ..
        } = self;
        passes.flush_offscreen();
        if passes.has_presentation() {
            return passes.present(frame, std::mem::take(uploads));
        }
        if view.is_empty() {
            return Err(
                "JS did not submit a scene. Check initialization and setAnimationLoop.".into(),
            );
        }
        bridge.draw(frame, view, palette)?;
        let mut stats = Stats {
            path: bridge.path(),
            draws: bridge.draws(),
            instances: bridge.instances(),
            dispatches: bridge.dispatches(),
            instance_bytes: std::mem::take(bytes),
            uploads: std::mem::take(uploads),
        };
        passes.add_offscreen(&mut stats);
        Ok(stats)
    }
}

#[cfg(test)]
#[cfg(not(any(target_os = "ios", target_os = "android")))]
mod renderer_test;

#[cfg(test)]
mod tests {
    use super::*;
    use image_webp::{ColorType, WebPEncoder};

    #[test]
    fn native_host_frame_demand_includes_microtasks_and_input() {
        let runtime = Runtime::new().unwrap();
        let context = Context::full(&runtime).unwrap();
        let rejected = track_rejections(&runtime);
        let turn = |script: &str| {
            context.with(|ctx| ctx.eval::<(), _>(script).unwrap());
            drain_jobs(&runtime, &rejected).unwrap();
            context.with(|ctx| ctx.globals().get::<_, bool>("__framePending").unwrap())
        };
        assert!(!turn(include_str!("host.js")));
        assert!(!turn(
            "cancelAnimationFrame(requestAnimationFrame(() => {}))"
        ));
        assert!(turn(
            "let n = 0; function loop() { if (++n < 120) requestAnimationFrame(loop); }
             __tideHost.touch = () => Promise.resolve().then(() => requestAnimationFrame(loop));
             __touch(1, 'start', .2, .3)"
        ));
        for _ in 1..120 {
            assert!(turn("__step(n)"));
        }
        assert!(!turn("__step(n)"));
        assert_eq!(context.with(|ctx| ctx.eval::<i32, _>("n").unwrap()), 120);
        assert!(turn(
            "requestAnimationFrame(() => Promise.resolve().then(() => requestAnimationFrame(loop)));
             __step(120)"
        ));
        assert!(!turn("__step(121)"));
        assert!(turn(
            "addEventListener('resize', () => requestAnimationFrame(loop));
             __resize(800, 600)"
        ));
        assert!(!turn("__step(122)"));

        // The decoder polls via RAF on a live host, including otherwise
        // static scenes. Emulate one pending poll and one completion.
        assert!(turn(
            "let polls = 0, image;
             globalThis.__native = {
               render: true,
               startTextureDecode: () => 9,
               pollTextureDecode: (token, cancelled, wait) => {
                 if (token !== 9 || cancelled || wait) throw Error('invalid poll');
                 return ++polls === 2 ? 'ready' : null;
               }
             };
             __tideHost.decodeTexture([], () => false).then(result => { image = result; })"
        ));
        assert!(turn("__step(123)"));
        assert!(!turn("__step(124)"));
        assert!(context.with(|ctx| ctx.eval::<bool, _>("image === 'ready'").unwrap()));
    }

    #[test]
    fn native_host_dispatches_key_edges_blur_and_distinct_touches() {
        let runtime = Runtime::new().unwrap();
        Context::full(&runtime).unwrap().with(|ctx| {
            ctx.eval::<(), _>(include_str!("host.js")).unwrap();
            let events = ctx
                .eval::<String, _>(
                    r#"
                const calls = [];
                const key = e => {
                    e.preventDefault();
                    if (!e.repeat) calls.push(e.type + '/' + e.code);
                };
                window.addEventListener('keydown', key);
                window.addEventListener('keyup', key);
                window.addEventListener('blur', e => calls.push(e.type));
                __keyboard('ArrowRight', true);
                __keyboard('ArrowRight', false);
                __keyboard('KeyR', true);
                __blur();
                window.removeEventListener('keydown', key);
                __keyboard('Space', true);
                for (const type of ['pointerdown', 'pointermove', 'pointercancel'])
                    window.addEventListener(type, e => calls.push([e.type, e.pointerId, e.clientX].join('/')));
                __pointerButton(15, 21, true);
                __pointer(20, 19);
                __pointerCancel(20, 19);
                __resize(800, 400);
                __touch(4, 'start', 0.25, 0);
                __touch(4, 'cancel', 0.25, 0);
                __tideHost.touch = (id, phase, x, y) => calls.push([id, phase, x, y].join('/'));
                __touch(4, 'start', 0, 0.8);
                __touch(7, 'start', 1, 0.8);
                __touch(4, 'move', 0.2, 0.5);
                __touch(7, 'cancel', 1, 0.8);
                __touch(4, 'end', 0.3, 0.5);
                calls.join(' ')
            "#,
                )
                .unwrap();
            assert_eq!(
                events,
                concat!(
                    "keydown/ArrowRight keyup/ArrowRight keydown/KeyR blur ",
                    "pointerdown/1/15 pointermove/1/20 pointercancel/1/20 ",
                    "pointerdown/4/200 pointercancel/4/200 ",
                    "4/start/0/0.8 7/start/1/0.8 4/move/0.2/0.5 7/cancel/1/0.8 4/end/0.3/0.5"
                )
            );
        });
    }

    #[test]
    fn asset_bursts_drain_but_recursive_jobs_are_bounded() {
        let runtime = Runtime::new().unwrap();
        let context = Context::full(&runtime).unwrap();
        let rejected = track_rejections(&runtime);
        context.with(|ctx| {
            ctx.eval::<(), _>(
                "let n=0; const job=()=>{if(++n<9000)Promise.resolve().then(job)}; job()",
            )
            .unwrap();
        });
        drain_jobs(&runtime, &rejected).unwrap();
        assert_eq!(context.with(|ctx| ctx.eval::<i32, _>("n").unwrap()), 9000);
        context.with(|ctx| {
            ctx.eval::<(), _>(
                "let more=true; const loop=()=>{if(more)Promise.resolve().then(loop)}; loop()",
            )
            .unwrap();
        });
        assert!(
            drain_jobs(&runtime, &rejected)
                .unwrap_err()
                .contains("pending JS jobs")
        );
        context.with(|ctx| ctx.eval::<(), _>("more=false").unwrap());
        drain_jobs(&runtime, &rejected).unwrap();
    }

    #[test]
    fn only_promises_still_unhandled_after_drain_fail() {
        let runtime = Runtime::new().unwrap();
        let context = Context::full(&runtime).unwrap();
        let rejected = track_rejections(&runtime);
        let run = |source: &str| {
            context.with(|ctx| ctx.eval::<(), _>(source).unwrap());
            drain_jobs(&runtime, &rejected)
        };
        // Covers immediate .catch() on a rejected asynchronous operation.
        run("(async()=>{throw Error('immediate')})().catch(()=>{})").unwrap();
        // A microtask may attach a handler before the rejection checkpoint.
        run("const p=Promise.reject('late'); Promise.resolve().then(()=>p.catch(()=>{}))").unwrap();
        let e = run("const e=Error('shared');Promise.reject(e);Promise.reject(e).catch(()=>{})")
            .unwrap_err();
        assert!(e.contains("shared"));
        let e = run("Promise.reject('old').catch(()=>{throw Error('rethrown')})").unwrap_err();
        assert!(e.contains("rethrown"));
        run("Promise.resolve()").unwrap();
    }

    #[test]
    fn webp_textures_have_straight_rgba_bytes() {
        let runtime = Runtime::new().unwrap();
        Context::full(&runtime).unwrap().with(|ctx| {
            for (color, input, expected) in [
                (ColorType::Rgb8, &[35, 91, 16][..], [35, 91, 16, 255]),
                (
                    ColorType::Rgba8,
                    &[229, 43, 82, 191][..],
                    [229, 43, 82, 191],
                ),
            ] {
                let mut bytes = Vec::new();
                WebPEncoder::new(&mut bytes)
                    .encode(input, 1, 1, color)
                    .unwrap();
                let img =
                    decode(ctx.clone(), TypedArray::new(ctx.clone(), bytes).unwrap()).unwrap();
                assert_eq!(img.get::<_, u32>("width").unwrap(), 1);
                assert_eq!(img.get::<_, u32>("height").unwrap(), 1);
                let data: TypedArray<u8> = img.get("data").unwrap();
                let pixels: &[u8] = data.as_ref();
                assert_eq!(pixels, expected);
            }
        });
    }
}
