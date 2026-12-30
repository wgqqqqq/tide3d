//! Fixed-size XZ cells for streaming around a single viewpoint.
use crate::Vec3;
use std::collections::BTreeMap;

/// A world-space cell, independent of the current view and of slot reuse.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Cell {
    pub x: i32,
    pub z: i32,
}

/// A square of cells in nearest-first order. Offsets are sorted once.
/// Moving within a cell keeps the same order, avoiding priority churn.
///
/// ```
/// use tide3d_world::{Cell, Vec3, WorldPartition};
/// let map = WorldPartition::new(16., 2).unwrap();
/// let mut cells = map.cells(Vec3::new(-0.1, 7., 16.)).unwrap();
/// assert_eq!(cells.len(), 25);
/// assert_eq!(cells.next(), Some(Cell { x: -1, z: 1 }));
/// ```
pub struct WorldPartition {
    size: f64,
    radius: i32,
    offsets: Vec<Cell>,
}

impl WorldPartition {
    /// Side length is in world units. Radius is in cells, including diagonals.
    pub fn new(size: f32, radius: u8) -> Result<Self, &'static str> {
        if !size.is_finite() || size <= 0. {
            return Err("expected a finite positive cell size");
        }
        let r = i32::from(radius);
        let mut offsets: Vec<_> = (-r..=r)
            .flat_map(|z| (-r..=r).map(move |x| Cell { x, z }))
            .collect();
        offsets.sort_unstable_by_key(|c| (c.x * c.x + c.z * c.z, c.z, c.x));
        Ok(Self {
            size: f64::from(size),
            radius: r,
            offsets,
        })
    }

    /// The center cell comes first, then increasing squared distance between
    /// cell centers. Ties resolve by Z then X. Reject an unrepresentable
    /// neighborhood instead of wrapping or merging distinct coordinates.
    pub fn cells(
        &self,
        position: Vec3,
    ) -> Result<impl ExactSizeIterator<Item = Cell> + Clone + '_, &'static str> {
        let Cell { x, z } = locate(
            [f64::from(position.x), f64::from(position.z)],
            self.size,
            [0.; 2],
            self.radius,
        )?;
        Ok(self.offsets.iter().map(move |offset| Cell {
            x: x + offset.x,
            z: z + offset.z,
        }))
    }
}

