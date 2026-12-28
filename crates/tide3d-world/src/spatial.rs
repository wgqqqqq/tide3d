//! A lazily allocated XZ grid. Every live slot is in exactly one cell.
use crate::{Entity, Slot, Vec3, World};
use std::collections::HashMap;

const CELL_WIDTH: f64 = 8.;
const MIN_SLOTS: usize = 128;
type Cell = [i32; 2];

fn cell(x: f64, z: f64) -> Cell {
    // Saturation can group distant centers into one bucket. The exact check
    // still uses world coordinates, including beyond i32 cell addresses.
    [
        (x / CELL_WIDTH).floor() as i32,
        (z / CELL_WIDTH).floor() as i32,
    ]
}
fn key(p: Vec3) -> Cell {
    cell(p.x.into(), p.z.into())
}

#[derive(Default)]
pub(super) struct Grid {
    cells: HashMap<Cell, Vec<usize>>,
    // The position of a slot inside its bucket, for constant-time swap removal.
    offsets: Vec<usize>,
}

impl Grid {
    fn build(slots: &[Slot]) -> Self {
        let mut grid = Self {
            offsets: vec![0; slots.len()],
            ..Self::default()
        };
        for (index, slot) in slots.iter().enumerate() {
            if let Some(body) = slot.body {
                grid.insert(index, body.position);
            }
        }
        grid
    }

    pub(super) fn insert(&mut self, index: usize, pos: Vec3) {
        let cell = self.cells.entry(key(pos)).or_default();
        if index == self.offsets.len() {
            self.offsets.push(cell.len());
        } else {
            self.offsets[index] = cell.len();
        }
        cell.push(index);
    }

    pub(super) fn remove(&mut self, index: usize, pos: Vec3) {
        let address = key(pos);
        let cell = self.cells.get_mut(&address).unwrap();
        let offset = self.offsets[index];
        let removed = cell.swap_remove(offset);
        debug_assert_eq!(removed, index);
        if let Some(&moved) = cell.get(offset) {
            self.offsets[moved] = offset;
        }
        if cell.is_empty() {
            self.cells.remove(&address);
        }
    }

    pub(super) fn relocate(&mut self, index: usize, from: Vec3, to: Vec3) {
        if key(from) != key(to) {
            self.remove(index, from);
            self.insert(index, to);
        }
    }
}

