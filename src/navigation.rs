//! Four-way grid navigation, independent of model and rendering features.
use std::{cmp::Reverse, collections::BinaryHeap};

/// Editable walkability in integer [x, z] cells. A search uses a snapshot of
/// the current obstacles. Replan when one of the remaining cells is blocked.
pub struct NavGrid {
    width: usize,
    blocked: Vec<bool>,
}

impl NavGrid {
    pub fn new(width: usize, height: usize) -> Result<Self, String> {
        let len = width
            .checked_mul(height)
            .filter(|&n| n > 0 && n <= usize::MAX / size_of::<[usize; 3]>())
            .ok_or("invalid navigation dimensions")?;
        let mut blocked = Vec::new();
        blocked
            .try_reserve_exact(len)
            .map_err(|_| "navigation grid too large")?;
        blocked.resize(len, false);
        Ok(Self { width, blocked })
    }

    fn index(&self, [x, z]: [usize; 2]) -> Option<usize> {
        (x < self.width && z < self.blocked.len() / self.width).then(|| z * self.width + x)
    }

    /// Returns None outside the map.
    pub fn is_blocked(&self, cell: [usize; 2]) -> Option<bool> {
        self.index(cell).map(|index| self.blocked[index])
    }

    pub fn set_blocked(&mut self, cell: [usize; 2], blocked: bool) -> Result<(), String> {
        let i = self.index(cell).ok_or("cell outside navigation grid")?;
        self.blocked[i] = blocked;
        Ok(())
    }

    /// Deterministic shortest path with unit-cost cardinal steps, both endpoints
    /// included. Out-of-grid, blocked or unreachable endpoints return None.
    pub fn path(&self, start: [usize; 2], goal: [usize; 2]) -> Option<Vec<[usize; 2]>> {
        let first = self.index(start)?;
        let last = self.index(goal)?;
        if self.blocked[first] || self.blocked[last] {
            return None;
        }
        let coords = |i: usize| [i % self.width, i / self.width];
        let heuristic = |[x, z]: [usize; 2]| x.abs_diff(goal[0]) + z.abs_diff(goal[1]);
        let mut cost = vec![usize::MAX; self.blocked.len()];
        let mut parent = vec![first; self.blocked.len()];
        let mut open = BinaryHeap::new();
        open.push(Reverse((heuristic(start), 0, first)));
        cost[first] = 0;
        while let Some(Reverse((_, steps, i))) = open.pop() {
            if steps != cost[i] {
                continue;
            }
            if i == last {
                let mut route = vec![goal];
                let mut cursor = last;
                while cursor != first {
                    cursor = parent[cursor];
                    route.push(coords(cursor));
                }
                route.reverse();
                return Some(route);
            }
            let [x, z] = coords(i);
            for cell in [
                [x + 1, z],
                [x, z + 1],
                [x.wrapping_sub(1), z],
                [x, z.wrapping_sub(1)],
            ] {
                let Some(j) = self.index(cell) else { continue };
                if self.blocked[j] || steps + 1 >= cost[j] {
                    continue;
                }
                cost[j] = steps + 1;
                parent[j] = i;
                open.push(Reverse((cost[j] + heuristic(cell), cost[j], j)));
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grid_without_model_features_handles_door_changes() {
        let mut grid = NavGrid::new(3, 2).unwrap();
        assert_eq!(grid.is_blocked([2, 1]), Some(false));
        assert_eq!(grid.is_blocked([3, 1]), None);
        grid.set_blocked([1, 0], true).unwrap();
        let route = || grid.path([0, 0], [2, 0]);
        assert_eq!(route(), Some(vec![[0, 0], [0, 1], [1, 1], [2, 1], [2, 0]]));
        grid.set_blocked([1, 1], true).unwrap();
        assert_eq!(grid.path([0, 0], [2, 0]), None);
        grid.set_blocked([1, 0], false).unwrap();
        assert_eq!(
            grid.path([0, 0], [2, 0]),
            Some(vec![[0, 0], [1, 0], [2, 0]])
        );
    }
}
