//! Retained Rust simulations can feed the same instanced drawing path without
//! publishing their per-object state to JavaScript.
use super::{Bridge, Instance, Mat4, parent_matrix};

/// A deterministic, already selected view in instance-slot order.
pub trait InstanceSource {
    fn visible_count(&self) -> usize;
    /// Replace the staging vector, whose storage may hold the previous frame.
    fn write_dense(
        &self,
        output: &mut Vec<Instance>,
        color: [u8; 4],
        root: Option<Mat4>,
    ) -> Result<(), String>;
    /// Return false for sources requiring elevation, roll, or non-uniform scale.
    /// Otherwise replace output with [x, z, forward.x, forward.z] for each slot.
    fn write_planar(&self, _output: &mut Vec<[f32; 4]>) -> bool {
        false
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct StreamProfile {
    /// Native CPU wall time. Does not include GPU execution or waiting for completion.
    pub extract_ms: f64,
    pub upload_ms: f64,
    pub planar_instances: usize,
    pub dense_instances: usize,
    pub bytes: usize,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Auto,
    Dense,
    Planar,
    Full,
}
impl Mode {
    fn from_host() -> Self {
        #[cfg(not(target_arch = "wasm32"))]
        match std::env::var("TIDE_INSTANCE_STREAM").as_deref() {
            Ok("dense") => return Self::Dense,
            Ok("planar") => return Self::Planar,
            Ok("full") => return Self::Full,
            _ => (),
        }
        Self::Auto
    }
    fn candidate(self, count: usize, root: Option<Mat4>) -> bool {
        root.is_none()
            && count > 0
            && (self == Self::Planar || (self != Self::Dense && count >= 4096))
    }
}

pub(crate) struct Streams {
    mode: Mode,
    poses: Vec<[f32; 4]>,
    profile: StreamProfile,
}
impl Streams {
    pub(super) fn new() -> Self {
        Self {
            mode: Mode::from_host(),
            poses: Vec::new(),
            profile: StreamProfile::default(),
        }
    }
}
fn layout(slot: u32, parent: &[f32]) -> Result<([u8; 4], Option<Mat4>), String> {
    if slot >= tide3d::lighting::MAX_MATERIALS as u32 {
        return Err("Invalid instance source material slot".into());
    }
    let root = parent_matrix(parent)?;
    if root.is_some_and(|m| !m.is_finite()) {
        return Err("Invalid instance source parent".into());
    }
    Ok(([255, 255, 255, slot as u8], root))
}

impl Bridge {
    pub fn take_stream_profile(&mut self) -> StreamProfile {
        std::mem::take(&mut self.streams.profile)
    }

    pub fn planar_dispatches(&self) -> u32 {
        self.renderer.frame_graph().planar_dispatches
    }

    pub fn view_bytes(&self) -> usize {
        self.renderer.frame_graph().view_bytes
    }

    pub fn planar_classified(&self) -> usize {
        self.renderer.frame_graph().planar_classified
    }

    /// Dense sources transfer full transforms. Planar sources may instead
    /// upload compact poses and reconstruct transforms on the GPU.
    pub fn sync_source(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f32],
        source: &impl InstanceSource,
    ) -> Result<usize, String> {
        let (color, root) = layout(slot, parent)?;
        let n = source.visible_count();
        let streams = &mut self.streams;
        #[cfg(not(target_arch = "wasm32"))]
        let start = std::time::Instant::now();
        let planar = streams.mode.candidate(n, root)
            && self.renderer.supports_planar(&self.device, n)
            && source.write_planar(&mut streams.poses);
        if !planar {
            source.write_dense(&mut self.scratch, color, root)?;
        }
        let written = if planar {
            streams.poses.len()
        } else {
            self.scratch.len()
        };
        if written != n {
            return Err("Instance source count drifted".into());
        }
        #[cfg(not(target_arch = "wasm32"))]
        let extracted = std::time::Instant::now();
        let stats = if planar && streams.mode != Mode::Full {
            self.renderer.sync_planar_delta_owned(
                &self.device,
                &self.queue,
                id,
                &mut streams.poses,
                slot,
            )?
        } else if planar {
            self.renderer
                .sync_planar(&self.device, &self.queue, id, &streams.poses, slot)?
        } else {
            self.renderer
                .sync_dense(&self.device, &self.queue, id, &mut self.scratch)?
        };
        let profile = &mut streams.profile;
        #[cfg(not(target_arch = "wasm32"))]
        {
            profile.extract_ms += extracted.duration_since(start).as_secs_f64() * 1000.;
            profile.upload_ms += extracted.elapsed().as_secs_f64() * 1000.;
        }
        if planar {
            profile.planar_instances = profile.planar_instances.saturating_add(n);
        } else {
            profile.dense_instances = profile.dense_instances.saturating_add(n);
        }
        profile.bytes = profile.bytes.saturating_add(stats.bytes);
        Ok(stats.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn planar_choice_requires_identity_and_respects_threshold_and_overrides() {
        let (_, identity) = layout(0, &Mat4::IDENTITY.to_cols_array()).unwrap();
        assert!(!Mode::Auto.candidate(4095, identity));
        assert!(Mode::Auto.candidate(4096, identity));
        assert!(!Mode::Full.candidate(4095, identity));
        assert!(Mode::Full.candidate(4096, identity));
        assert!(Mode::Planar.candidate(1, identity));
        assert!(!Mode::Dense.candidate(100_000, identity));
        assert!(!Mode::Planar.candidate(0, identity));
        let mut translated = Mat4::IDENTITY.to_cols_array();
        translated[12] = 4.;
        let (_, parent) = layout(0, &translated).unwrap();
        assert!(!Mode::Planar.candidate(5000, parent));
        assert!(layout(u32::MAX, &[]).is_err());
        assert!(layout(0, &[0.; 15]).is_err());
        assert!(layout(0, &[f32::NAN; 16]).is_err());
    }
}
