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
type Rows = RefCell<Vec<Pose>>;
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
        let rows = rows.borrow();
        Some(rows.get((id - first) as usize)?.transform())
    })
}

struct Pose {
    // Position, XYZ Euler radians, scale and the corresponding quaternion.
    // Preserve the supplied quaternion exactly until a bound Euler edit.
    values: [f64; 13],
    dirty_rotation: bool,
}

impl Pose {
    fn transform(&self) -> Transform {
        let [x, y, z, _, _, _, sx, sy, sz, qx, qy, qz, qw] = self.values;
        Transform {
            parent: None,
            translation: [x, y, z],
            quaternion: [qx, qy, qz, qw],
            scale: [sx, sy, sz],
        }
    }

    fn compose_rotation(&mut self) {
        // Match the operation order of Quaternion.setFromEuler (XYZ).
        let [_, _, _, x, y, z, ..] = self.values;
        let [cx, cy, cz] = [x, y, z].map(|a| (a * 0.5).cos());
        let [sx, sy, sz] = [x, y, z].map(|a| (a * 0.5).sin());
        self.values[9..].copy_from_slice(&[
            sx * cy * cz + cx * sy * sz,
            cx * sy * cz - sx * cy * sz,
            cx * cy * sz + sx * sy * cz,
            cx * cy * cz - sx * sy * sz,
        ]);
        self.dirty_rotation = false;
    }
}

pub(super) struct Bindings {
    first: u32,
    rows: Rc<Rows>,
    // For each output, its one pose component or None for ordinary JS setters.
    destinations: Vec<Option<(usize, usize)>>,
    rotations: Vec<usize>,
    #[cfg(any(target_arch = "wasm32", test))]
    matrices: Vec<f64>,
}

impl Bindings {
    /// Each row contains 13 initial values followed by nine output indices
    /// in position, Euler and scale order. A -1 leaves that component fixed.
    pub fn new(data: &[f64], output_count: usize) -> Result<(Self, Vec<u32>), &'static str> {
        let (layout, rest) = data.as_chunks::<22>();
        if !rest.is_empty() || layout.is_empty() || layout.len() > output_count {
            return Err("Invalid behavior pose layout");
        }
        let mut rows = Vec::with_capacity(layout.len());
        let mut destinations = vec![None; output_count];
        for (i, row) in layout.iter().enumerate() {
            let (values, channels) = row.split_first_chunk::<13>().unwrap();
            if !values.iter().all(|n| n.is_finite()) || channels.iter().all(|&c| c == -1.) {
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
            rows.push(Pose {
                values: *values,
                dirty_rotation: false,
            });
        }
        let count = rows.len() as u32; // bounded by the graph's output limit
        let first = NEXT
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
                n.checked_add(count)
            })
            .map_err(|_| "Behavior pose handles exhausted")?;
        let rows = Rc::new(RefCell::new(rows));
        GRAPHS.with_borrow_mut(|graphs| graphs.insert(first, Rc::downgrade(&rows)));
        let ids = (first..first + count).collect();
        Ok((
            Self {
                first,
                rows,
                destinations,
                rotations: Vec::new(),
                #[cfg(any(target_arch = "wasm32", test))]
                matrices: Vec::new(),
            },
            ids,
        ))
    }

    // The Web renderer traverses Object3D parents and consumes local matrices.
    // All matrix composition shares the native TransformTree implementation.
    #[cfg(any(target_arch = "wasm32", test))]
    pub fn matrices(&mut self) -> &[f64] {
        let poses = self.rows.borrow();
        self.matrices.resize(poses.len() * 16, 0.);
        for (dst, pose) in self
            .matrices
            .as_chunks_mut::<16>()
            .0
            .iter_mut()
            .zip(poses.iter())
        {
            *dst = pose.transform().local();
        }
        &self.matrices
    }

    pub fn read(&self, id: u32) -> Option<[f64; 13]> {
        let index = id.checked_sub(self.first)? as usize;
        Some(self.rows.borrow().get(index)?.values)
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
        let mut rows = self.rows.borrow_mut();
        for &(output, value) in update.changes {
            if let Some((row, field)) = self.destinations[output] {
                let pose = &mut rows[row];
                pose.values[field] = value;
                if (3..6).contains(&field) && !pose.dirty_rotation {
                    pose.dirty_rotation = true;
                    self.rotations.push(row);
                }
                packet[3] += 1.;
            } else {
                packet.extend([output as f64, value]);
            }
        }
        for row in self.rotations.drain(..) {
            rows[row].compose_rotation();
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
        let matrices = graph.poses.as_mut().unwrap().matrices();
        assert_eq!(matrices.len(), 32);
        for (i, id) in ids.into_iter().enumerate() {
            assert_eq!(matrices[i * 16..][..16], pose(id).unwrap().local());
        }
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
}
