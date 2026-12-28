//! The JS boundary transfers four bounded parameters per effect. The audio
//! worker owns the device, synthesizes clips and mixes without GPU/UI waits.
use rquickjs::{Object, function::Func};

pub(crate) fn bind(api: &Object<'_>) -> rquickjs::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
    {
        use std::{cell::RefCell, rc::Rc};
        let output = Rc::new(RefCell::new(None::<worker::Output>));
        let sender = output.clone();
        api.set(
            "playSound",
            Func::from(move |from: f32, to: f32, seconds: f32, volume: f32| {
                let cue = worker::Cue(from, to, seconds, volume);
                if !cue.valid() {
                    return false;
                }
                let mut slot = sender.borrow_mut();
                if slot.is_none() {
                    *slot = worker::start();
                }
                match slot.as_ref().map(|s| s.try_send(cue)) {
                    Some(Ok(())) => true,
                    Some(Err(std::sync::mpsc::TrySendError::Disconnected(_))) => {
                        *slot = None;
                        false
                    }
                    _ => false,
                }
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
    use std::{
        f32::consts::TAU,
        sync::mpsc::{Receiver, SyncSender, TryRecvError, sync_channel},
        thread,
    };
    use tide3d::{
        Vec3,
        gameplay::{SoundEvents, SoundMixer},
    };

    const RATE: u32 = 48_000;
    pub(super) type Output = SyncSender<Cue>;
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

    pub(super) fn start() -> Option<Output> {
        let (sender, rx) = sync_channel(16);
        thread::Builder::new()
            .name("tide-sfx".to_owned())
            .spawn(move || run(rx))
            .ok()?;
        Some(sender)
    }

    fn run(rx: Receiver<Cue>) {
        while let Ok(cue) = rx.recv() {
            let Some(mut device) = tide3d_audio_device::Output::open() else {
                eprintln!("Tide3D audio output unavailable");
                return;
            };
            let mut mixer = SoundMixer::new(RATE, 8);
            cue.enqueue(&mut mixer);
            let mut block = [[0.0; 2]; 480];
            let mut silent = 0;
            // Keep the device warm for half a second after a burst. This also
            // lets queued PCM drain before closing on idle. Drop cancels early.
            while silent < 50 {
                for _ in 0..8 {
                    match rx.try_recv() {
                        Ok(cue) => cue.enqueue(&mut mixer),
                        Err(TryRecvError::Empty) => break,
                        Err(TryRecvError::Disconnected) => return,
                    }
                }
                silent = if mixer.mix(&mut block) == 0 {
                    silent + 1
                } else {
                    0
                };
                if !device.write(&block) {
                    eprintln!("Tide3D audio output interrupted");
                    return;
                }
            }
        }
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
