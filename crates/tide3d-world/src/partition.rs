//! Fixed-size XZ cells for streaming around a single viewpoint.
use crate::Vec3;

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
        let radius = self.radius;
        let index = |p| {
            let n = (f64::from(p) / self.size).floor();
            if !(f64::from(i32::MIN + radius)..=f64::from(i32::MAX - radius)).contains(&n) {
                return Err("cell neighborhood outside the supported XZ range");
            }
            Ok(n as i32)
        };
        let x = index(position.x)?;
        let z = index(position.z)?;
        Ok(self.offsets.iter().map(move |offset| Cell {
            x: x + offset.x,
            z: z + offset.z,
        }))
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
}
