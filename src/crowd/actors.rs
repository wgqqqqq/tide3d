//! Versioned actor edits. Each view owns its own cursor, including when
//! a second camera renders late or a group is hidden for multiple frames.
use super::{Playback, scene::Group};
use crate::{App, AppResult, Instance, NodeId, SceneRenderer, wgpu as gpu};
use std::ops::Range;

const BLOCK: usize = 64;
const MAX_WRITES: usize = 64;

pub(super) struct Revisions {
    newest: u64,
    blocks: Vec<u64>,
    rows: Vec<u64>,
}

impl Revisions {
    pub fn new(n: usize) -> Self {
        Self {
            newest: 0,
            blocks: vec![0; n.div_ceil(BLOCK)],
            rows: vec![0; n],
        }
    }

    fn touch(&mut self, i: usize) {
        self.newest += 1;
        self.rows[i] = self.newest;
        self.blocks[i / BLOCK] = self.newest;
    }

    // Merge adjacent rows. Bound queue calls on checkerboard edits by
    // widening the last span. Unchanged blocks require only one comparison.
    fn ranges(&self, last: u64, mut emit: impl FnMut(Range<usize>)) {
        if self.newest == last {
            return;
        }
        let mut pending: Option<Range<usize>> = None;
        let mut sent = 0;
        for (block, &stamp) in self.blocks.iter().enumerate() {
            if stamp <= last {
                continue;
            }
            let begin = block * BLOCK;
            for (i, &row) in self.rows.iter().enumerate().skip(begin).take(BLOCK) {
                if row <= last {
                    continue;
                }
                if let Some(span) = &mut pending {
                    if i == span.end || sent + 1 == MAX_WRITES {
                        span.end = i + 1;
                        continue;
                    }
                    emit(span.clone());
                    sent += 1;
                }
                pending = Some(i..i + 1);
            }
        }
        if let Some(span) = pending {
            emit(span)
        }
    }

    pub fn sync<T: bytemuck::Pod>(
        &self,
        queue: &gpu::Queue,
        buffer: &gpu::Buffer,
        rows: &[T],
        cursor: &mut u64,
        stats: &mut ActorUploads,
    ) -> usize {
        let mut bytes = 0;
        self.ranges(*cursor, |range| {
            let data = bytemuck::cast_slice(&rows[range.clone()]);
            queue.write_buffer(buffer, (range.start * size_of::<T>()) as u64, data);
            bytes += data.len();
            stats.writes += 1;
        });
        *cursor = self.newest;
        bytes
    }

    pub fn current(&self) -> u64 {
        self.newest
    }
}

/// Dynamic queue writes across all visible groups in the last preparation.
/// Initial buffer creation, camera, group transform and time uniforms excluded.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ActorUploads {
    pub placement_bytes: usize,
    pub playback_bytes: usize,
    pub writes: usize,
}

impl SceneRenderer {
    pub fn crowd_uploads(&self) -> ActorUploads {
        self.renderer.crowds.uploads
    }
}

/// Edit a fixed-size crowd by the same index used by `App::load_crowd`.
/// Changes remain in the App across device or renderer recreation.
pub struct ActorsMut<'a>(pub(super) &'a mut Group);

impl App {
    /// Borrow a crowd without touching unrelated scene or geometry revisions.
    pub fn crowd(&mut self, node: NodeId) -> Result<ActorsMut<'_>, String> {
        let scene = self.scene.revision().0;
        self.crowds
            .iter_mut()
            .find(|g| g.scene == scene && g.node == node)
            .map(ActorsMut)
            .ok_or_else(|| "expected a live crowd node".into())
    }
}

fn validate(placement: &Instance, playback: Playback) -> AppResult {
    if !playback.valid() || !placement.matrix.iter().all(|f| f.is_finite()) {
        return Err("expected finite crowd placement and clock".into());
    }
    Ok(())
}

