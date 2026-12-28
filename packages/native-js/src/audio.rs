//! The JS boundary transfers four bounded parameters per effect. The audio
//! worker owns the device, synthesizes clips and mixes without GPU/UI waits.
use rquickjs::{Object, function::Func};

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
mod layers;

pub(crate) fn bind<'js>(api: &Object<'js>) -> rquickjs::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
    {
        use rquickjs::{Ctx, TypedArray};
        use std::{
            cell::RefCell,
            rc::Rc,
            sync::{Arc, atomic::Ordering::Relaxed},
        };
        let stats = Arc::new(worker::Meter::default());
        let output = Rc::new(RefCell::new(None::<worker::Output>));
        let sender = output.clone();
        let meter = stats.clone();
        api.set(
            "playSound",
            Func::from(move |from: f32, to: f32, seconds: f32, volume: f32| {
                let cue = worker::Cue(from, to, seconds, volume);
                if !cue.valid() {
                    return false;
                }
                worker::send(&mut sender.borrow_mut(), &meter, Some(cue), None)
            }),
        )?;
        let sender = output.clone();
        let meter = stats.clone();
        api.set(
            "sustainSounds",
            Func::from(move |packet: TypedArray<'_, f32>| {
                if packet.as_bytes().is_none() {
                    return false;
                }
                let Some(layers) = layers::decode(packet.as_ref()) else {
                    return false;
                };
                worker::send(&mut sender.borrow_mut(), &meter, None, Some(layers))
            }),
        )?;
        let current = output.clone();
        fn snapshot<'js>(
            ctx: Ctx<'js>,
            meter: &worker::Meter,
            running: bool,
        ) -> rquickjs::Result<Object<'js>> {
            let status = Object::new(ctx)?;
            status.set("running", running)?;
            status.set("writtenFrames", meter.written.load(Relaxed) as f64)?;
            status.set("nonSilentFrames", meter.signal.load(Relaxed) as f64)?;
            status.set("failures", meter.failures.load(Relaxed))?;
            Ok(status)
        }
        api.set(
            "soundStatus",
            Func::from(move |ctx: Ctx<'js>| {
                let running = current
                    .borrow()
                    .as_ref()
                    .is_some_and(|o| o.running.load(Relaxed));
                snapshot(ctx, &stats, running)
            }),
        )?;
        api.set(
            "stopSounds",
            Func::from(move || *output.borrow_mut() = None),
        )?;
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
    {
        api.set(
            "playSound",
            Func::from(|_: f32, _: f32, _: f32, _: f32| false),
        )?;
        api.set("stopSounds", Func::from(|| {}))?;
    }
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
mod worker {
    use super::layers::{Bank, Layer};
    use std::{
        f32::consts::TAU,
        sync::{
            Arc, Mutex,
            atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering::Relaxed},
            mpsc::{Receiver, SyncSender, TryRecvError, TrySendError, sync_channel},
        },
        thread,
        time::{Duration, Instant},
    };
    use tide3d::{
        Vec3,
        gameplay::{SoundEvents, SoundMixer},
    };

    const RATE: u32 = 48_000;
    #[derive(Default)]
    pub(super) struct Meter {
        pub written: AtomicU64,
        pub signal: AtomicU64,
        pub failures: AtomicU32,
        retry: Mutex<Option<Instant>>,
    }
    type Pending = Arc<Mutex<Option<Vec<Layer>>>>;
    pub(super) struct Output {
        tx: SyncSender<Option<Cue>>,
        layers: Pending,
        pub running: Arc<AtomicBool>,
    }

    pub(super) struct Cue(pub f32, pub f32, pub f32, pub f32);

    impl Cue {
        pub(super) fn valid(&self) -> bool {
            (20.0..=16_000.0).contains(&self.0)
                && (20.0..=16_000.0).contains(&self.1)
                && (0.01..=2.0).contains(&self.2)
                && (0.0..=1.0).contains(&self.3)
        }

        fn enqueue(self, mixer: &mut SoundMixer<()>) {
            let Cue(from, to, duration, volume) = self;
            let frames = (duration * RATE as f32).round() as usize;
            let slope = (to - from) / duration;
            let samples: Vec<_> = (0..frames)
                .map(|n| {
                    let t = n as f32 / RATE as f32;
                    let envelope = (t / 0.004).min((duration - t) / (duration - 0.004));
                    volume * envelope * (TAU * t * (from + 0.5 * t * slope)).sin()
                })
                .collect();
            // Existing voices retain their own PCM. Keep only the latest clip
            // in the registry. Tick zero plays at the current mixer cursor.
            if mixer.register((), samples).is_ok() {
                let mut events = SoundEvents::default();
                events.emit((), Vec3::ZERO, 0);
                mixer.enqueue(&mut events, Vec3::ZERO);
            }
        }
    }

    // Coalesce parameter updates instead of queuing stale audio behind
    // gameplay. None wakes the worker; a full queue is already awake.
    pub(super) fn send(
        output: &mut Option<Output>,
        meter: &Arc<Meter>,
        cue: Option<Cue>,
        layers: Option<Vec<Layer>>,
    ) -> bool {
        if output.is_none() {
            if layers.as_ref().is_some_and(Vec::is_empty) {
                return true;
            }
            // An unplugged device must not spawn a thread on every frame.
            if meter
                .retry
                .lock()
                .unwrap()
                .is_some_and(|t| t > Instant::now())
            {
                return false;
            }
            *output = start(meter.clone());
        }
        let Some(out) = output.as_ref() else {
            return false;
        };
        if let Some(values) = layers {
            *out.layers.lock().unwrap() = Some(values);
        }
        match out.tx.try_send(cue) {
            Ok(()) => true,
            Err(TrySendError::Full(msg)) => msg.is_none(),
            Err(TrySendError::Disconnected(_)) => {
                *output = None;
                false
            }
        }
    }

    fn start(meter: Arc<Meter>) -> Option<Output> {
        let (tx, rx) = sync_channel(16);
        let running = Arc::new(AtomicBool::new(false));
        let layers = Pending::default();
        let out = Output {
            tx,
            running: running.clone(),
            layers: layers.clone(),
        };
        thread::Builder::new()
            .name("tide-sfx".to_owned())
            .spawn(move || {
                if !run(rx, layers, &meter, &running) {
                    *meter.retry.lock().unwrap() = Some(Instant::now() + Duration::from_secs(2));
                    meter.failures.fetch_add(1, Relaxed);
                    eprintln!("Tide3D audio output unavailable or interrupted");
                }
                running.store(false, Relaxed);
            })
            .ok()?;
        Some(out)
    }

    fn run(
        rx: Receiver<Option<Cue>>,
        layers: Pending,
        meter: &Meter,
        running: &AtomicBool,
    ) -> bool {
        while let Ok(cue) = rx.recv() {
            let Some(mut device) = tide3d_audio_device::Output::open() else {
                return false;
            };
            let mut mixer = SoundMixer::new(RATE, 8);
            let mut sustained = Bank::default();
            if let Some(cue) = cue {
                cue.enqueue(&mut mixer);
            }
            let mut block = [[0.0; 2]; 480];
            let mut silent = 0;
            let mut blocks = 0u64;
            // Keep the device warm for half a second after a burst. This also
            // lets queued PCM drain before closing on idle. Drop cancels early.
            while silent < 50 {
                for _ in 0..16 {
                    match rx.try_recv() {
                        Ok(Some(cue)) => cue.enqueue(&mut mixer),
                        Ok(None) => (),
                        Err(TryRecvError::Empty) => break,
                        Err(TryRecvError::Disconnected) => return true,
                    }
                }
                if let Some(next) = layers.lock().unwrap().take() {
                    sustained.set(&next);
                }
                let voices = mixer.mix(&mut block);
                let active = sustained.mix(&mut block);
                silent = if voices == 0 && !active {
                    silent + 1
                } else {
                    0
                };
                if !device.write(&block) {
                    return false;
                }
                blocks += 1;
                if blocks == 2 {
                    running.store(true, Relaxed);
                }
                let signal = block
                    .iter()
                    .filter(|[l, r]| l.abs().max(r.abs()) > 1e-5)
                    .count();
                meter.signal.fetch_add(signal as u64, Relaxed);
                meter.written.fetch_add(block.len() as u64, Relaxed);
            }
            running.store(false, Relaxed);
        }
        true
    }

    #[test]
    fn bounded_sweep_fades_and_returns_to_silence() {
        assert!(!Cue(f32::NAN, 440., 0.12, 0.2).valid());
        assert!(!Cue(110., 440., 100., 0.2).valid());
        let cue = Cue(220., 580., 0.1, 0.13);
        assert!(cue.valid());
        let mut mixer = SoundMixer::new(RATE, 8);
        cue.enqueue(&mut mixer);
        let mut out = vec![[0.; 2]; 5000];
        assert_eq!(mixer.mix(&mut out), 0);
        assert_eq!(out[0], [0.; 2]);
        assert!(out[1..4800].iter().any(|x| x[0].abs() > 0.05));
        assert!(out.iter().all(|[l, r]| l == r && l.abs() < 0.1));
        assert!(out[4800..].iter().all(|x| *x == [0.; 2]));
    }
}

#[cfg(all(
    test,
    any(target_os = "macos", target_os = "ios", target_os = "android")
))]
#[test]
fn quickjs_validates_before_opening_the_output() {
    let runtime = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&runtime).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        assert!(
            ctx.eval::<bool, _>(
                r#"
            !sustainSounds(new Float32Array([0, NaN, 1, 1000])) &&
            !sustainSounds(new Float32Array([1, 80, 1])) &&
            sustainSounds(new Float32Array(0)) &&
            !soundStatus().running && soundStatus().writtenFrames === 0 &&
            soundStatus().nonSilentFrames === 0 && soundStatus().failures === 0
        "#
            )
            .unwrap()
        );
    });
}
