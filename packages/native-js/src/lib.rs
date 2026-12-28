//! QuickJS host for *trusted, packaged* three.js scenes. No browser or JS JIT.
//! Each view owns one JS runtime, a persistent scene and one GPU renderer.
#![cfg(not(target_arch = "wasm32"))]
#![forbid(unsafe_code)]

pub mod replay;

use rquickjs::{
    CatchResultExt, Context, Ctx, Exception, Function, Object, Runtime, TypedArray, function::Func,
};
use std::{cell::RefCell, rc::Rc};
use tide3d::{Frame, wgpu};
use tide3d_three::Bridge;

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
    view: Vec<f32>,
    palette: Vec<f32>,
    uploads: usize,
    bytes: usize,
    pending: bool,
}

pub struct NativeScene {
    context: Context,
    runtime: Runtime,
    host: Rc<RefCell<Host>>,
    rejected: Rc<RefCell<Option<String>>>,
    size: (u32, u32),
}

fn decode<'js>(ctx: Ctx<'js>, input: TypedArray<'js, u8>) -> rquickjs::Result<Object<'js>> {
    // TextureLoader currently accepts the first full frame of a bundled GIF.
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
    api.set("decode", Func::from(decode))?;
    api.set("adapterName", adapter)?;
    let state = host.clone();
    api.set(
        "upload",
        Func::from(
            move |ctx: Ctx,
                  id: u32,
                  vertices: TypedArray<f32>,
                  indices: TypedArray<u32>,
                  w: u32,
                  h: u32,
                  image: TypedArray<u8>| {
                let mut host = state.borrow_mut();
                let ix: &[u32] = indices.as_ref();
                let rgba: &[u8] = image.as_ref();
                host.bridge
                    .upload(id, vertices.as_ref(), ix.to_vec(), w, h, rgba.to_vec())
                    .map_err(|e| Exception::throw_message(&ctx, &e))?;
                host.uploads += 1;
                Ok::<_, rquickjs::Error>(())
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "sync",
        Func::from(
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
        "remove",
        Func::from(move |id: u32| state.borrow_mut().bridge.remove(id)),
    )?;
    let state = host.clone();
    api.set(
        "render",
        Func::from(
            move |ctx: Ctx, view: TypedArray<f32>, palette: TypedArray<f32>| {
                let mut host = state.borrow_mut();
                if host.pending {
                    return Err(Exception::throw_message(
                        &ctx,
                        "Only one render per native frame is supported",
                    ));
                }
                host.view.clear();
                host.palette.clear();
                host.view.extend_from_slice(view.as_ref());
                host.palette.extend_from_slice(palette.as_ref());
                host.pending = true;
                Ok(true)
            },
        ),
    )?;
    let state = host.clone();
    api.set("path", Func::from(move || state.borrow().bridge.path()))?;
    let state = host.clone();
    api.set("draws", Func::from(move || state.borrow().bridge.draws()))?;
    let state = host.clone();
    api.set(
        "instances",
        Func::from(move || state.borrow().bridge.instances()),
    )?;
    let state = host.clone();
    api.set(
        "dispatches",
        Func::from(move || state.borrow().bridge.dispatches()),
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
        let runtime = Runtime::new().map_err(|e| e.to_string())?;
        runtime.set_memory_limit(256 * 1024 * 1024);
        let rejected = Rc::new(RefCell::new(None));
        let failure = rejected.clone();
        runtime.set_host_promise_rejection_tracker(Some(Box::new(
            move |_ctx, _, reason, handled| {
                if !handled {
                    let message = reason
                        .as_exception()
                        .map(|e| e.to_string())
                        .unwrap_or_else(|| format!("{reason:?}"));
                    *failure.borrow_mut() = Some(message);
                }
            },
        )));
        let context = Context::full(&runtime).map_err(|e| e.to_string())?;
        let host = Rc::new(RefCell::new(Host {
            bridge: Bridge::new(device, queue),
            view: Vec::new(),
            palette: Vec::new(),
            uploads: 0,
            bytes: 0,
            pending: false,
        }));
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
            ctx.eval::<(), _>(include_str!("host.js"))
                .catch(&ctx)
                .map_err(|e| e.to_string())?;
            ctx.eval::<(), _>(source)
                .catch(&ctx)
                .map_err(|e| e.to_string())
        })?;
        let scene = Self {
            runtime,
            context,
            host,
            rejected,
            size: (width, height),
        };
        scene.drain()?;
        Ok(scene)
    }

    fn drain(&self) -> Result<(), String> {
        for _ in 0..4096 {
            if !self
                .runtime
                .execute_pending_job()
                .map_err(|e| e.to_string())?
            {
                return self.rejected.borrow_mut().take().map_or(Ok(()), Err);
            }
        }
        Err("Excessive pending JS jobs".into())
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

    pub fn pointer_move(&self, x: f64, y: f64) -> Result<(), String> {
        self.call("__pointer", (x, y))
    }
    /// The host owns the target and presentation. Call once per frame, then submit.
    pub fn draw(&mut self, frame: Frame<'_>, time_ms: f64) -> Result<Stats, String> {
        if self.size != frame.size {
            self.size = frame.size;
            self.call("__resize", frame.size)?;
        }
        self.call("__step", (time_ms,))?;
        let mut state = self.host.borrow_mut();
        let Host {
            bridge,
            view,
            palette,
            bytes,
            uploads,
            pending,
        } = &mut *state;
        if view.is_empty() {
            return Err(
                "JS did not submit a scene. Check initialization and setAnimationLoop.".into(),
            );
        }
        *pending = false;
        bridge.draw(frame, view, palette)?;
        Ok(Stats {
            path: bridge.path(),
            draws: bridge.draws(),
            instances: bridge.instances(),
            dispatches: bridge.dispatches(),
            instance_bytes: std::mem::take(bytes),
            uploads: std::mem::take(uploads),
        })
    }
}
