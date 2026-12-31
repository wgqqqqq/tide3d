//! A native transform binding owns the entire local pose. The scanner and
//! explicit script reads observe the same last successful graph publication.
//! No scene node, traversal slot, JS reference or renderer is retained here.

use super::scalar;
use std::{
    cell::RefCell,
    collections::BTreeMap,
    rc::{Rc, Weak},
    sync::atomic::{AtomicU32, Ordering},
};
use tide3d::{BehaviorUpdate, transform_tree::Transform};

// IDs are allocated once in contiguous ranges. Never wrap to a stale handle
// when a graph is dropped, another runtime starts or a scene is rebuilt.
static NEXT: AtomicU32 = AtomicU32::new(1);

struct PoseMeta {
    revision: u64,
    dirty_rotation: bool,
    #[cfg(any(target_arch = "wasm32", test))]
    dirty_matrix: bool,
}

struct PoseTable {
    revision: u64,
    // Flat [x, y, z, rx, ry, rz, sx, sy, sz, qx, qy, qz, qw] per pose so Wasm
    // can expose read-only linear memory directly without per-read allocation.
    values: Vec<[f64; 13]>,
    meta: Vec<PoseMeta>,
    #[cfg(any(target_arch = "wasm32", test))]
    matrices: Vec<f64>,
    #[cfg(any(target_arch = "wasm32", test))]
    dirty_matrices: Vec<usize>,
}

fn transform_values(values: [f64; 13]) -> Transform {
    let [x, y, z, _, _, _, sx, sy, sz, qx, qy, qz, qw] = values;
    Transform {
        parent: None,
        translation: [x, y, z],
        quaternion: [qx, qy, qz, qw],
        scale: [sx, sy, sz],
    }
}

impl PoseTable {
    fn transform(&self, index: usize) -> Transform {
        transform_values(self.values[index])
    }

    fn compose_rotation(&mut self, index: usize) {
        // Match the operation order of Quaternion.setFromEuler (XYZ).
        let [_, _, _, x, y, z, ..] = self.values[index];
        let [cx, cy, cz] = [x, y, z].map(|a| (a * 0.5).cos());
        let [sx, sy, sz] = [x, y, z].map(|a| (a * 0.5).sin());
        self.values[index][9..].copy_from_slice(&[
            sx * cy * cz + cx * sy * sz,
            cx * sy * cz - sx * cy * sz,
            cx * cy * sz + sx * sy * cz,
            cx * cy * cz - sx * sy * sz,
        ]);
        self.meta[index].dirty_rotation = false;
    }

    // Incrementally update only rows whose pose changed since the last refresh.
    // All matrix composition shares the native TransformTree implementation.
    #[cfg(any(target_arch = "wasm32", test))]
    fn refresh_matrices(&mut self) -> &[f64] {
        let count = self.values.len();
        if self.matrices.len() != count * 16 {
            self.matrices.resize(count * 16, 0.);
            for ((dst, &values), meta) in self
                .matrices
                .as_chunks_mut::<16>()
                .0
                .iter_mut()
                .zip(&self.values)
                .zip(&mut self.meta)
            {
                *dst = transform_values(values).local();
                meta.dirty_matrix = false;
            }
            self.dirty_matrices.clear();
        } else {
            let dirty = std::mem::take(&mut self.dirty_matrices);
            for row in dirty {
                let local = transform_values(self.values[row]).local();
                self.matrices[row * 16..][..16].copy_from_slice(&local);
                self.meta[row].dirty_matrix = false;
            }
        }
        &self.matrices
    }
}

type Rows = RefCell<PoseTable>;
thread_local! {
    static GRAPHS: RefCell<BTreeMap<u32, Weak<Rows>>> =
        const { RefCell::new(BTreeMap::new()) };
}

/// Read a native local pose on the graph's owning thread. The scene sets
/// its parent separately, so this also works after reparenting.
pub fn pose(id: u32) -> Option<Transform> {
    GRAPHS.with_borrow(|graphs| {
        let (&first, graph) = graphs.range(..=id).next_back()?;
        let rows = graph.upgrade()?;
        let table = rows.borrow();
        let index = (id - first) as usize;
        (index < table.values.len()).then(|| table.transform(index))
    })
}

/// Batched pose lookup that resolves one graph entry per contiguous range of
/// pose handles instead of searching the thread-local map per object.
pub struct PoseLookup<'a> {
    graphs: &'a BTreeMap<u32, Weak<Rows>>,
    cached: Option<(u32, u32, Rc<Rows>)>,
}

