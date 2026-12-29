//! Optional Native Shell adapter for trusted game bundles.
//!
//! NSH owns the device, target, command encoder, submission and UI. QuickJS
//! is thread-affine. Transfer the encoder to its owner and back, never the
//! JS context. Only the surface render thread waits for encoding. The UI
//! doesn't wait, no pixel readback or intermediate presentation is needed.
use crate::{NativeScene, Stats};
use nsh_gpu::{GpuContext, GpuFrame, GpuRenderer, wgpu as gpu};
use rquickjs::{CatchResultExt, function::Func};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, SyncSender},
    },
    time::{Duration, Instant},
};

struct Request {
    size: (u32, u32),
    format: gpu::TextureFormat,
    target: gpu::TextureView,
    encoder: gpu::CommandEncoder,
    ms: f64,
    input: Option<Value>,
}
struct Encoded {
    encoder: gpu::CommandEncoder,
    event: Option<Value>,
    step_ms: f64,
    startup_ms: Option<[f64; 4]>,
    stats: Stats,
}
struct Worker {
    send: SyncSender<Request>,
    recv: Receiver<Result<Encoded, String>>,
    spare: Option<gpu::CommandEncoder>,
    abort: Arc<AtomicBool>,
    timeout: Duration,
}

impl Worker {
    fn new(cx: &GpuContext<'_>, source: &'static str, timeout: Duration) -> Result<Self, String> {
        let (send, requests) = mpsc::sync_channel::<Request>(1);
        let (replies, recv) = mpsc::sync_channel(1);
        let abort = Arc::new(AtomicBool::new(false));
        let cancelled = abort.clone();
        let device = cx.device().clone();
        let queue = cx.queue().clone();
        std::thread::Builder::new()
            .name("tide-game".into())
            .spawn(move || {
                let mut game = None;
                let event = Rc::new(RefCell::new(None));
                let mut draw = |mut request: Request| -> Result<Encoded, String> {
                    let mut startup_ms = None;
                    if game.is_none() {
                        let (w, h) = request.size;
                        let scene = NativeScene::new_configured(
                            &device,
                            &queue,
                            source,
                            w,
                            h,
                            None,
                            |runtime| interrupt_when_cancelled(runtime, cancelled.clone()),
                        )?;
                        let to_ui = event.clone();
                        scene.context.with(|ctx| {
                            ctx.globals()
                                .set(
                                    "__tideViewPost",
                                    Func::from(move |raw: String| {
                                        *to_ui.borrow_mut() = Some(raw);
                                    }),
                                )
                                .catch(&ctx)
                                .map_err(|e| e.to_string())
                        })?;
                        startup_ms = Some(scene.startup_ms);
                        game = Some(scene);
                    }
                    let scene = game.as_mut().unwrap();
                    if let Some(input) = request.input {
                        scene.call("__tideViewInput", (input.to_string(),))?;
                    }
                    let stats = scene.draw(
                        tide3d::Frame {
                            device: &device,
                            queue: &queue,
                            target: &request.target,
                            encoder: &mut request.encoder,
                            size: request.size,
                            format: request.format,
                        },
                        request.ms,
                    )?;
                    let event = event
                        .borrow_mut()
                        .take()
                        .map(|s| serde_json::from_str(&s))
                        .transpose()
                        .map_err(|e| e.to_string())?;
                    Ok(Encoded {
                        encoder: request.encoder,
                        event,
                        startup_ms,
                        step_ms: scene.step_ms,
                        stats,
                    })
                };
                for req in requests {
                    let result = draw(req);
                    let failed = result.is_err();
                    if replies.send(result).is_err() || failed {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        // GpuFrame lends a mutable reference. Keep the vacant slot's
        // replacement unsubmitted and reuse it for every exchange.
        let spare = Some(cx.device().create_command_encoder(&Default::default()));
        Ok(Self {
            send,
            recv,
            spare,
            abort,
            timeout,
        })
    }

    fn encode(
        &mut self,
        frame: &mut GpuFrame<'_>,
        input: Option<Value>,
        profile: bool,
        ms: f64,
    ) -> Result<(Stats, f64), String> {
        let spare = self.spare.take().ok_or("Unavailable game encoder")?;
        let req = Request {
            size: (frame.width(), frame.height()),
            format: frame.format(),
            target: frame.target().clone(),
            ms,
            input,
            encoder: std::mem::replace(frame.encoder(), spare),
        };
        self.send.send(req).map_err(|_| "Game worker exited")?;
        // On timeout the caller drops this worker. Only the spare can be
        // submitted. The abandoned encoder will never reach the queue.
        let reply = self.recv.recv_timeout(self.timeout).map_err(|e| match e {
            RecvTimeoutError::Timeout => {
                self.abort.store(true, Ordering::Release);
                "Game initialization or draw timed out"
            }
            RecvTimeoutError::Disconnected => "Game worker exited",
        })??;
        self.spare = Some(std::mem::replace(frame.encoder(), reply.encoder));
        if profile && let Some(phases) = reply.startup_ms {
            frame.emit(
                "startup",
                json!({"initMs":phases,"firstStepMs":reply.step_ms}),
            );
        }
        if let Some(event) = reply.event {
            frame.emit("state", event);
        }
        Ok((reply.stats, reply.step_ms))
    }
}

fn interrupt_when_cancelled(runtime: &rquickjs::Runtime, abort: Arc<AtomicBool>) {
    runtime.set_interrupt_handler(Some(Box::new(move || abort.load(Ordering::Acquire))));
}

// A prop can still trigger rendering while paused. Give the game a
// continuous local timeline across those draws and the first resumed frame.
#[derive(Default)]
struct ViewClock {
    last: Option<Duration>,
    elapsed: Duration,
    paused: bool,
}
impl ViewClock {
    fn pause(&mut self, paused: bool) {
        if paused != self.paused {
            self.last = None;
            self.paused = paused;
        }
    }
    fn sample(&mut self, now: Duration) -> f64 {
        if !self.paused
            && let Some(last) = self.last.replace(now)
        {
            self.elapsed += now.saturating_sub(last);
        }
        self.elapsed.as_secs_f64() * 1000.
    }
}

/// Mount using `gpu_view().renderer(|| GameView::new(include_str!("game.js")))`.
/// The optional `input` prop is a latest-value JSON snapshot. The bundle
/// receives it in `__tideViewInput(json)` and may publish one state change
/// per draw through `__tideViewPost(json)`. Set `paused` to park the frame
/// clock. Dropping the view closes the channel and retires the JS context.
pub struct GameView {
    source: &'static str,
    worker: Option<Worker>,
    clock: ViewClock,
    dirty: bool,
    input: Option<Value>,
    error: Option<String>,
    profile: Option<Vec<[f64; 2]>>,
    timeout: Duration,
}
impl GameView {
    pub fn new(source: &'static str) -> Self {
        Self {
            source,
            worker: None,
            clock: ViewClock::default(),
            dirty: true,
            input: None,
            error: None,
            profile: None,
            timeout: Duration::from_secs(10),
        }
    }
    /// Bound each wait on the shared render thread, including initial
    /// evaluation (default 10 s). A timeout retires the view. The interrupt
    /// is cooperative and cannot stop a blocking native function.
    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }
    /// Emit one `profile` event for 100 frames after 20 warm-up frames.
    /// CPU milliseconds for JS step (including bindings) and total encoding
    /// (including the step and thread handoff). Neither is GPU completion.
    pub fn profile_once(mut self) -> Self {
        self.profile = Some(Vec::with_capacity(120));
        self
    }
}
impl GpuRenderer for GameView {
    fn prepare(&mut self, cx: &GpuContext<'_>) {
        self.clock.last = None;
        self.clock.elapsed = Duration::ZERO;
        self.dirty = true;
        self.error = None;
        if let Some(samples) = &mut self.profile {
            samples.clear();
        }
        self.worker = match Worker::new(cx, self.source, self.timeout) {
            Ok(w) => Some(w),
            Err(e) => {
                self.error = Some(e);
                None
            }
        };
    }
    fn set_prop(&mut self, name: &str, value: Option<&Value>) {
        match name {
            "input" => {
                self.input = Some(value.cloned().unwrap_or(Value::Null));
                self.dirty = true;
            }
            "paused" => self
                .clock
                .pause(value.and_then(Value::as_bool).unwrap_or(false)),
            _ => (),
        }
    }
    fn animating(&self) -> bool {
        self.worker.is_some() && !self.clock.paused
    }
    fn render(&mut self, frame: &mut GpuFrame<'_>) {
        if let Some(worker) = &mut self.worker {
            let start = self.profile.as_ref().map(|_| Instant::now());
            let input = if std::mem::take(&mut self.dirty) {
                self.input.clone()
            } else {
                None
            };
            let ms = self.clock.sample(frame.time());
            match worker.encode(frame, input, self.profile.is_some(), ms) {
                Ok((s, step)) => {
                    if let (Some(samples), Some(start)) = (&mut self.profile, start) {
                        samples.push([step, start.elapsed().as_secs_f64() * 1000.]);
                        if samples.len() == 120 {
                            frame.emit(
                                "profile",
                                json!({
                                    "cpuMs": &samples[20..],
                                    "path": s.path, "draws": s.draws,
                                    "instances": s.instances, "dispatches": s.dispatches,
                                    "instanceBytes": s.instance_bytes
                                }),
                            );
                            self.profile = None;
                        }
                    }
                    return;
                }
                Err(e) => {
                    self.error = Some(e);
                    self.worker = None;
                }
            }
        }
        if let Some(e) = self.error.take() {
            frame.emit("error", Value::String(e));
        }
        let dst = frame.target().clone();
        let _pass = frame
            .encoder()
            .begin_render_pass(&gpu::RenderPassDescriptor {
                label: Some("Game startup failure"),
                color_attachments: &[Some(gpu::RenderPassColorAttachment {
                    view: &dst,
                    depth_slice: None,
                    resolve_target: None,
                    ops: gpu::Operations {
                        load: gpu::LoadOp::Clear(gpu::Color::BLACK),
                        store: gpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
    }
}

#[test]
fn prop_refresh_and_resume_do_not_advance_game_time() {
    let mut clock = ViewClock::default();
    let at = Duration::from_millis;
    assert_eq!(clock.sample(at(1234)), 0.);
    assert_eq!(clock.sample(at(1254)), 20.);
    clock.pause(true);
    assert_eq!(clock.sample(at(1400)), 20.);
    assert_eq!(clock.sample(at(8400)), 20.);
    clock.pause(false);
    assert_eq!(clock.sample(at(9999)), 20.);
    clock.pause(false);
    assert_eq!(clock.sample(at(10019)), 40.);
}

#[test]
fn cancelled_game_interrupts_script_execution() {
    let runtime = rquickjs::Runtime::new().unwrap();
    let abort = Arc::new(AtomicBool::new(false));
    interrupt_when_cancelled(&runtime, abort.clone());
    let context = rquickjs::Context::full(&runtime).unwrap();
    context.with(|ctx| {
        assert_eq!(ctx.eval::<i32, _>("6*7").unwrap(), 42);
        abort.store(true, Ordering::Release);
        assert!(ctx.eval::<(), _>("for(let i=0;i<10000000;i++){}").is_err());
    });
}
