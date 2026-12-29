//! The renderer borrows the owning simulation, not an ID into a global table.
//! A camera change updates the projection without stepping the world.
use super::{Layout, bounds, closure, detail, index, model, summary};
use crate::InstanceSource;
use std::sync::Mutex;
use tide3d::{Instance, Mat4, world::network::NetworkRegions};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

const ALL: [f64; 4] = [
    f64::NEG_INFINITY,
    f64::NEG_INFINITY,
    f64::INFINITY,
    f64::INFINITY,
];

// Borrowing through InstanceSource is read-only for the simulation.
// A successful full planar draw requests one publication on the next
// update. A source that stops drawing pays for at most one unused frame.
#[derive(Default)]
struct PlanarFrame {
    requested: bool,
    ready: bool,
    rows: Vec<[f32; 4]>,
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct RegionBatch {
    world: NetworkRegions,
    view: [f64; 4],
    visible: usize,
    frame: Option<Mutex<PlanarFrame>>,
}

impl RegionBatch {
    pub fn new(
        config: &[f64],
        nodes: &[f64],
        edges: &[f64],
        starts: &[f64],
        regions: &[f64],
    ) -> Result<Self, &'static str> {
        let parallel = match config {
            [_, _] | [_, _, 1.0] => true,
            [_, _, 0.0] => false,
            _ => return Err("Invalid regional network configuration"),
        };
        let Layout {
            nodes,
            edges,
            starts,
            offset,
            gap,
        } = Layout::parse(&config[..2], nodes, edges, starts)?;
        let (rows, tail) = regions.as_chunks::<3>();
        if !tail.is_empty()
            || rows.is_empty()
            || rows.len() > 100_000
            || starts.len() > 100_000 / rows.len()
        {
            return Err("Invalid region packet length or population");
        }
        let (origins, scales): (Vec<_>, Vec<_>) = rows.iter().map(|&[x, z, s]| ([x, z], s)).unzip();
        let mut world =
            NetworkRegions::with_speeds(nodes, &edges, &starts, offset, gap, &origins, &scales)?;
        world.set_parallel(parallel);
        let visible = world.len();
        Ok(Self {
            world,
            view: ALL,
            visible,
            frame: (cfg!(target_arch = "wasm32")
                || std::env::var("TIDE_FUSION").as_deref() != Ok("off"))
            .then(Mutex::default),
        })
    }
    /// Nine scalar fields regardless of the number of simulated or visible agents.
    pub fn update(
        &mut self,
        count: f64,
        closed: f64,
        view: [f64; 4],
    ) -> Result<Vec<f64>, &'static str> {
        self.update_in(count, 0., closed, view)
    }

    pub fn update_in(
        &mut self,
        count: f64,
        region: f64,
        closed: f64,
        view: [f64; 4],
    ) -> Result<Vec<f64>, &'static str> {
        bounds(view)?;
        let steps = index(count)?;
        let region = index(region)?;
        if steps > 120 {
            return Err("Expected 0 to 120 steps");
        }
        let frame = self.frame.as_mut().map(|f| f.get_mut().unwrap());
        if steps > 0 {
            let edge = closure(closed)?;
            if let Some(frame) = frame {
                let emit = frame.requested && view == ALL;
                if emit {
                    self.world
                        .advance_planar_in(steps, region, edge, &mut frame.rows)?;
                } else {
                    self.world.advance_in(steps, region, edge)?;
                }
                frame.requested = false;
                frame.ready = emit;
            } else {
                self.world.advance_in(steps, region, edge)?;
            }
        } else if self.view != view
            && let Some(frame) = frame
        {
            // A paused camera can still invalidate the projection.
            frame.requested = false;
            frame.ready = false;
        }
        self.view = view;
        self.visible = if view == ALL {
            self.world.len()
        } else {
            self.world.poses(view).count()
        };
        let mut out = Vec::with_capacity(9);
        out.extend(summary(self.world.stats()));
        out.extend([self.visible as f64, self.world.moving() as f64]);
        Ok(out)
    }
    /// Explicit readback for inspection and JS-managed meshes only.
    pub fn snapshot(&self) -> Vec<f64> {
        let mut out = Vec::with_capacity(7 + self.visible * 11);
        out.extend(summary(self.world.stats()));
        for pose in self.world.poses(self.view) {
            out.extend(detail(pose));
        }
        out
    }
    pub fn matrices(&self) -> Vec<f32> {
        let mut out = Vec::with_capacity(self.visible * 16);
        for pose in self.world.poses(self.view) {
            out.extend(model(pose));
        }
        out
    }
}

