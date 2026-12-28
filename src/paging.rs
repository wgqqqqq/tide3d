//! Keep world coordinates in f64 and upload only cell-local geometry.
//! A fixed GPU pool publishes complete pages, with a coarse fallback while
//! finer data is in flight. Submission and rendering stay with the host.
use crate::{
    Vec3,
    world::{Cell, WorldPartition},
};

mod pool;
mod regions;
pub use pool::{PageBudget, PageFrame, PagePool};
pub use regions::{Region, RegionFrame, Regions};

/// Independent representations of one cell. Coarse pages cover the full
/// window. Fine pages are requested only in the inner square.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Detail {
    Coarse,
    Fine,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct PageKey {
    pub cell: Cell,
    pub detail: Detail,
}

/// A grid-aligned origin for one camera. Cell identities stay absolute.
/// All three coordinates rebase while only X and Z affect the stream.
///
/// ```
/// use tide3d::paging::FloatingOrigin;
/// let mut world = FloatingOrigin::new(16., 2, 1).unwrap();
/// let p = [1_000_000_000.125, 1., -1_000_000_000.125];
/// assert!(world.update(p).unwrap());
/// assert_eq!(world.local(p).x, 0.125);
/// assert_eq!(world.absolute(world.local(p)), p);
/// assert_eq!(world.cells().len(), 25);
/// assert_eq!(world.pages().len(), 25 + 9);
/// ```
#[derive(Clone)]
pub struct FloatingOrigin {
    size: f64,
    radius: i32,
    fine: i32,
    origin: [f64; 3],
    offsets: Vec<Cell>,
    cells: Vec<Cell>,
    pages: Vec<PageKey>,
}

impl FloatingOrigin {
    pub fn new(size: f32, radius: u8, fine_radius: u8) -> Result<Self, &'static str> {
        if fine_radius > radius
            || !size.is_finite()
            || size <= 0.
            || !(size * (f32::from(radius) + 1.)).is_finite()
        {
            return Err("expected a finite positive cell scale and fine_radius <= radius");
        }
        // Keep the existing partition's stable nearest-first order. Only
        // relative integer offsets pass through single-precision coordinates.
        let map = WorldPartition::new(1., radius)?;
        let offsets = map.cells(Vec3::ZERO)?.collect();
        let mut view = Self {
            size: f64::from(size),
            radius: i32::from(radius),
            fine: i32::from(fine_radius),
            origin: [0.; 3],
            offsets,
            cells: vec![],
            pages: vec![],
        };
        view.rebuild(Cell { x: 0, z: 0 });
        Ok(view)
    }

    fn rebuild(&mut self, center: Cell) {
        self.cells.clear();
        self.cells.extend(self.offsets.iter().map(|o| Cell {
            x: center.x + o.x,
            z: center.z + o.z,
        }));
        self.pages.clear();
        self.pages.extend(self.cells.iter().map(|&cell| PageKey {
            cell,
            detail: Detail::Coarse,
        }));
        self.pages.extend(
            self.cells
                .iter()
                .zip(&self.offsets)
                .filter(|(_, o)| o.x.abs().max(o.z.abs()) <= self.fine)
                .map(|(&cell, _)| PageKey {
                    cell,
                    detail: Detail::Fine,
                }),
        );
    }

    /// Returns true when the origin moved. Invalid coordinates leave the
    /// previous origin, neighborhood and demand intact.
    pub fn update(&mut self, eye: [f64; 3]) -> Result<bool, &'static str> {
        let indices = eye.map(|x| (x / self.size).floor());
        let valid = f64::from(i32::MIN + self.radius)..=f64::from(i32::MAX - self.radius);
        if !indices.iter().all(|i| valid.contains(i)) {
            return Err("view outside the supported cell range");
        }
        let next = indices.map(|i| i * self.size);
        if next == self.origin {
            return Ok(false);
        }
        let center = Cell {
            x: indices[0] as i32,
            z: indices[2] as i32,
        };
        if center != self.center() {
            self.rebuild(center);
        }
        self.origin = next;
        Ok(true)
    }

    /// Subtract in f64 before converting nearby world positions to f32.
    pub fn local(&self, world: [f64; 3]) -> Vec3 {
        Vec3::from_array(std::array::from_fn(|i| (world[i] - self.origin[i]) as f32))
    }
    pub fn absolute(&self, local: Vec3) -> [f64; 3] {
        std::array::from_fn(|i| self.origin[i] + f64::from(local[i]))
    }
    /// Lower XZ corner on the absolute Y=0 plane, relative to this origin.
    pub fn cell_origin(&self, cell: Cell) -> Vec3 {
        self.local([
            f64::from(cell.x) * self.size,
            0.,
            f64::from(cell.z) * self.size,
        ])
    }
    /// Side length of a square cell in world units.
    pub fn cell_size(&self) -> f32 {
        self.size as f32
    }
    pub fn center(&self) -> Cell {
        self.cells[0]
    }
    /// Absolute cells sorted by distance to the center.
    pub fn cells(&self) -> &[Cell] {
        &self.cells
    }
    /// Prioritize coarse coverage first, then nearby detail.
    pub fn pages(&self) -> &[PageKey] {
        &self.pages
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fine_motion_survives_large_world_coordinates() {
        let mut view = FloatingOrigin::new(16., 2, 1).unwrap();
        let eye = [1_000_000_000.125, 3., -1_000_000_000.125];
        assert!(view.update(eye).unwrap());
        assert_eq!(view.local(eye), Vec3::new(0.125, 3., 15.875));
        assert_eq!(view.absolute(view.local(eye)), eye);
        assert_eq!(
            view.center(),
            Cell {
                x: 62_500_000,
                z: -62_500_001
            }
        );
        assert_eq!(view.cell_origin(view.cells()[1]), Vec3::new(0., 0., -16.));
        let mut next = eye;
        next[0] += 0.25;
        assert_eq!(next[0] as f32, eye[0] as f32);
        assert!(!view.update(next).unwrap());
        assert_eq!(view.local(next) - view.local(eye), Vec3::X * 0.25);
    }

    #[test]
    fn rebase_keeps_world_keys_and_rejects_overflow() {
        let mut view = FloatingOrigin::new(32., 2, 1).unwrap();
        let start = view.pages().to_vec();
        assert_eq!(start.len(), 25 + 9);
        assert!(start[..25].iter().all(|p| p.detail == Detail::Coarse));
        assert!(start[25..].iter().all(|p| p.detail == Detail::Fine));
        assert_eq!(start[25].cell, start[0].cell);
        assert!(view.update([0., -0.25, 0.]).unwrap());
        assert_eq!(view.cell_origin(view.center()), Vec3::Y * 32.);
        assert_eq!(view.pages(), start);
        assert!(view.update([-0.125, 0., -32.]).unwrap());
        assert_eq!(view.center(), Cell { x: -1, z: -1 });
        for x in [f64::NAN, f64::INFINITY, f64::from(i32::MAX) * 32.] {
            assert!(view.update([x, 0., 0.]).is_err());
            assert_eq!(view.center(), Cell { x: -1, z: -1 });
        }
        assert!(view.update([0.; 3]).unwrap());
        assert_eq!(view.pages(), start);
        assert!(FloatingOrigin::new(16., 1, 2).is_err());
        assert!(FloatingOrigin::new(0., 0, 0).is_err());
    }
}