impl ActorsMut<'_> {
    pub fn len(&self) -> usize {
        self.0.placements.len()
    }
    pub fn is_empty(&self) -> bool {
        self.0.placements.is_empty()
    }

    pub fn get(&self, i: usize) -> Option<(Instance, Playback)> {
        Some((*self.0.placements.get(i)?, self.0.playback[i]))
    }

    pub fn set_position_at(&mut self, i: usize, x: f32, y: f32, z: f32) -> AppResult {
        let (p, _) = self.get(i).ok_or("invalid crowd index")?;
        self.set_instance_at(i, p.at(x, y, z))
    }

    pub fn set_instance_at(&mut self, i: usize, p: Instance) -> AppResult {
        let (_, clock) = self.get(i).ok_or("invalid crowd index")?;
        validate(&p, clock)?;
        self.place(i, p);
        Ok(())
    }

    pub fn set_playback_at(&mut self, i: usize, clock: Playback) -> AppResult {
        let (p, _) = self.get(i).ok_or("invalid crowd index")?;
        validate(&p, clock)?;
        self.retime(i, clock);
        Ok(())
    }

    fn place(&mut self, i: usize, p: Instance) {
        if self.0.placements[i] != p {
            self.0.placements[i] = p;
            self.0.moved.touch(i);
        }
    }

    fn retime(&mut self, i: usize, clock: Playback) {
        if self.0.playback[i] != clock {
            self.0.playback[i] = clock;
            self.0.retimed.touch(i);
        }
    }

    /// Apply a batch atomically. The staging array is reused across calls.
    /// Prefer the indexed setters for sparse edits.
    pub fn update(
        &mut self,
        mut edit: impl FnMut(usize, &mut Instance, &mut Playback),
    ) -> AppResult {
        self.0.pending.clear();
        for i in 0..self.len() {
            let (mut p, mut clock) = (self.0.placements[i], self.0.playback[i]);
            edit(i, &mut p, &mut clock);
            validate(&p, clock)?;
            self.0.pending.push((p, clock));
        }
        for i in 0..self.len() {
            let (p, clock) = self.0.pending[i];
            self.place(i, p);
            self.retime(i, clock);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edits_are_transactional_and_handles_are_scoped() {
        let mut app = App::new();
        let model =
            super::super::Model::from_glb(include_bytes!("../../examples/data/reef.glb")).unwrap();
        let node = app
            .add_crowd(model, 0, 3, |_| (Instance::new(0), Playback::default()))
            .unwrap();
        let before = app.scene.revision();
        let mut actors = app.crowd(node).unwrap();
        assert_eq!(actors.len(), 3);
        assert!(actors.set_cull_radius(Some(0.)).is_err());
        assert!(actors.set_cull_radius(Some(f32::NAN)).is_err());
        actors.set_cull_radius(Some(4.)).unwrap();
        assert!(actors.set_position_at(3, 0., 0., 0.).is_err());
        assert!(actors.set_position_at(1, 0., f32::NAN, 0.).is_err());
        actors.set_position_at(0, 1., 2., 3.).unwrap();
        let orig = actors.get(0);
        assert!(
            actors
                .update(|i, p, c| {
                    p.matrix[12] = 5.;
                    if i == 2 {
                        c.speed = f32::INFINITY;
                    }
                })
                .is_err()
        );
        assert_eq!(orig, actors.get(0));
        actors.update(|_, _, c| c.speed = 0.5).unwrap();
        assert_eq!(actors.get(1).unwrap().1.speed, 0.5);
        assert_eq!(app.scene.revision(), before);
        app.scene = crate::Scene::new();
        assert!(app.crowd(node).is_err());
    }
    #[test]
    fn sparse_ranges_support_independent_views_and_limit_queue_calls() {
        let mut changes = Revisions::new(257);
        let collect = |c: &Revisions, last| {
            let mut v = Vec::new();
            c.ranges(last, |r| v.push(r));
            v
        };
        changes.touch(256);
        changes.touch(63);
        let first = changes.current();
        changes.touch(64);
        changes.touch(65);
        assert_eq!(collect(&changes, 0), [63..66, 256..257]);
        assert_eq!(collect(&changes, first), vec![64..66]);
        assert!(collect(&changes, changes.current()).is_empty());
        let recent = changes.current();
        for i in (0..257).step_by(2) {
            changes.touch(i);
        }
        let writes = collect(&changes, recent);
        assert_eq!(writes.len(), MAX_WRITES);
        assert_eq!(writes.last().unwrap().end, 257);
        for i in (0..257).step_by(2) {
            assert!(writes.iter().any(|r| r.contains(&i)))
        }
    }
}
