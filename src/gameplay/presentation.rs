//! Host-side skeletal sampling and mono effects routed to stereo PCM.
use super::{AnimationState, SoundEvents};
use crate::{Mat4, Quat, Vec3, world::HZ};
use std::{
    collections::HashMap,
    hash::Hash,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

/// A joint's local transform, before hierarchy and inverse bind matrices.
/// Supply unit quaternions in the same coordinate system for both clips.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct JointPose {
    pub translation: Vec3,
    pub rotation: Quat,
    pub scale: Vec3,
}
impl Default for JointPose {
    fn default() -> Self {
        Self {
            translation: Vec3::ZERO,
            rotation: Quat::IDENTITY,
            scale: Vec3::ONE,
        }
    }
}

impl JointPose {
    pub fn matrix(self) -> Mat4 {
        Mat4::from_scale_rotation_translation(self.scale, self.rotation, self.translation)
    }
}

impl<S: Copy + PartialEq> AnimationState<S> {
    /// Call once per joint, supplying a sampler for the requested clip and time.
    /// Outside a transition only the current clip is sampled.
    pub fn sample_joint(&self, mut sample: impl FnMut(S, f32) -> JointPose) -> JointPose {
        let to = sample(self.current(), self.elapsed());
        let Some((clip, time)) = self.previous() else {
            return to;
        };
        let from = sample(clip, time);
        let t = self.weight();
        JointPose {
            translation: from.translation.lerp(to.translation, t),
            rotation: from.rotation.slerp(to.rotation, t).normalize(),
            scale: from.scale.lerp(to.scale, t),
        }
    }
}

struct Voice {
    clip: Arc<[f32]>,
    cancelled: Option<Arc<AtomicBool>>,
    start: u64,
    gains: [f32; 2],
}

/// A bounded effect mixer. Use the same sample rate for mono clips and the
/// host audio device. Tick N maps to time N / 60 seconds. The host owns playback.
pub struct SoundMixer<K> {
    clips: HashMap<K, Arc<[f32]>>,
    voices: Vec<Voice>,
    sample_rate: u32,
    limit: usize,
    cursor: u64,
}

impl<K: Eq + Hash> SoundMixer<K> {
    /// Both arguments must be nonzero. The oldest queued voice is stolen first.
    pub fn new(sample_rate: u32, max_voices: usize) -> Self {
        assert!(sample_rate > 0 && max_voices > 0);
        Self {
            clips: HashMap::new(),
            voices: Vec::with_capacity(max_voices),
            sample_rate,
            limit: max_voices,
            cursor: 0,
        }
    }
    /// Register mono PCM. Replacing a clip leaves playing voices intact.
    pub fn register(&mut self, cue: K, samples: impl Into<Arc<[f32]>>) -> Result<(), &'static str> {
        let pcm = samples.into();
        if pcm.is_empty() || pcm.iter().any(|s| !(-1. ..=1.).contains(s)) {
            return Err("expected nonempty mono PCM in [-1,1]");
        }
        self.clips.insert(cue, pcm);
        Ok(())
    }
    /// Queue a shared clip at the current cursor. Pan -1 is hard left and +1 hard right.
    pub fn play_clip(
        &mut self,
        clip: &super::SoundClip,
        volume: f32,
        pan: f32,
    ) -> Result<(), &'static str> {
        self.play_clip_scoped(clip, volume, pan, None)
    }
    /// A shared flag cancels a group of voices at the next block boundary.
    /// An already cancelled clip never steals a voice or enters the mixer.
    pub fn play_clip_scoped(
        &mut self,
        clip: &super::SoundClip,
        volume: f32,
        pan: f32,
        cancelled: Option<Arc<AtomicBool>>,
    ) -> Result<(), &'static str> {
        if self.sample_rate != super::SoundClip::RATE {
            return Err("SoundClip requires a 48 kHz mixer");
        }
        if !(0.0..=1.0).contains(&volume) || !(-1.0..=1.0).contains(&pan) {
            return Err("invalid volume or pan");
        }
        if cancelled
            .as_ref()
            .is_some_and(|flag| flag.load(Ordering::Relaxed))
        {
            return Ok(());
        }
        if self.voices.len() == self.limit {
            self.discard_cancelled();
            if self.voices.len() == self.limit {
                self.voices.remove(0);
            }
        }
        self.voices.push(Voice {
            clip: clip.0.clone(),
            cancelled,
            start: self.cursor,
            gains: [
                (0.5 * (1. - pan)).sqrt() * volume,
                (0.5 * (1. + pan)).sqrt() * volume,
            ],
        });
        Ok(())
    }
    /// Queue recognized events at their simulation tick. Late events start
    /// immediately. Spatial gains use distance and horizontal pan at emission.
    pub fn enqueue(&mut self, events: &mut SoundEvents<K>, listener: Vec3) -> usize {
        let mut queued = 0;
        for event in events.drain() {
            let Some(clip) = self.clips.get(&event.cue) else {
                continue;
            };
            let delta = event.position - listener;
            let distance = delta.length();
            if !distance.is_finite() {
                continue;
            }
            let pan = delta.x / distance.max(1.);
            let gain = 1. / (1. + distance);
            let gains = [
                (0.5 * (1. - pan)).sqrt() * gain,
                (0.5 * (1. + pan)).sqrt() * gain,
            ];
            let frame = u128::from(event.tick) * u128::from(self.sample_rate) / (HZ as u128);
            let start = u64::try_from(frame).unwrap_or(u64::MAX).max(self.cursor);
            if self.voices.len() == self.limit {
                self.voices.remove(0);
            }
            self.voices.push(Voice {
                clip: clip.clone(),
                cancelled: None,
                start,
                gains,
            });
            queued += 1;
        }
        queued
    }
    fn discard_cancelled(&mut self) {
        self.voices.retain(|v| {
            !v.cancelled
                .as_ref()
                .is_some_and(|flag| flag.load(Ordering::Relaxed))
        });
    }
    /// Fill the next interleaved stereo block, including silence. Returns the
    /// number of voices still active or scheduled at the end of this block.
    pub fn mix(&mut self, output: &mut [[f32; 2]]) -> usize {
        output.fill([0.; 2]);
        self.discard_cancelled();
        for voice in &self.voices {
            let delay = voice.start.saturating_sub(self.cursor);
            if delay >= output.len() as u64 {
                continue;
            }
            let elapsed = self.cursor.saturating_sub(voice.start) as usize;
            for (frame, sample) in output[delay as usize..]
                .iter_mut()
                .zip(&voice.clip[elapsed..])
            {
                frame[0] += sample * voice.gains[0];
                frame[1] += sample * voice.gains[1];
            }
        }
        for sample in output.as_flattened_mut() {
            *sample = sample.clamp(-1., 1.);
        }
        self.cursor = self.cursor.saturating_add(output.len() as u64);
        self.voices
            .retain(|v| self.cursor.saturating_sub(v.start) < v.clip.len() as u64);
        self.voices.len()
    }
    /// Stop all voices and restart the sample timeline. Retains registered PCM.
    pub fn reset(&mut self) {
        self.voices.clear();
        self.cursor = 0;
    }
}
