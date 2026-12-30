//! A decoded WAV lives behind a callable handle in QuickJS. The audio
//! worker owns the device, synthesizes clips and mixes without GPU/UI waits.
use crate::bridge_profile::Other as Func;
use rquickjs::Object;

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
mod layers;

fn sample(
    ctx: &rquickjs::Ctx<'_>,
    bytes: rquickjs::TypedArray<'_, u8>,
) -> rquickjs::Result<tide3d::gameplay::SoundClip> {
    let bytes = bytes
        .as_bytes()
        .ok_or_else(|| rquickjs::Exception::throw_message(ctx, "Detached WAV"))?;
    tide3d::gameplay::SoundClip::from_wav(bytes)
        .map_err(|e| rquickjs::Exception::throw_message(ctx, e))
}

/// Validate assets during headless startup without any output bindings.
pub(crate) fn silent(api: &Object<'_>) -> rquickjs::Result<()> {
    api.set(
        "decodeSample",
        Func::from(|ctx: rquickjs::Ctx, bytes: rquickjs::TypedArray<'_, u8>| {
            sample(&ctx, bytes).map(|_| Func::from(|_: f32, _: f32| false))
        }),
    )
}

pub(crate) fn bind<'js>(api: &Object<'js>) -> rquickjs::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
    {
        use rquickjs::{Ctx, TypedArray};
        use std::{
            cell::RefCell,
            rc::Rc,
            sync::{
                Arc,
                atomic::{AtomicBool, Ordering::Relaxed},
            },
        };
        let stats = Arc::new(worker::Meter::default());
        let output = Rc::new(RefCell::new(None::<worker::Output>));
        let sender = output.clone();
        let meter = stats.clone();
        api.set(
            "decodeSample",
            Func::from(move |ctx: Ctx<'js>, bytes: TypedArray<'js, u8>| {
                let clip = sample(&ctx, bytes)?;
                let current = sender.clone();
                let stats = meter.clone();
                // Cancellation travels with the clip, even when the worker's
                // command queue is full. Other clips and layers keep playing.
                let cancelled = Arc::new(AtomicBool::new(false));
                let flag = cancelled.clone();
                let play = Func::function(ctx, move |volume: f32, pan: f32| {
                    let cue = worker::Cue::Sample(clip.clone(), volume, pan, flag.clone());
                    cue.valid() && worker::send(&mut current.borrow_mut(), &stats, Some(cue), None)
                })?;
                play.set("stop", Func::from(move || cancelled.store(true, Relaxed)))?;
                Ok::<_, rquickjs::Error>(play)
            }),
        )?;
        let sender = output.clone();
        let meter = stats.clone();
        api.set(
            "playSound",
            Func::from(
                move |from: f32,
                      to: f32,
                      seconds: f32,
                      volume: f32,
                      pan: rquickjs::function::Opt<f32>| {
                    let cue = worker::Cue::Sweep(from, to, seconds, volume, pan.0.unwrap_or(0.));
                    if !cue.valid() {
                        return false;
                    }
                    worker::send(&mut sender.borrow_mut(), &meter, Some(cue), None)
                },
            ),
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
        silent(api)?;
        api.set(
            "playSound",
            Func::from(|_: f32, _: f32, _: f32, _: f32, _: rquickjs::function::Opt<f32>| false),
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
    use tide3d::gameplay::{SoundClip, SoundMixer};

    const RATE: u32 = SoundClip::RATE;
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

    pub(super) enum Cue {
        Sweep(f32, f32, f32, f32, f32),
        Sample(SoundClip, f32, f32, Arc<AtomicBool>),
    }

    impl Cue {
        pub(super) fn valid(&self) -> bool {
            let (volume, pan) = match *self {
                Self::Sample(_, v, p, ref flag) => {
                    if flag.load(Relaxed) {
                        return false;
                    }
                    (v, p)
                }
                Self::Sweep(start, end, duration, v, p) => {
                    if !(20.0..=16_000.).contains(&start)
                        || !(20.0..=16_000.).contains(&end)
                        || !(0.01..=2.0).contains(&duration)
                    {
                        return false;
                    }
                    (v, p)
                }
            };
            (0.0..=1.0).contains(&volume) && (-1.0..=1.0).contains(&pan)
        }

        fn enqueue(self, mixer: &mut SoundMixer<()>) {
            let (from, to, duration, volume, pan) = match self {
                Self::Sample(clip, volume, pan, cancelled) => {
                    let _ = mixer.play_clip_scoped(&clip, volume, pan, Some(cancelled));
                    return;
                }
                Self::Sweep(a, b, d, v, p) => (a, b, d, v, p),
            };
            let frames = (duration * RATE as f32).round() as usize;
            let slope = (to - from) / duration;
            let samples: Vec<_> = (0..frames)
                .map(|n| {
                    let t = n as f32 / RATE as f32;
                    let envelope = (t / 0.004).min((duration - t) / (duration - 0.004));
                    envelope.clamp(0., 1.) * (TAU * t * (from + 0.5 * t * slope)).sin()
                })
                .collect();
            if let Ok(clip) = SoundClip::from_mono(samples) {
                let _ = mixer.play_clip(&clip, volume, pan);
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
    fn retired_samples_stop_queued_and_active_voices_without_muting_the_game() {
        let clip = SoundClip::from_mono(vec![0.25; 4800]).unwrap();
        let cancelled = Arc::new(AtomicBool::new(false));
        let effect = || Cue::Sample(clip.clone(), 1., 1., cancelled.clone());
        let mut mixer = SoundMixer::new(RATE, 2);
        mixer.play_clip(&clip, 1., -1.).unwrap();
        effect().enqueue(&mut mixer);
        let mut block = [[0.; 2]; 480];
        assert_eq!(mixer.mix(&mut block), 2);
        assert_eq!(block[0], [0.25, 0.25]);
        let pending = effect();
        cancelled.store(true, Relaxed);
        assert!(!effect().valid());
        pending.enqueue(&mut mixer);
        assert_eq!(mixer.mix(&mut block), 1);
        assert!(block.iter().all(|frame| *frame == [0.25, 0.]));
    }

    #[test]
    fn bounded_sweep_fades_and_returns_to_silence() {
        assert!(!Cue::Sweep(f32::NAN, 440., 0.12, 0.2, 0.).valid());
        assert!(!Cue::Sweep(110., 440., 100., 0.2, 0.).valid());
        let cue = Cue::Sweep(220., 580., 0.1, 0.13, 0.);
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
            const sample = decodeSample(new Uint8Array([
                82,73,70,70, 38,0,0,0, 87,65,86,69, 102,109,116,32,
                16,0,0,0, 1,0,1,0, 128,187,0,0, 0,119,1,0, 2,0,16,0,
                100,97,116,97, 2,0,0,0, 0,0
            ]));
            sample.stop();
            !sample(1, 0) &&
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