impl World {
    /// Live actors, triggers and obstacles whose centers are within the closed XZ
    /// disk, in slot order. Ignores height and shape radii. Negative radii and
    /// nonfinite arguments give an empty slice. The world owns the result buffer.
    ///
    /// ```
    /// use tide3d_world::{Shape, Vec3, World};
    /// let mut world = World::new([-50., -50.], [50., 50.]);
    /// let boat = world.spawn(Vec3::ZERO, Shape::Actor);
    /// let beacon = world.spawn(Vec3::new(3., 20., 4.), Shape::Trigger { radius: 1. });
    /// assert_eq!(world.nearby(Vec3::ZERO, 5.), &[boat, beacon]);
    /// ```
    pub fn nearby(&mut self, center: Vec3, radius: f32) -> &[Entity] {
        self.neighbors.clear();
        if !center.is_finite() || !radius.is_finite() || radius < 0. {
            return &self.neighbors;
        }
        let (x, z, r) = (f64::from(center.x), f64::from(center.z), f64::from(radius));
        let mut test = |index: usize| {
            let slot = &self.slots[index];
            let Some(body) = slot.body else { return };
            let dx = f64::from(body.position.x) - x;
            let dz = f64::from(body.position.z) - z;
            if dx * dx + dz * dz <= r * r {
                self.neighbors.push(Entity {
                    owner: self.id,
                    index,
                    generation: slot.generation,
                });
            }
        };
        let lo = cell(x - r, z - r);
        let hi = cell(x + r, z + r);
        let span = |axis: usize| i64::from(hi[axis]) - i64::from(lo[axis]) + 1;
        // A huge query may span the entire i32 grid. Never iterate more
        // empty buckets than a scan of the allocated slots would cost.
        let cells = span(0).saturating_mul(span(1));
        if self.slots.len() < MIN_SLOTS || cells > (self.slots.len() / 8) as i64 {
            for index in 0..self.slots.len() {
                test(index);
            }
        } else {
            let grid = self.grid.get_or_insert_with(|| Grid::build(&self.slots));
            for x in lo[0]..=hi[0] {
                for z in lo[1]..=hi[1] {
                    if let Some(indices) = grid.cells.get(&[x, z]) {
                        for &index in indices {
                            test(index);
                        }
                    }
                }
            }
            self.neighbors.sort_unstable_by_key(|entity| entity.index);
        }
        &self.neighbors
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Shape;

    fn fill(world: &mut World) {
        for i in 0..MIN_SLOTS {
            world.spawn(
                Vec3::new(30.0, 0., i as f32),
                Shape::Trigger { radius: 0.1 },
            );
        }
    }

    #[test]
    fn includes_boundary_and_uses_centers_only() {
        let mut world = World::new([-10., -10.], [10., 10.]);
        let actor = world.spawn(Vec3::Y, Shape::Actor);
        let obstacle = world.spawn(
            Vec3::new(-3., 2., -4.),
            Shape::Obstacle {
                x_radius: 2.,
                z_radius: 1.,
            },
        );
        world.spawn(Vec3::X * 6., Shape::Trigger { radius: 5. });
        assert_eq!(world.nearby(Vec3::ZERO, 5.), &[actor, obstacle]);
        assert_eq!(world.nearby(Vec3::ZERO, 0.), &[actor]);
        for radius in [-1., f32::INFINITY, f32::NAN] {
            assert!(world.nearby(Vec3::ZERO, radius).is_empty());
        }
        assert!(world.nearby(Vec3::NAN, 5.).is_empty());
        assert!(world.grid.is_none());
        fill(&mut world);
        assert_eq!(world.nearby(Vec3::ZERO, 5.), &[actor, obstacle]);
        assert!(world.grid.is_some());
    }

    #[test]
    fn grid_follows_teleports_steps_and_recycled_slots() {
        let mut world = World::new([-100., -100.], [100., 100.]);
        let actor = world.spawn(Vec3::ZERO, Shape::Actor);
        let gate = world.spawn(Vec3::X, Shape::Trigger { radius: 0.1 });
        let wall = world.spawn(
            Vec3::X * 9.,
            Shape::Obstacle {
                x_radius: 0.1,
                z_radius: 0.1,
            },
        );
        fill(&mut world);
        assert_eq!(world.nearby(Vec3::ZERO, 1.), &[actor, gate]);
        assert_eq!(
            world.move_by(actor, Vec3::X * 10.).unwrap().blocked_by,
            Some(wall)
        );
        assert_eq!(world.nearby(Vec3::ZERO, 0.), &[actor]);
        assert!(world.despawn(wall));
        assert_eq!(world.step(actor, Vec3::X * 600.).unwrap().entered, &[gate]);
        assert_eq!(world.nearby(Vec3::ZERO, 1.), &[gate]);
        let at = world.position(actor).unwrap();
        assert_eq!(world.nearby(at, 0.), &[actor]);
        let new = world.spawn(Vec3::ZERO, Shape::Actor);
        assert_eq!(wall.index, new.index);
        let foreign = World::new([-1., -1.], [1., 1.]).spawn(Vec3::ZERO, Shape::Actor);
        for invalid in [foreign, wall] {
            assert!(!world.despawn(invalid));
            assert!(!world.teleport(invalid, Vec3::ZERO));
        }
        assert!(world.teleport(actor, Vec3::ZERO));
        assert_eq!(world.nearby(Vec3::ZERO, 1.), &[actor, gate, new]);
        assert!(world.nearby(at, 0.).is_empty());
        assert!(world.despawn(gate));
        assert!(world.despawn(new));
        assert_eq!(world.nearby(Vec3::ZERO, 1.), &[actor]);
    }

    #[test]
    fn huge_ranges_and_extreme_positions_are_bounded() {
        let mut world = World::new([-f32::MAX; 2], [f32::MAX; 2]);
        fill(&mut world);
        let far = world.spawn(Vec3::X * f32::MAX, Shape::Actor);
        world.spawn(Vec3::X * (f32::MAX * 0.5), Shape::Actor);
        assert_eq!(world.nearby(Vec3::ZERO, f32::MAX).len(), MIN_SLOTS + 2);
        assert!(world.grid.is_none());
        assert_eq!(world.nearby(Vec3::X * f32::MAX, 0.), &[far]);
        assert!(world.grid.is_some());
        assert!(world.nearby(Vec3::X * -f32::MAX, f32::MAX * 0.5).is_empty());
    }

    #[test]
    fn indexed_queries_match_a_linear_oracle_after_edits() {
        let mut world = World::new([-500.; 2], [500.; 2]);
        let mut ids = Vec::new();
        for i in 0..4096 {
            let p = Vec3::new(
                (i * 13 % 257) as f32 - 128.,
                23.,
                (i * 41 % 193) as f32 - 96.,
            );
            ids.push(world.spawn(p, Shape::Actor));
        }
        for turn in 0..200 {
            let center = Vec3::new(
                (turn * 37 % 157) as f32 - 78.,
                0.,
                (turn * 193 % 227) as f32 - 113.,
            );
            let index = (turn * 191) % ids.len();
            if turn % 3 == 0 {
                assert!(world.despawn(ids[index]));
                ids[index] = world.spawn(center, Shape::Actor);
            } else {
                assert!(world.teleport(ids[index], center));
            }
            let r = [0., 1., 7.25, 16., 52., 1000.][turn % 6];
            let expected = ids
                .iter()
                .copied()
                .filter(|&id| {
                    let p = world.position(id).unwrap() - center;
                    f64::from(p.x).hypot(f64::from(p.z)) <= f64::from(r)
                })
                .collect::<Vec<_>>();
            assert_eq!(world.nearby(center, r), expected);
        }
    }
}