impl PoseLookup<'_> {
    fn resolve(&mut self, id: u32) -> Option<(usize, &Rc<Rows>)> {
        let hit = self
            .cached
            .as_ref()
            .is_some_and(|&(first, end, _)| id >= first && id < end);
        if !hit {
            let (&first, graph) = self.graphs.range(..=id).next_back()?;
            let rows = graph.upgrade()?;
            let len = rows.borrow().values.len() as u32;
            let end = first.checked_add(len)?;
            if id >= end {
                return None;
            }
            self.cached = Some((first, end, rows));
        }
        let (first, _, rows) = self.cached.as_ref()?;
        Some(((id - *first) as usize, rows))
    }

    /// Return the local transform and per-pose publication revision.
    pub fn get(&mut self, id: u32) -> Option<(Transform, u64)> {
        let (index, rows) = self.resolve(id)?;
        let table = rows.borrow();
        Some((table.transform(index), table.meta[index].revision))
    }

    /// Return the pose's local column-major matrix, reusing the cached Wasm
    /// matrix when already up to date.
    pub fn local_matrix(&mut self, id: u32) -> Option<[f64; 16]> {
        let (index, rows) = self.resolve(id)?;
        let table = rows.borrow();
        #[cfg(any(target_arch = "wasm32", test))]
        if !table.meta[index].dirty_matrix && table.matrices.len() == table.values.len() * 16 {
            return Some(table.matrices[index * 16..][..16].try_into().unwrap());
        }
        Some(table.transform(index).local())
    }
}

/// Execute a synchronous batch of pose lookups while borrowing the graph map once.
pub fn with_poses<R>(f: impl FnOnce(&mut PoseLookup<'_>) -> R) -> R {
    GRAPHS.with_borrow(|graphs| {
        let mut lookup = PoseLookup {
            graphs,
            cached: None,
        };
        f(&mut lookup)
    })
}

pub(super) struct Bindings {
    first: u32,
    rows: Rc<Rows>,
    // For each output, its one pose component or None for ordinary JS setters.
    destinations: Vec<Option<(usize, usize)>>,
    rotations: Vec<usize>,
}

impl Bindings {
    /// Each row contains 13 initial values followed by nine output indices
    /// in position, Euler and scale order. A -1 leaves that component fixed.
    pub fn new(data: &[f64], output_count: usize) -> Result<(Self, Vec<u32>), &'static str> {
        let (layout, rest) = data.as_chunks::<22>();
        if !rest.is_empty() || layout.is_empty() || layout.len() > output_count {
            return Err("Invalid behavior pose layout");
        }
        let mut values = Vec::with_capacity(layout.len());
        let mut meta = Vec::with_capacity(layout.len());
        let mut destinations = vec![None; output_count];
        for (i, row) in layout.iter().enumerate() {
            let (fields, channels) = row.split_first_chunk::<13>().unwrap();
            if !fields.iter().all(|n| n.is_finite()) || channels.iter().all(|&c| c == -1.) {
                return Err("Invalid behavior pose");
            }
            for (field, &channel) in channels.iter().enumerate() {
                if channel != -1. {
                    let output = scalar::index(channel, output_count)?;
                    if destinations[output].replace((i, field)).is_some() {
                        return Err("Duplicate behavior pose output");
                    }
                }
            }
            values.push(*fields);
            meta.push(PoseMeta {
                revision: 1,
                dirty_rotation: false,
                #[cfg(any(target_arch = "wasm32", test))]
                dirty_matrix: true,
            });
        }
        let count = values.len() as u32; // bounded by the graph's output limit
        let first = NEXT
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
                n.checked_add(count)
            })
            .map_err(|_| "Behavior pose handles exhausted")?;
        let table = PoseTable {
            revision: 1,
            values,
            meta,
            #[cfg(any(target_arch = "wasm32", test))]
            matrices: Vec::new(),
            #[cfg(any(target_arch = "wasm32", test))]
            dirty_matrices: Vec::new(),
        };
        let rows = Rc::new(RefCell::new(table));
        GRAPHS.with_borrow_mut(|graphs| graphs.insert(first, Rc::downgrade(&rows)));
        let ids = (first..first + count).collect();
        Ok((
            Self {
                first,
                rows,
                destinations,
                rotations: Vec::new(),
            },
            ids,
        ))
    }

    /// Copy or read all local matrices after updating only changed poses.
    #[cfg(any(target_arch = "wasm32", test))]
    pub fn with_matrices<R>(&mut self, f: impl FnOnce(&[f64]) -> R) -> R {
        self.rows.borrow_mut().refresh_matrices();
        let table = self.rows.borrow();
        f(&table.matrices)
    }

    /// Byte pointer to the contiguous flat `[f64; 13]` pose table in Wasm memory.
    #[cfg(target_arch = "wasm32")]
    pub fn values_ptr(&self) -> usize {
        self.rows.borrow().values.as_ptr() as usize
    }

    pub fn read(&self, id: u32) -> Option<[f64; 13]> {
        let index = id.checked_sub(self.first)? as usize;
        self.rows.borrow().values.get(index).copied()
    }

    // All validation happens at binding time and in the scalar graph before
    // this commit. No user code runs while applying its changed outputs.
    pub fn publish(&mut self, update: BehaviorUpdate<'_>) -> Vec<f64> {
        let mut packet = vec![
            2.,
            update.evaluated_nodes as f64,
            update.changes.len() as f64,
            0.,
        ];
        let mut table = self.rows.borrow_mut();
        let next_revision = table.revision.wrapping_add(1).max(1);
        let mut changed_any = false;
        for &(output, value) in update.changes {
            if let Some((row, field)) = self.destinations[output] {
                table.values[row][field] = value;
                let meta = &mut table.meta[row];
                meta.revision = next_revision;
                if (3..6).contains(&field) && !meta.dirty_rotation {
                    meta.dirty_rotation = true;
                    self.rotations.push(row);
                }
                #[cfg(any(target_arch = "wasm32", test))]
                if !meta.dirty_matrix {
                    meta.dirty_matrix = true;
                    table.dirty_matrices.push(row);
                }
                changed_any = true;
                packet[3] += 1.;
            } else {
                packet.extend([output as f64, value]);
            }
        }
        if changed_any {
            table.revision = next_revision;
        }
        for row in self.rotations.drain(..) {
            table.compose_rotation(row);
        }
        packet
    }
}

