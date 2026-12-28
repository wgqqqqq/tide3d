//! Short, local game effects. Audio is optional and starts in a user gesture.
use std::{cell::RefCell, f32::consts::TAU};
use tide3d::{
    Vec3,
    gameplay::{SoundEvents, SoundMixer},
};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::{JsFuture, spawn_local};
use web_sys::{AudioContext, AudioContextState};

thread_local! {
    static OUTPUT: RefCell<Option<Effects>> = const { RefCell::new(None) };
}

const RATE: u32 = 24_000;
const CUES: [(&str, f32); 5] = [
    ("jump", 0.17),
    ("land", 0.11),
    ("pickup", 0.21),
    ("gate", 0.32),
    ("thud", 0.14),
];

/// Call from a click or key handler. Releasing the context also stops tails.
#[wasm_bindgen]
pub fn set_effects(enabled: bool) -> bool {
    OUTPUT.with_borrow_mut(|output| {
        if enabled {
            if output.is_none() {
                *output = Effects::new().ok();
            }
            if let Some(effects) = output
                && !effects.resume()
            {
                *output = None;
            }
        } else {
            *output = None;
        }
        output.is_some()
    })
}

/// Drain on every presentation frame. A missing device never blocks simulation.
pub fn play(events: &mut SoundEvents<&'static str>, listener: Vec3) {
    OUTPUT.with_borrow_mut(|output| {
        if let Some(effects) = output {
            if effects.play(events, listener).is_err() {
                *output = None;
            }
        } else {
            drop(events.drain());
        }
    });
}

fn settle(promise: js_sys::Promise) {
    spawn_local(async move {
        let _ = JsFuture::from(promise).await;
    });
}

struct Effects {
    context: AudioContext,
    mixer: SoundMixer<&'static str>,
    batch: SoundEvents<&'static str>,
    pcm: Vec<[f32; 2]>,
    channel: Vec<f32>,
}

impl Effects {
    fn new() -> Result<Self, JsValue> {
        let context = AudioContext::new()?;
        let mut mixer = SoundMixer::new(RATE, 12);
        for (cue, duration) in CUES {
            mixer
                .register(cue, effect(cue, duration))
                .map_err(JsValue::from_str)?;
        }
        Ok(Self {
            context,
            mixer,
            batch: SoundEvents::default(),
            pcm: Vec::new(),
            channel: Vec::new(),
        })
    }

    fn resume(&self) -> bool {
        if self.context.state() == AudioContextState::Running {
            return true;
        }
        if let Ok(request) = self.context.resume() {
            settle(request);
            return true;
        }
        false
    }

    fn play(
        &mut self,
        events: &mut SoundEvents<&'static str>,
        listener: Vec3,
    ) -> Result<(), JsValue> {
        let mut first = None;
        let mut frames = 0usize;
        // A batch spans at most one catch-up window. Anchor it to the first
        // queued event so toggling audio never replays prior simulation time.
        for event in events.drain() {
            let Some(&(_, duration)) = CUES.iter().find(|&&(name, _)| name == event.cue) else {
                continue;
            };
            let tick = event
                .tick
                .saturating_sub(*first.get_or_insert(event.tick))
                .min(6);
            self.batch.emit(event.cue, event.position, tick);
            frames =
                frames.max(tick as usize * RATE as usize / 60 + (duration * RATE as f32) as usize);
        }
        if frames == 0 {
            return Ok(());
        }
        self.mixer.reset();
        if self.mixer.enqueue(&mut self.batch, listener) == 0 {
            return Ok(());
        }
        self.pcm.resize(frames, [0.; 2]);
        self.mixer.mix(&mut self.pcm);
        let buffer = self.context.create_buffer(2, frames as u32, RATE as f32)?;
        for i in 0..2 {
            self.channel.clear();
            self.channel.extend(self.pcm.iter().map(|frame| frame[i]));
            buffer.copy_to_channel(&self.channel, i as i32)?;
        }
        let source = self.context.create_buffer_source()?;
        source.set_buffer(Some(&buffer));
        source.connect_with_audio_node(&self.context.destination())?;
        source.start()
    }
}

impl Drop for Effects {
    fn drop(&mut self) {
        if let Ok(request) = self.context.close() {
            settle(request);
        }
    }
}

// A filtered air burst, two impacts, a resonant glass click and a mechanical
// latch. Synthesized once on enable, independent of wall time or audio device.
fn effect(cue: &str, duration: f32) -> Vec<f32> {
    let mut seed = 0x23d7018du32;
    let mut air = 0.;
    (0..(RATE as f32 * duration) as usize)
        .map(|i| {
            let t = i as f32 / RATE as f32;
            let u = t / duration;
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let noise = seed as i32 as f32 / i32::MAX as f32;
            air += (noise - air) * (0.07 + 0.45 * u);
            let ring = |freq: f32| (TAU * freq * t).sin();
            let value = match cue {
                "jump" => (air * 0.52 + ring(135. + t * 890.) * 0.18) * (u * 12.).min(1.),
                "land" => air * 0.7 + ring(87. - t * 220.) * 0.22,
                "pickup" => {
                    ring(1280.) * 0.17 + ring(2131.) * 0.09 + noise * 0.05 * (-t * 150.).exp()
                }
                "gate" => (air * 0.55 + ring(68.) * 0.25) * (0.4 + 0.6 * ring(16.).abs()),
                _ => ring(95.) * 0.31 + noise * 0.22 * (-t * 75.).exp(),
            };
            value * (1. - u).powi(3) * (t * 1500.).min(1.)
        })
        .collect()
}
