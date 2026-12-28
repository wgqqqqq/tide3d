//! Animation controls for one CPU model or a GPU crowd, and grid navigation.
//! See `App::play` and `App::play_once` for scene-level controls.
use crate::gltf::Model;
pub use crate::navigation::NavGrid;

#[derive(Debug, Clone, Copy, Default)]
struct Action {
    index: usize,
    start: f32,
    once: bool,
}

impl Action {
    fn elapsed(self, now: f32) -> Result<f32, String> {
        let seconds = now - self.start;
        if !seconds.is_finite() {
            return Err("invalid animation time".into());
        }
        Ok(seconds)
    }

    fn sample(self, model: &Model, now: f32) -> Result<(usize, f32), String> {
        let duration = model
            .clips()
            .get(self.index)
            .ok_or("invalid animation index")?
            .duration;
        let t = self.elapsed(now)?;
        Ok((
            self.index,
            if self.once || duration == 0. {
                t.clamp(0., duration)
            } else {
                t.rem_euclid(duration)
            },
        ))
    }
}

/// Reusable two-action mixer. The default loops clip zero from time zero.
/// Use the same model for playback and sampling. All times are absolute seconds
/// on the host clock, except the transition duration. Interrupting a fade uses
/// its last target as the next source, keeping the cost bounded to two actions.
#[derive(Debug, Clone, Copy, Default)]
pub struct AnimationMixer {
    current: Action,
    previous: Action,
    fade: f32,
}

impl AnimationMixer {
    /// Loop a named clip. Calling this again for the current loop does not restart it.
    pub fn play(&mut self, model: &Model, name: &str, now: f32, fade: f32) -> Result<(), String> {
        self.start(model, name, now, fade, false)
    }

    /// Play once and hold the final pose. Repeated calls restart the action.
    pub fn play_once(
        &mut self,
        model: &Model,
        name: &str,
        now: f32,
        fade: f32,
    ) -> Result<(), String> {
        self.start(model, name, now, fade, true)
    }

    pub(crate) fn start(
        &mut self,
        model: &Model,
        name: &str,
        now: f32,
        fade: f32,
        once: bool,
    ) -> Result<(), String> {
        if !now.is_finite() || !fade.is_finite() || fade < 0. {
            return Err("expected finite animation time and nonnegative fade duration".into());
        }
        let index = model.clip_index(name)?;
        if !once && !self.current.once && self.current.index == index {
            return Ok(());
        }
        self.previous = self.current;
        self.current = Action {
            index,
            start: now,
            once,
        };
        self.fade = fade;
        Ok(())
    }

    fn weight(&self, now: f32) -> Result<f32, String> {
        if self.fade == 0. {
            Ok(1.)
        } else {
            Ok((self.current.elapsed(now)? / self.fade).clamp(0., 1.))
        }
    }

    /// Evaluate and deform the CPU mesh, including rigid nodes.
    pub fn sample(&self, model: &mut Model, now: f32) -> Result<(), String> {
        let to = self.current.sample(model, now)?;
        let weight = self.weight(now)?;
        if weight < 1. {
            let from = self.previous.sample(model, now)?;
            model.sample_blend(from, to, weight)
        } else {
            model.sample_clip(to.0, to.1)
        }
    }

    // Mirror Clock + Timing in crowd.wgsl. Each active clip contributes its
    // own time, loop mode and base offset. Negative duration means clamp.
    pub(crate) fn timing(
        &self,
        durations: &[f32],
        nodes: u32,
        now: f32,
    ) -> Result<([u32; 12], usize), String> {
        let clock = |action: Action| -> Result<[u32; 4], String> {
            let duration = *durations
                .get(action.index)
                .ok_or("invalid animation index")?;
            let signed = if action.once { -duration } else { duration };
            Ok([
                action.elapsed(now)?.to_bits(),
                signed.to_bits(),
                action.index as u32 * nodes,
                nodes,
            ])
        };
        let mut data = [0; 12];
        data[..4].copy_from_slice(&clock(self.current)?);
        let weight = self.weight(now)?;
        if weight < 1. {
            data[3] |= 1 << 31;
            data[4..8].copy_from_slice(&clock(self.previous)?);
            data[8] = weight.to_bits();
            Ok((data, 12))
        } else {
            Ok((data, 4))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const MODEL: &[u8] = include_bytes!("../crates/tide3d-gltf/tests/data/scout.glb");

    #[test]
    fn scene_controls_reject_unknown_clips_and_unrelated_nodes() {
        let mut app = crate::App::new();
        let scout = app.add_character(Model::from_glb(MODEL).unwrap()).unwrap();
        let other = app.add(crate::Object::group());
        assert!(app.play(other, "Idle", 0.).is_err());
        assert!(app.play(scout, "Missing", 0.).is_err());
        assert!(app.play(scout, "Walk", 0.2).is_ok());
        app.animation_time = f32::NAN;
        assert!(app.play_once(scout, "Wave", 0.3).is_err());
    }
    #[test]
    fn route_reacts_to_a_closing_passage() {
        assert!(NavGrid::new(usize::MAX, 3).is_err());
        let mut grid = NavGrid::new(4, 3).unwrap();
        assert!(grid.set_blocked([4, 0], true).is_err());
        assert_eq!(grid.path([0, 0], [0, 0]), Some(vec![[0, 0]]));
        for z in 0..2 {
            grid.set_blocked([1, z], true).unwrap();
        }
        let route = grid.path([0, 0], [3, 0]).unwrap();
        assert_eq!(route.len(), 8);
        assert!(route.contains(&[1, 2]));
        assert_eq!(grid.path([1, 0], [3, 0]), None);
        grid.set_blocked([1, 2], true).unwrap();
        assert!(grid.path([0, 0], [3, 0]).is_none());
    }

    #[test]
    fn transitions_hold_once_and_loop_without_restarting() {
        let mut model = Model::from_glb(MODEL).unwrap();
        let mut mixer = AnimationMixer::default();
        mixer.play(&model, "Walk", 1., 0.5).unwrap();
        mixer.play(&model, "Walk", 1.25, 1.).unwrap();
        assert!(mixer.play(&model, "Idle", 1.25, -1.).is_err());
        assert!(mixer.play(&model, "Missing", 1.25, 0.).is_err());
        assert_eq!(mixer.weight(1.25).unwrap(), 0.5);
        mixer.sample(&mut model, 1.75).unwrap();
        let first = model.palette(0).unwrap().to_owned();
        mixer.sample(&mut model, 2.75).unwrap();
        assert_eq!(model.palette(0).unwrap(), first);
        mixer.play_once(&model, "Wave", 3., 0.2).unwrap();
        mixer.sample(&mut model, 5.).unwrap();
        let held = model.palette(0).unwrap().to_owned();
        model.sample_clip(2, 1.6).unwrap();
        assert_eq!(model.palette(0).unwrap(), held);
        assert_ne!(first, held);
        assert!(mixer.sample(&mut model, f32::NAN).is_err());
    }
}