impl Drop for Bindings {
    fn drop(&mut self) {
        let _ = GRAPHS.try_with(|graphs| graphs.borrow_mut().remove(&self.first));
    }
}

#[cfg(test)]
mod tests {
    use super::super::{BehaviorGraph, pose};

    const PROGRAM: &[f64] = &[1., 1., 1., 0., 0., 2., 0., 0., 12., 1., 0.];
    const BASE: [f64; 22] = [
        1., 2., 3., 0.1, 0.2, 0.3, 4., 5., 6., 0., 1., 0., 0., -1., -1., -1., -1., -1., -1., -1.,
        -1., -1.,
    ];

    #[test]
    fn matrix_batch_uses_same_local_values_after_skipped_updates() {
        let mut graph = BehaviorGraph::new(PROGRAM, &[0, 1]).unwrap();
        let mut a = BASE;
        let mut b = BASE;
        a[13] = 0.;
        b[17] = 1.;
        let ids = graph.configure_poses(&[a, b].concat()).unwrap();
        for t in [2., 3., 0.45] {
            graph.update(t, &[t * 2.]).unwrap();
        }
        graph.poses.as_mut().unwrap().with_matrices(|matrices| {
            assert_eq!(matrices.len(), 32);
            for (i, id) in ids.into_iter().enumerate() {
                assert_eq!(matrices[i * 16..][..16], pose(id).unwrap().local());
            }
        });
    }

    #[test]
    fn direct_pose_uses_only_committed_outputs_and_preserves_unbound_fields() {
        // Time drives x, sqrt(input) drives scale, input goes to an ordinary setter.
        let mut graph = BehaviorGraph::new(PROGRAM, &[0, 1, 2]).unwrap();
        let mut a = BASE;
        let mut b = BASE;
        a[13] = 0.;
        b[21] = 2.;
        let ids = graph.configure_poses(&[a, b].concat()).unwrap();
        let [a, b] = ids[..] else { panic!() };
        assert_eq!(pose(a).unwrap().translation, [1., 2., 3.]);
        assert_eq!(graph.read_pose(b).unwrap(), BASE[..13]);
        assert_eq!(graph.update(7., &[4.]).unwrap(), [2., 3., 3., 2., 1., 4.]);
        assert_eq!(pose(a).unwrap().translation, [7., 2., 3.]);
        assert_eq!(pose(b).unwrap().scale, [4., 5., 2.]);
        assert_eq!(pose(b).unwrap().quaternion, [0., 1., 0., 0.]);
        assert!(graph.update(8., &[-1.]).is_err());
        assert_eq!(pose(a).unwrap().translation, [7., 2., 3.]);
        assert_eq!(graph.read_pose(b).unwrap()[8], 2.);
        assert_eq!(graph.update(7., &[4.]).unwrap(), [2., 0., 0., 0.]);
        assert_eq!(graph.update(-0., &[4.]).unwrap(), [2., 1., 1., 1.]);
        assert!(pose(a).unwrap().translation[0].is_sign_negative());
    }