impl InstanceSource for RegionBatch {
    fn visible_count(&self) -> usize {
        self.visible
    }
    fn fused_planar(&self) -> bool {
        self.frame.as_ref().is_some_and(|f| f.lock().unwrap().ready)
    }
    fn recycle_planar(&self, output: &mut Vec<[f32; 4]>) {
        // Return the renderer's old allocation directly to this producer.
        // Restore the original staging vector for the next source, which
        // may have a very different number of agents.
        if let Some(frame) = &self.frame {
            std::mem::swap(&mut frame.lock().unwrap().rows, output);
        }
    }
    fn write_planar(&self, output: &mut Vec<[f32; 4]>) -> bool {
        if self.view == ALL
            && let Some(f) = &self.frame
        {
            let mut frame = f.lock().unwrap();
            frame.requested = true;
            if std::mem::take(&mut frame.ready) {
                std::mem::swap(&mut frame.rows, output);
                return true;
            }
        }
        self.world.write_instances(self.view, output, |pose| {
            let [x, z] = pose.position;
            let [dx, dz] = pose.forward;
            [x as f32, z as f32, dx as f32, dz as f32]
        });
        true
    }
    fn write_dense(
        &self,
        output: &mut Vec<Instance>,
        color: [u8; 4],
        root: Option<Mat4>,
    ) -> Result<(), String> {
        self.world.write_instances(self.view, output, |pose| {
            let row = model(pose);
            let matrix = root.map_or(row, |m| (m * Mat4::from_cols_array(&row)).to_cols_array());
            Instance { matrix, color }
        });
        Ok(())
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl RegionBatch {
    #[wasm_bindgen(js_name=advanceRegions)]
    pub fn advance_regions(
        &mut self,
        count: f64,
        closed: f64,
        x0: f64,
        z0: f64,
        x1: f64,
        z1: f64,
    ) -> Result<Vec<f64>, JsValue> {
        self.update(count, closed, [x0, z0, x1, z1])
            .map_err(tide3d::platform::browser::error)
    }
    #[allow(clippy::too_many_arguments)]
    #[wasm_bindgen(js_name=advanceRegionsIn)]
    pub fn advance_regions_in(
        &mut self,
        count: f64,
        region: f64,
        closed: f64,
        x0: f64,
        z0: f64,
        x1: f64,
        z1: f64,
    ) -> Result<Vec<f64>, JsValue> {
        self.update_in(count, region, closed, [x0, z0, x1, z1])
            .map_err(tide3d::platform::browser::error)
    }
    #[wasm_bindgen(js_name=observe)]
    pub fn inspect(&self) -> Vec<f64> {
        self.snapshot()
    }
    #[wasm_bindgen(js_name=transforms)]
    pub fn transforms(&self) -> Vec<f32> {
        self.matrices()
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl RegionBatch {
    pub fn workers(&self) -> usize {
        self.world.worker_count()
    }
    #[cfg_attr(target_arch="wasm32", wasm_bindgen(js_name=exportWorkers))]
    pub fn export_workers(&self) -> usize {
        self.world.export_worker_count()
    }
    #[cfg_attr(target_arch="wasm32", wasm_bindgen(js_name=workerLimit))]
    pub fn worker_limit(&self) -> usize {
        self.world.worker_limit()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_world(regions: &[f64]) -> Result<RegionBatch, &'static str> {
        RegionBatch::new(
            &[1., 4., 0.],
            &[0., 0., 20., 0., 40., 0.],
            &[0., 1., 1., 2.],
            &[0., 1., 10., 12., 2.],
            regions,
        )
    }

    #[test]
    fn region_selection_survives_fusion_and_clipped_views() {
        let mut flow = test_world(&[0., 0., 1., 100., 50., 1.]).unwrap();
        flow.frame = Some(Mutex::default());
        let mut rows = Vec::new();
        flow.write_planar(&mut rows);
        let summary = flow.update_in(60., 1., 1., ALL).unwrap();
        assert_eq!(summary[3], 1.);
        assert!(flow.fused_planar());
        assert!(flow.update_in(1., 2., 1., ALL).is_err());
        assert!(flow.fused_planar());
        flow.write_planar(&mut rows);
        assert!(rows[0][0] > 16.);
        assert_eq!(rows[1][0], 116.);
        flow.update_in(10., 1., 1., [90., 0., 160., 100.]).unwrap();
        assert_eq!(flow.snapshot()[8], 116.);
        flow.update(10., -1., ALL).unwrap();
        assert!(flow.snapshot()[19] > 116.);
    }

    #[test]
    fn regional_draw_matches_explicit_readback_without_stepping() {
        let mut flow = test_world(&[0., 0., 1., 100., 50., 0.5]).unwrap();
        let summary = flow.update(2., -1., ALL).unwrap();
        assert_eq!(summary.len(), 9);
        assert_eq!(summary[0], 2.);
        assert_eq!(summary[7..], [2., 2.]);
        assert_eq!(flow.workers(), 1);
        let mut draw = Vec::new();
        flow.write_dense(&mut draw, [255, 255, 255, 3], None)
            .unwrap();
        assert_eq!(draw.len(), 2);
        assert_eq!(draw[0].color, [255, 255, 255, 3]);
        assert_eq!(draw[0].matrix[12], 10.4);
        assert_eq!(draw[1].matrix[12], 110.2);
        assert_eq!(
            flow.matrices(),
            draw.iter().flat_map(|i| i.matrix).collect::<Vec<_>>()
        );
        let window = flow.update(0., -1., [100., 0., 120., 60.]).unwrap();
        assert_eq!(window[0], 2.);
        assert_eq!(window[7..], [1., 2.]);
        let mut parent = Mat4::IDENTITY.to_cols_array();
        parent[13] = 5.;
        flow.write_dense(
            &mut draw,
            [255, 255, 255, 2],
            Some(Mat4::from_cols_array(&parent)),
        )
        .unwrap();
        assert_eq!(draw.len(), 1);
        assert_eq!(draw[0].matrix[12..15], [110.2, 5., 51.]);
        assert_eq!(flow.snapshot()[7], 1.);
        flow.update(0., -1., [0.; 4]).unwrap();
        flow.write_dense(&mut draw, [255, 255, 255, 1], None)
            .unwrap();
        assert!(draw.is_empty());
    }

    #[test]
    fn compact_source_preserves_heading_turns_and_dense_order_when_reused() {
        let origins: Vec<_> = (0..4200).flat_map(|i| [100. * i as f64, 0., 1.]).collect();
        let mut world = RegionBatch::new(
            &[1., 4.],
            &[0., 0., 20., 0., 20., 20.],
            &[0., 1., 1., 2.],
            &[0., 1., 10., 12., 2.],
            &origins,
        )
        .unwrap();
        let mut planar = Vec::new();
        let mut dense = Vec::new();
        for (steps, view) in [
            (0., ALL),
            (45., ALL),
            (1., [-5., -5., 30., 25.]),
            (0., [0.; 4]),
            (20., ALL),
        ] {
            world.update(steps, -1., view).unwrap();
            assert!(world.write_planar(&mut planar));
            world.write_dense(&mut dense, [255; 4], None).unwrap();
            assert_eq!(planar.len(), world.visible_count());
            assert_eq!(planar.len(), dense.len());
            for (&[x, z, dx, dz], instance) in planar.iter().zip(&dense) {
                assert_eq!(
                    instance.matrix,
                    [
                        -dz, 0., dx, 0., 0., 1., 0., 0., -dx, 0., -dz, 0., x, 0., z, 1.
                    ]
                );
            }
        }
    }

    #[test]
    fn fused_planar_is_demand_driven_consumed_once_and_invalidated_on_camera_changes() {
        let create = || test_world(&[0., 0., 1., 100., 50., 0.5]).unwrap();
        let mut source = create();
        source.frame = Some(Mutex::default());
        let mut control = create();
        control.frame = None;
        let mut dst = Vec::new();
        let mut expected = Vec::new();
        let mut draw = |source: &RegionBatch, control: &RegionBatch, fused| {
            assert_eq!(source.fused_planar(), fused);
            let allocation = source.frame.as_ref().unwrap().lock().unwrap().rows.as_ptr();
            assert!(source.write_planar(&mut dst));
            assert!(control.write_planar(&mut expected));
            if fused {
                assert_eq!(dst.as_ptr(), allocation);
            }
            assert_eq!(dst, expected);
            assert!(!source.fused_planar());
        };
        let update = |source: &mut RegionBatch, control: &mut RegionBatch, steps, view| {
            assert_eq!(
                source.update(steps, -1., view).unwrap(),
                control.update(steps, -1., view).unwrap()
            );
            assert_eq!(source.snapshot(), control.snapshot());
            assert_eq!(source.matrices(), control.matrices());
        };
        update(&mut source, &mut control, 1., ALL);
        update(&mut source, &mut control, 3., ALL);
        assert!(
            source
                .frame
                .as_ref()
                .unwrap()
                .lock()
                .unwrap()
                .rows
                .is_empty()
        );
        draw(&source, &control, false);
        update(&mut source, &mut control, 34., ALL);
        assert!(source.update(1., 9., ALL).is_err());
        update(&mut source, &mut control, 0., ALL);
        draw(&source, &control, true);
        draw(&source, &control, false);
        update(&mut source, &mut control, 1., ALL);
        assert!(source.fused_planar());
        let local = [90., 0., 160., 100.];
        update(&mut source, &mut control, 0., local);
        draw(&source, &control, false);
        update(&mut source, &mut control, 1., local);
        draw(&source, &control, false);
        update(&mut source, &mut control, 1., ALL);
        draw(&source, &control, false);
        update(&mut source, &mut control, 1., ALL);
        assert!(source.fused_planar());
        // Successive simulation calls without any draw must discard the
        // unconsumed frame rather than returning stale transforms.
        update(&mut source, &mut control, 1., ALL);
        draw(&source, &control, false);
        update(&mut source, &mut control, 1., ALL);
        draw(&source, &control, true);
    }

    #[test]
    fn recycled_rows_stay_with_the_source_across_mixed_counts_and_repeated_draws() {
        let mut sources = [
            test_world(&[0., 0., 1.]).unwrap(),
            test_world(&[0., 0., 1., 100., 50., 0.5]).unwrap(),
        ];
        let mut records = [Vec::new(), Vec::new()];
        for (source, previous) in sources.iter_mut().zip(&mut records) {
            source.frame = Some(Mutex::default());
            source.write_planar(previous);
        }
        let mut staging = vec![[13.; 4]; 7];
        let scratch = staging.as_ptr();
        for _ in 0..4 {
            for (source, previous) in sources.iter_mut().zip(&mut records) {
                source.update(1., -1., ALL).unwrap();
                let old = previous.as_ptr();
                assert!(source.fused_planar());
                assert!(source.write_planar(&mut staging));
                std::mem::swap(previous, &mut staging);
                source.recycle_planar(&mut staging);
                assert_eq!(staging.as_ptr(), scratch);
                assert_eq!(staging, [[13.; 4]; 7]);
                let recycled = source.frame.as_ref().unwrap().lock().unwrap().rows.as_ptr();
                assert_eq!(recycled, old);
                let mut another_view = Vec::new();
                assert!(!source.fused_planar());
                source.write_planar(&mut another_view);
                assert_eq!(another_view, *previous);
            }
        }
        // A freshly created source never publishes a recycled old frame.
        let fresh = test_world(&[0., 0., 1.]).unwrap();
        assert!(!fresh.fused_planar());
        fresh.write_planar(&mut staging);
        assert_eq!(staging, [[10., 1., 1., 0.]]);
    }

    #[test]
    fn invalid_regional_packets_do_not_advance_or_overwrite_views() {
        for malformed in [&[][..], &[0., 0.], &[0., 0., -1.], &[f64::NAN, 0., 1.]] {
            assert!(test_world(malformed).is_err());
        }
        let mut flow = test_world(&[0., 0., 1.]).unwrap();
        let initial = flow.snapshot();
        for (steps, closed, view) in [
            (121., -1., ALL),
            (0.5, -1., ALL),
            (1., 9., ALL),
            (1., -1., [2., 0., 0., 0.]),
        ] {
            assert!(flow.update(steps, closed, view).is_err());
            assert_eq!(flow.snapshot(), initial);
        }
    }
}