fn locate(point: [f64; 2], size: f64, origin: [f64; 2], radius: i32) -> Result<Cell, &'static str> {
    let index = |i: usize| {
        let n = ((point[i] - origin[i]) / size).floor();
        if !(f64::from(i32::MIN + radius)..=f64::from(i32::MAX - radius)).contains(&n) {
            return Err("cell neighborhood outside the supported XZ range");
        }
        Ok(n as i32)
    };
    Ok(Cell {
        x: index(0)?,
        z: index(1)?,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CellDetail {
    Near,
    Far,
}

/// A square in cell space. No near radius means proxies only.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CellView {
    center: Cell,
    near: Option<u8>,
    far: u8,
}

impl CellView {
    fn detail(self, cell: Cell) -> Option<CellDetail> {
        let distance = self
            .center
            .x
            .abs_diff(cell.x)
            .max(self.center.z.abs_diff(cell.z));
        if self.near.is_some_and(|r| distance <= u32::from(r)) {
            Some(CellDetail::Near)
        } else if distance <= u32::from(self.far) {
            Some(CellDetail::Far)
        } else {
            None
        }
    }
}

/// Static point index shared by any number of independently tracked views.
/// Stores only source ordinals. Entities and assets outlive or retire independently.
pub struct PartitionIndex {
    size: f64,
    origin: [f64; 2],
    buckets: BTreeMap<Cell, Vec<usize>>,
}

impl PartitionIndex {
    pub fn new(size: f64, origin: [f64; 2], items: &[[f64; 2]]) -> Result<Self, &'static str> {
        if !size.is_finite() || size <= 0. || !origin.iter().all(|x| x.is_finite()) {
            return Err("Invalid partition size or origin");
        }
        let mut buckets = BTreeMap::<_, Vec<_>>::new();
        for (ordinal, &point) in items.iter().enumerate() {
            buckets
                .entry(locate(point, size, origin, 0)?)
                .or_default()
                .push(ordinal);
        }
        Ok(Self {
            size,
            origin,
            buckets,
        })
    }

    pub fn cell_at(&self, point: [f64; 2]) -> Result<Cell, &'static str> {
        locate(point, self.size, self.origin, 0)
    }

    pub fn view(
        &self,
        point: [f64; 2],
        near: Option<u8>,
        far: u8,
    ) -> Result<CellView, &'static str> {
        if near.is_some_and(|n| n > far) {
            return Err("Near radius exceeds far radius");
        }
        Ok(CellView {
            center: locate(point, self.size, self.origin, i32::from(far))?,
            near,
            far,
        })
    }

    // Visit occupied cells only, ordered by X then Z. Distant items and
    // empty space cost no per-object work, even after a camera teleport.
    fn visit(&self, view: CellView, mut emit: impl FnMut(Cell, &[usize])) {
        let Cell { x, z } = view.center;
        let r = i32::from(view.far);
        for x in x - r..=x + r {
            let min = Cell { x, z: z - r };
            let max = Cell { x, z: z + r };
            for (&cell, items) in self.buckets.range(min..=max) {
                emit(cell, items);
            }
        }
    }

    /// Emit a new tier once per changed cell. A departure has no detail or
    /// ordinals. Commit the new view only after its replacements mount.
    pub fn changes(
        &self,
        previous: Option<CellView>,
        next: CellView,
        mut emit: impl FnMut(Cell, Option<CellDetail>, &[usize]),
    ) {
        if previous == Some(next) {
            return;
        }
        self.visit(next, |cell, items| {
            let detail = next.detail(cell);
            if previous.and_then(|v| v.detail(cell)) != detail {
                emit(cell, detail, items);
            }
        });
        if let Some(previous) = previous {
            self.visit(previous, |cell, _| {
                if next.detail(cell).is_none() {
                    emit(cell, None, &[]);
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn crossing_the_origin_and_reversing_preserves_keys_and_priority() {
        let map = WorldPartition::new(10., 1).unwrap();
        let collect = |x| {
            map.cells(Vec3::new(x, 5., -10.))
                .unwrap()
                .collect::<Vec<_>>()
        };
        let a = collect(-0.01);
        assert_eq!(a, collect(-10.));
        assert_eq!(
            &a[..5],
            &[
                Cell { x: -1, z: -1 },
                Cell { x: -1, z: -2 },
                Cell { x: -2, z: -1 },
                Cell { x: 0, z: -1 },
                Cell { x: -1, z: 0 },
            ]
        );
        let b = collect(0.);
        assert_eq!(b[0], Cell { x: 0, z: -1 });
        assert_eq!(a.iter().filter(|c| b.contains(c)).count(), 6);
        assert_eq!(collect(-0.01), a);
    }
    #[test]
    fn invalid_positions_and_ranges_cannot_alias_cells() {
        for size in [0., -1., f32::NAN, f32::INFINITY] {
            assert!(WorldPartition::new(size, 1).is_err());
        }
        let map = WorldPartition::new(1., 1).unwrap();
        for x in [f32::NAN, f32::INFINITY, i32::MIN as f32, f32::MAX] {
            assert!(map.cells(Vec3::new(x, 0., 0.)).is_err());
        }
        let single = WorldPartition::new(1., 0).unwrap();
        assert_eq!(single.cells(Vec3::X * i32::MIN as f32).unwrap().len(), 1);
    }

    #[test]
    fn sparse_manifest_changes_only_the_occupied_cells_and_keeps_input_order() {
        let index = PartitionIndex::new(
            10.,
            [-5., -5.],
            &[
                [6., 0.],
                [-5., 0.],
                [-5.1, 0.],
                [8., 0.],
                [24., 0.],
                [1e9, 0.],
            ],
        )
        .unwrap();
        let a = index.view([-5., 0.], Some(0), 1).unwrap();
        let b = index.view([5., 0.], Some(0), 1).unwrap();
        let mut changes = Vec::new();
        index.changes(None, a, |cell, tier, ids| {
            changes.push((cell.x, tier, ids.to_vec()))
        });
        use CellDetail::{Far, Near};
        assert_eq!(
            changes,
            [
                (-1, Some(Far), vec![2]),
                (0, Some(Near), vec![1]),
                (1, Some(Far), vec![0, 3])
            ]
        );
        index.changes(
            Some(a),
            index.view([4.9, 0.], Some(0), 1).unwrap(),
            |_, _, _| panic!(),
        );
        changes.clear();
        index.changes(Some(a), b, |cell, tier, ids| {
            changes.push((cell.x, tier, ids.to_vec()))
        });
        assert_eq!(
            changes,
            [
                (0, Some(Far), vec![1]),
                (1, Some(Near), vec![0, 3]),
                (2, Some(Far), vec![4]),
                (-1, None, vec![])
            ]
        );
        changes.clear();
        let far_only = index.view([5., 0.], None, 1).unwrap();
        index.changes(Some(b), far_only, |cell, tier, ids| {
            changes.push((cell.x, tier, ids.to_vec()))
        });
        assert_eq!(changes, [(1, Some(Far), vec![0, 3])]);
    }

    #[test]
    fn invalid_cells_never_alias_a_valid_activation() {
        assert!(PartitionIndex::new(0., [0.; 2], &[]).is_err());
        assert!(PartitionIndex::new(1., [0.; 2], &[[f64::NAN, 0.]]).is_err());
        let p = PartitionIndex::new(1., [0.; 2], &[]).unwrap();
        assert!(p.view([0.; 2], Some(2), 1).is_err());
        assert!(p.view([f64::from(i32::MAX), 0.], None, 1).is_err());
        assert_eq!(p.cell_at([-0.5, 0.]).unwrap(), Cell { x: -1, z: 0 });
    }
}