    #[test]
    fn euler_channels_compose_one_xyz_quaternion_after_all_edits() {
        let mut graph =
            BehaviorGraph::new(&[1., 2., 1., 0., 0., 2., 0., 0., 2., 1., 0.], &[0, 1, 2]).unwrap();
        let mut row = BASE;
        row[16..19].copy_from_slice(&[1., 2., 0.]);
        let id = graph.configure_poses(&row).unwrap()[0];
        assert_eq!(graph.update(0.25, &[0.75, -0.5]).unwrap(), [2., 3., 3., 3.]);
        // three.js r188 Quaternion.setFromEuler(new Euler(0.75, -0.5, 0.25))
        let expected = [
            0.32341553578871585,
            -0.27266040266973035,
            0.022494047431800723,
            0.9058436475775575,
        ];
        let q = pose(id).unwrap().quaternion;
        for (a, b) in q.into_iter().zip(expected) {
            assert!((a - b).abs() < 1e-15);
        }
        assert_eq!(graph.read_pose(id).unwrap()[9..], q);
    }

    #[test]
    fn configuration_is_atomic_and_pose_ids_never_alias_another_graph() {
        let mut graph = BehaviorGraph::new(PROGRAM, &[0, 1]).unwrap();
        let mut row = BASE;
        row[13] = 0.;
        for invalid in [&[][..], &BASE[..], &row[..21], &[row, row].concat()] {
            assert!(graph.configure_poses(invalid).is_err());
        }
        for (field, n) in [
            (9, f64::NAN),
            (13, f64::INFINITY),
            (13, 0.5),
            (13, 2.),
            (13, -2.),
            (14, 0.),
        ] {
            let mut invalid = row;
            invalid[field] = n;
            assert!(graph.configure_poses(&invalid).is_err());
        }
        let id = graph.configure_poses(&row).unwrap()[0];
        assert!(graph.configure_poses(&row).is_err());
        assert_ne!(id, 0);
        assert_eq!(pose(0), None);
        let mut other = BehaviorGraph::new(PROGRAM, &[0]).unwrap();
        let extra = other.configure_poses(&row).unwrap()[0];
        assert!(extra > id);
        assert!(other.read_pose(id).is_none());
        assert!(graph.read_pose(extra).is_none());
        drop(other);
        assert_eq!(pose(extra), None);
        assert!(pose(id).is_some());
        drop(graph);
        assert_eq!(pose(id), None);
        let mut started = BehaviorGraph::new(PROGRAM, &[0]).unwrap();
        started.update(0., &[4.]).unwrap();
        assert!(started.configure_poses(&row).is_err());
    }

    #[test]
    fn incremental_matrix_refresh_and_batched_lookup_track_revisions() {
        let mut g1 = BehaviorGraph::new(PROGRAM, &[0, 1]).unwrap();
        let mut g2 = BehaviorGraph::new(PROGRAM, &[0]).unwrap();
        let mut a = BASE;
        let mut b = BASE;
        a[13] = 0.;
        b[17] = 1.;
        let ids1 = g1.configure_poses(&[a, b].concat()).unwrap();
        let ids2 = g2.configure_poses(&a).unwrap();
        g1.update(1., &[0.25]).unwrap();
        g2.update(5., &[0.]).unwrap();
        g1.poses.as_mut().unwrap().with_matrices(|m| {
            assert_eq!(m[..16], pose(ids1[0]).unwrap().local());
            assert_eq!(m[16..32], pose(ids1[1]).unwrap().local());
        });
        // Update only pose 0 (time changes, input stays 0.25 -> pose 1 unchanged).
        g1.update(4., &[0.25]).unwrap();
        let (r0_before, r1_before) = super::with_poses(|lookup| {
            let (t0, r0) = lookup.get(ids1[0]).unwrap();
            let (t1, r1) = lookup.get(ids1[1]).unwrap();
            let (t2, _) = lookup.get(ids2[0]).unwrap();
            assert_eq!(t0.translation[0], 4.);
            assert_eq!(t1.translation[0], 1.);
            assert_eq!(t2.translation[0], 5.);
            assert_eq!(lookup.local_matrix(ids1[0]).unwrap(), t0.local());
            assert_eq!(lookup.local_matrix(ids1[1]).unwrap(), t1.local());
            assert!(lookup.get(0).is_none());
            (r0, r1)
        });
        assert!(r0_before > r1_before);
        g1.poses.as_mut().unwrap().with_matrices(|m| {
            assert_eq!(m[..16], pose(ids1[0]).unwrap().local());
            assert_eq!(m[16..32], pose(ids1[1]).unwrap().local());
        });
    }
}
