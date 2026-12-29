//! Optional Native Shell adapter for trusted game bundles.
//!
//! NSH owns the device, target, command encoder, submission and UI. QuickJS
//! is thread-affine. By default a bounded worker borrows the encoder. Trusted
//! bundles can opt into encoding directly on the surface thread instead.
use crate::{NativeScene, Stats};
use nsh_gpu::{GpuContext, GpuFrame, GpuRenderer, wgpu as gpu};
use rquickjs::{CatchResultExt, function::Func};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::VecDeque,
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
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
    output: Output,
}
struct Breakdown {
    simulation_ms: f64,
    streams: tide3d_three::StreamProfile,
    planar_dispatches: u32,
    planar_classified: usize,
    view_bytes: usize,
}
struct Output {
    phases: Breakdown,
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
                let mut game = Session::default();
                let mut draw = |mut request: Request| -> Result<Encoded, String> {
                    let output = game.draw(
                        source,
                        tide3d::Frame {
                            device: &device,
                            queue: &queue,
                            target: &request.target,
                            encoder: &mut request.encoder,
                            size: request.size,
                            format: request.format,
                        },
                        request.input,
                        request.ms,
                        |runtime| interrupt_when_cancelled(runtime, cancelled.clone()),
                    )?;
                    Ok(Encoded {
                        encoder: request.encoder,
                        output,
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
        ms: f64,
    ) -> Result<Output, String> {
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
        Ok(reply.output)
    }
}

#[derive(Default)]
struct Session {
    scene: Option<NativeScene>,
    event: Rc<RefCell<Option<String>>>,
}
impl Session {
    fn draw(
        &mut self,
        source: &str,
        frame: tide3d::Frame<'_>,
        input: Option<Value>,
        ms: f64,
        configure: impl FnOnce(&rquickjs::Runtime),
    ) -> Result<Output, String> {
        let mut startup_ms = None;
        if self.scene.is_none() {
            let (w, h) = frame.size;
            let scene = NativeScene::new_configured(
                frame.device,
                frame.queue,
                source,
                w,
                h,
                None,
                configure,
            )?;
            let to_ui = self.event.clone();
            scene.context.with(|ctx| {
                if std::env::var("TIDE_RETAINED_V30").as_deref() == Ok("1") {
                    ctx.globals()
                        .set("__tideRetainedV30", true)
                        .catch(&ctx)
                        .map_err(|e| e.to_string())?;
                }
                if std::env::var("TIDE_RETAINED_SCAN").as_deref() == Ok("1") {
                    ctx.globals()
                        .set("__tideRetainedScan", true)
                        .catch(&ctx)
                        .map_err(|e| e.to_string())?;
                }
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
            self.scene = Some(scene);
        }
        let scene = self.scene.as_mut().unwrap();
        if let Some(input) = input {
            scene.call("__tideViewInput", (input.to_string(),))?;
        }
        let (result, simulation_ms) = crate::phases::sample(|| scene.draw(frame, ms));
        let stats = result?;
        let phases = {
            let mut state = scene.host.borrow_mut();
            Breakdown {
                simulation_ms,
                streams: state.bridge.take_stream_profile(),
                planar_dispatches: state.bridge.planar_dispatches(),
                planar_classified: state.bridge.planar_classified(),
                view_bytes: state.bridge.view_bytes(),
            }
        };
        let event = self
            .event
            .borrow_mut()
            .take()
            .map(|s| serde_json::from_str(&s))
            .transpose()
            .map_err(|e| e.to_string())?;
        Ok(Output {
            phases,
            event,
            startup_ms,
            step_ms: scene.step_ms,
            stats,
        })
    }
}

// GpuRenderer is Send, QuickJS is not. Keep only a revocable key in the
// renderer. Each VM stays on the thread of its first draw, even on drop.
struct LocalSession {
    key: std::sync::Weak<()>,
    game: Session,
    since: Rc<Cell<Instant>>,
}
thread_local! {
    static GAMES: RefCell<Vec<LocalSession>> = const { RefCell::new(Vec::new()) };
}

#[derive(Default)]
struct Local {
    key: Arc<()>,
    owner: Option<std::thread::ThreadId>,
}
impl Local {
    fn with_session<T>(
        &mut self,
        draw: impl FnOnce(&mut LocalSession) -> Result<T, String>,
    ) -> Result<T, String> {
        let thread = std::thread::current().id();
        let first = self.owner.is_none();
        if *self.owner.get_or_insert(thread) != thread {
            return Err("GameView changed render threads without preparing".into());
        }
        let key = Arc::downgrade(&self.key);
        GAMES.with(|games| {
            let mut games = games
                .try_borrow_mut()
                .map_err(|_| "Nested GameView render")?;
            games.retain(|g| g.key.strong_count() > 0);
            if first {
                games.push(LocalSession {
                    key: key.clone(),
                    game: Session::default(),
                    since: Rc::new(Cell::new(Instant::now())),
                });
            }
            let session = games
                .iter_mut()
                .find(|g| g.key.ptr_eq(&key))
                .ok_or("Lost GameView session")?;
            draw(session)
        })
    }
}
impl Drop for Local {
    fn drop(&mut self) {
        let key = Arc::downgrade(&self.key);
        // A drop elsewhere just revokes the key. Its VM is collected at the
        // next local draw or when the owning surface thread exits.
        let _ = GAMES.try_with(|games| {
            if let Ok(mut games) = games.try_borrow_mut() {
                games.retain(|g| !g.key.ptr_eq(&key));
            }
        });
    }
}

enum Runner {
    Worker(Worker),
    Local(Local),
}
impl Runner {
    fn encode(
        &mut self,
        frame: &mut GpuFrame<'_>,
        input: Option<Value>,
        ms: f64,
        source: &str,
        timeout: Duration,
    ) -> Result<Output, String> {
        match self {
            Self::Worker(worker) => worker.encode(frame, input, ms),
            Self::Local(local) => local.with_session(|session| {
                session.since.set(Instant::now());
                let device = frame.device().clone();
                let queue = frame.queue().clone();
                let target = frame.target().clone();
                session.game.draw(
                    source,
                    tide3d::Frame {
                        device: &device,
                        queue: &queue,
                        target: &target,
                        size: (frame.width(), frame.height()),
                        format: frame.format(),
                        encoder: frame.encoder(),
                    },
                    input,
                    ms,
                    |runtime| {
                        let since = session.since.clone();
                        runtime.set_interrupt_handler(Some(Box::new(move || {
                            since.get().elapsed() >= timeout
                        })));
                    },
                )
            }),
        }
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

#[derive(Default)]
struct Window {
    cpu: VecDeque<[u64; 2]>,
    timings: VecDeque<[f64; 5]>,
    stream_bytes: VecDeque<usize>,
    paths: VecDeque<[usize; 10]>,
    view_bytes: VecDeque<usize>,
    completions: VecDeque<Arc<AtomicU64>>,
    frames: usize,
}
impl Window {
    fn record(
        &mut self,
        frame: &mut GpuFrame<'_>,
        cpu: [f64; 2],
        s: &Stats,
        phases: Breakdown,
        publish: bool,
    ) {
        self.frames += 1;
        if self.cpu.len() == 100 {
            self.cpu.pop_front();
            self.timings.pop_front();
            self.stream_bytes.pop_front();
            self.paths.pop_front();
            self.view_bytes.pop_front();
        }
        // These disjoint wall-clock spans sum to encoding time. They
        // include waits on other CPU threads. GPU completion is separate.
        let streams = phases.streams;
        self.stream_bytes.push_back(streams.bytes);
        self.paths.push_back([
            streams.full_batches,
            streams.delta_batches,
            streams.motion_batches,
            streams.fused_batches,
            streams.probing_batches,
            streams.parallel_batches,
            streams.kernel_dispatches,
            streams.kernel_seed_bytes,
            streams.kernel_control_bytes,
            streams.kernel_report_bytes,
        ]);
        self.view_bytes.push_back(phases.view_bytes);
        self.timings.push_back([
            phases.simulation_ms,
            streams.extract_ms,
            streams.upload_ms,
            cpu[0] - phases.simulation_ms - streams.extract_ms - streams.upload_ms,
            cpu[1] - cpu[0],
        ]);
        self.cpu.push_back(cpu.map(|v| (v * 1000.).round() as u64));
        // No render-thread waits or GPU readbacks. Includes submit, queue
        // backlog and callback scheduling, not a hardware timestamp.
        if self.frames % 10 == 1 {
            if self.completions.len() == 10 {
                self.completions.pop_front();
            }
            let elapsed = Arc::new(AtomicU64::new(0));
            self.completions.push_back(elapsed.clone());
            let start = Instant::now();
            frame.on_gpu_done(move || {
                elapsed.store(start.elapsed().as_micros() as u64, Ordering::Relaxed)
            });
        }
        if publish && self.cpu.len() == 100 {
            let done: Vec<_> = self
                .completions
                .iter()
                .map(|t| t.load(Ordering::Relaxed))
                .filter(|&t| t > 0)
                .collect();
            let avg = |i: usize| {
                self.timings.iter().map(|t| t[i]).sum::<f64>() / self.timings.len() as f64
            };
            let batches = |i: usize| self.paths.iter().map(|p| p[i]).sum::<usize>();
            frame.emit(
                "profile",
                json!({"cpuUs":self.cpu,"completionUs":done,
                "meanMs":{"simulate":avg(0),"extract":avg(1),"streamUpload":avg(2),
                    "otherStep":avg(3),"outsideStep":avg(4)},
                "planarDispatches":phases.planar_dispatches,"planarClassified":phases.planar_classified,
                "batches":{"full":batches(0),"delta":batches(1),"motion":batches(2),
                    "fused":batches(3),"probing":batches(4),"parallel":batches(5)},
                "streamBytesPerFrame":self.stream_bytes,"viewBytesTotal":self.view_bytes.iter().sum::<usize>(),
                "kernel":{"instances":streams.kernel_instances,"dispatches":batches(6),
                  "seedBytes":batches(7),"controlBytes":batches(8),"reportBytes":batches(9)},
                "planarInstances":streams.planar_instances,"denseInstances":streams.dense_instances,"streamBytes":streams.bytes,
                "path":s.path,"draws":s.draws,"instances":s.instances,
                "dispatches":s.dispatches,"instanceBytes":s.instance_bytes}),
            );
        }
    }
}

/// Mount using `gpu_view().renderer(|| GameView::new(include_str!("game.js")))`.
/// The optional `input` prop is a latest-value JSON snapshot. The bundle
/// receives it in `__tideViewInput(json)` and may publish one state change
/// per draw through `__tideViewPost(json)`. Set `paused` to park the frame
/// clock. Dropping the view retires its session.
pub struct GameView {
    source: &'static str,
    worker: Option<Runner>,
    local: bool,
    rolling: Option<Window>,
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
            local: false,
            rolling: None,
            clock: ViewClock::default(),
            dirty: true,
            input: None,
            error: None,
            profile: None,
            timeout: Duration::from_secs(10),
        }
    }
    /// Skip the worker hand-off on a stable NSH render thread. Trusted
    /// bundles only. The timeout here interrupts JS cooperatively, but
    /// a blocking native call can stall the entire surface thread.
    pub fn on_render_thread(mut self) -> Self {
        self.local = true;
        self
    }
    /// Emit the last 100 CPU samples and sampled queue completion latency
    /// on a state notification. Use with sparse notifications in profiling runs.
    pub fn profile_on_state(mut self) -> Self {
        self.rolling = Some(Window::default());
        self.profile = None;
        self
    }
    /// Bound each worker wait on the shared render thread, including initial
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
        self.rolling = None;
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
        if let Some(window) = &mut self.rolling {
            *window = Window::default();
        }
        if self.local {
            self.worker = Some(Runner::Local(Local::default()));
            return;
        }
        self.worker = match Worker::new(cx, self.source, self.timeout) {
            Ok(w) => Some(Runner::Worker(w)),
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
            let start = (self.profile.is_some() || self.rolling.is_some()).then(Instant::now);
            let input = if std::mem::take(&mut self.dirty) {
                self.input.clone()
            } else {
                None
            };
            let ms = self.clock.sample(frame.time());
            match worker.encode(frame, input, ms, self.source, self.timeout) {
                Ok(Output {
                    phases,
                    stats: s,
                    step_ms: step,
                    startup_ms,
                    event,
                }) => {
                    if let Some(start) = start {
                        let encode = start.elapsed().as_secs_f64() * 1000.;
                        if let Some(phases) = startup_ms {
                            frame.emit("startup", json!({"initMs":phases,"firstStepMs":step}));
                        }
                        if let Some(window) = &mut self.rolling {
                            window.record(frame, [step, encode], &s, phases, event.is_some());
                        }
                    }
                    if let Some(value) = event {
                        frame.emit("state", value);
                    }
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

#[test]
fn local_views_are_isolated_and_cannot_migrate_a_vm() {
    let mut a = Local::default();
    let mut b = Local::default();
    a.with_session(|s| {
        s.game.event.replace(Some("a".into()));
        Ok(())
    })
    .unwrap();
    b.with_session(|s| {
        assert!(s.game.event.borrow().is_none());
        Ok(())
    })
    .unwrap();
    let mut a = std::thread::spawn(move || {
        assert!(a.with_session(|_| Ok(())).is_err());
        a
    })
    .join()
    .unwrap();
    a.with_session(|s| {
        assert_eq!(s.game.event.borrow().as_deref(), Some("a"));
        Ok(())
    })
    .unwrap();
    drop(a);
    drop(b);
    GAMES.with(|games| assert!(games.borrow().is_empty()));
}
