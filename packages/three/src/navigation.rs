//! Row-major cell IDs keep QuickJS and Wasm on one packed protocol.
//! The simulation factory does not retain any grids, even when it is dropped first.
use tide3d::navigation::NavGrid;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct Navigation {
    grid: NavGrid,
    width: u32,
    size: u32,
}

impl Navigation {
    pub fn new(width: u32, height: u32) -> Result<Self, String> {
        // Each route has two per-cell scratch arrays. Bound these allocations
        // independently of JS validation, especially on the wasm32 host.
        let size = width
            .checked_mul(height)
            .filter(|n| (1..=1_048_576).contains(n))
            .ok_or("Invalid navigation dimensions")?;
        Ok(Self {
            grid: NavGrid::new(width as usize, height as usize)?,
            width,
            size,
        })
    }
    fn cell(&self, index: u32) -> [usize; 2] {
        [(index % self.width) as usize, (index / self.width) as usize]
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl Navigation {
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(js_name = setBlocked))]
    pub fn set_blocked(&mut self, cells: &[u32], blocked: bool) -> Result<bool, String> {
        if cells.iter().any(|&index| index >= self.size) {
            return Err("Cell outside navigation grid".into());
        }
        let mut changed = false;
        for &index in cells {
            let cell = self.cell(index);
            changed |= self.grid.is_blocked(cell) != Some(blocked);
            self.grid.set_blocked(cell, blocked)?;
        }
        Ok(changed)
    }

    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(js_name = isBlocked))]
    pub fn is_blocked(&self, index: u32) -> bool {
        self.grid.is_blocked(self.cell(index)).unwrap_or(true)
    }

    pub fn path(&self, start: u32, goal: u32) -> Vec<u32> {
        self.grid
            .path(self.cell(start), self.cell(goal))
            .unwrap_or_default()
            .into_iter()
            .map(|[x, z]| z as u32 * self.width + x as u32)
            .collect()
    }
}
