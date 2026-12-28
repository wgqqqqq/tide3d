use crate::{Geometry, Instance};

// Bound the history even for renderers that stop consuming it. Retiring half
// at a time amortizes compaction while keeping recently active readers current.
const LIMIT: usize = 4096;

/// Visible instances of one shape, in insertion order.
#[derive(Clone, Debug)]
pub struct Batch {
    pub geometry: Geometry,
    pub instances: Vec<Instance>,
    pub(super) repack: bool,
    revision: u64,
    oldest: u64,
    // Parallel arrays let readers borrow a contiguous slice of slot indices.
    revisions: Vec<u64>,
    slots: Vec<usize>,
}

impl Batch {
    pub(super) fn new(geometry: Geometry, revision: u64) -> Self {
        Self {
            geometry,
            instances: vec![],
            repack: false,
            revision,
            oldest: revision,
            revisions: vec![],
            slots: vec![],
        }
    }

    /// Compare within the same scene and geometry to skip unchanged GPU uploads.
    pub fn revision(&self) -> u64 {
        self.revision
    }

    /// Slots touched since a previous revision of this scene's geometry batch.
    ///
    /// Each reader can keep its own revision. Slots may repeat or appear out of
    /// order. `None` requires full synchronization, e.g. after a layout change
    /// or when the reader has fallen behind the bounded change history.
    pub fn changes_since(&self, previous_revision: u64) -> Option<&[usize]> {
        if previous_revision < self.oldest || previous_revision > self.revision {
            return None;
        }
        let start = self.revisions.partition_point(|&r| r <= previous_revision);
        Some(&self.slots[start..])
    }

    pub(super) fn invalidate(&mut self, revision: u64) {
        self.revision = revision;
        self.oldest = revision;
        self.revisions.clear();
        self.slots.clear();
    }

    pub(super) fn record(&mut self, revision: u64, slot: usize) {
        debug_assert!(revision >= self.revision);
        self.revision = revision;
        if revision == self.oldest {
            return;
        }
        if self.slots.last() == Some(&slot) {
            *self.revisions.last_mut().unwrap() = revision;
            return;
        }
        if self.slots.len() == LIMIT {
            let half = LIMIT / 2;
            self.oldest = self.revisions[half - 1];
            self.revisions.drain(..half);
            self.slots.drain(..half);
            if revision == self.oldest {
                // A single large subtree update can exhaust the entire log.
                self.invalidate(revision);
                return;
            }
        }
        self.revisions.push(revision);
        self.slots.push(slot);
    }

    pub(super) fn record_span(&mut self, revision: u64, start: usize, count: usize) {
        if count > LIMIT {
            self.invalidate(revision);
        } else {
            for slot in start..start + count {
                self.record(revision, slot);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{MaterialId, Object, Scene};

    #[test]
    fn independent_readers_can_skip_frames_and_recover_from_repacking() {
        let mut scene = Scene::new();
        let parent = scene.add(Object::group());
        let cube = scene.add_to(parent, Object::cube(0x001122).material(MaterialId(7)));
        let other = scene.add(Object::cube(0));
        let slow = scene.batches()[0].revision();
        scene.object(cube).set_color(0xaabbcc);
        let fast = scene.batches()[0].revision();
        assert_eq!(scene.instances()[0].color, [0xaa, 0xbb, 0xcc, 7]);
        scene.object(other).set_material(MaterialId(2));
        let batch = &scene.batches()[0];
        assert_eq!(batch.changes_since(slow), Some([0, 1].as_slice()));
        assert_eq!(batch.changes_since(fast), Some([1].as_slice()));
        let now = batch.revision();
        assert_eq!(batch.changes_since(now), Some([].as_slice()));
        assert_eq!(batch.changes_since(now + 1), None);
        scene.object(parent).rotate_x(0.1);
        assert_eq!(scene.batches()[0].changes_since(now), Some([0].as_slice()));
        scene.set_visible(cube, false);
        assert_eq!(scene.batches()[0].changes_since(now), None);
        let hidden = scene.batches()[0].revision();
        scene.object(cube).set_material(MaterialId(3));
        assert_eq!(scene.batches()[0].revision(), hidden);
        scene.set_visible(cube, true);
        assert_eq!(scene.batches()[0].changes_since(hidden), None);
        assert_eq!(scene.instances()[0].color, [0xaa, 0xbb, 0xcc, 3]);
        let shown = scene.batches()[0].revision();
        scene.add(Object::cube(0));
        assert_eq!(scene.batches()[0].changes_since(shown), None);
    }

    #[test]
    fn history_expiration_retains_recent_readers() {
        let mut batch = Batch::new(Geometry::Sphere, 0);
        for i in 0..=LIMIT {
            batch.record(i as u64 + 1, i % 3);
        }
        assert_eq!(batch.changes_since(0), None);
        assert_eq!(
            batch.changes_since(LIMIT as u64),
            Some([LIMIT % 3].as_slice())
        );
        let previous = batch.revision();
        for i in 0..LIMIT * 2 {
            batch.record(previous + 1, i);
        }
        assert_eq!(batch.changes_since(previous), None);
        batch.record(previous + 2, 10);
        batch.record(previous + 3, 10);
        for revision in previous + 1..=previous + 2 {
            assert_eq!(batch.changes_since(revision), Some([10].as_slice()));
        }
    }
}
