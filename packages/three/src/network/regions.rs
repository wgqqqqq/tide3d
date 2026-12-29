//! The renderer borrows the owning simulation, not an ID into a global table.
//! A camera change updates the projection without stepping the world.
use super::{Layout, bounds, closure, detail, index, model, summary};
use tide3d::{Instance, Mat4, world::network::NetworkRegions};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

const ALL: [f64; 4] = [
    f64::NEG_INFINITY,
    f64::NEG_INFINITY,
    f64::INFINITY,
    f64::INFINITY,
];

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct RegionBatch {
    world: NetworkRegions,
    view: [f64; 4],
    visible: usize,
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
        })
    }
    /// Nine scalar fields regardless of the number of simulated or visible agents.
    pub fn update(
        &mut self,
        count: f64,
        closed: f64,
        view: [f64; 4],
    ) -> Result<Vec<f64>, &'static str> {
        bounds(view)?;
        let steps = index(count)?;
        if steps > 120 {
            return Err("Expected 0 to 120 steps");
        }
        if steps > 0 {
            self.world.advance(steps, closure(closed)?)?;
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
    pub(crate) fn instances(
        &self,
        output: &mut Vec<Instance>,
        slot: u32,
        parent: &[f32],
    ) -> Result<(), String> {
        if slot >= tide3d::lighting::MAX_MATERIALS as u32 {
            return Err("Invalid region material slot".into());
        }
        let root = crate::parent_matrix(parent)?;
        if root.is_some_and(|m| !m.is_finite()) {
            return Err("Invalid region parent".into());
        }
        let color = [255, 255, 255, slot as u8];
        output.clear();
        self.world.write_instances(self.view, output, |pose| {
            let row = model(pose);
            let matrix = root.map_or(row, |m| (m * Mat4::from_cols_array(&row)).to_cols_array());
            Instance { matrix, color }
        });
        if output.len() != self.visible {
            return Err("Region draw count drifted".into());
        }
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
    fn regional_draw_matches_explicit_readback_without_stepping() {
        let mut flow = test_world(&[0., 0., 1., 100., 50., 0.5]).unwrap();
        let summary = flow.update(2., -1., ALL).unwrap();
        assert_eq!(summary.len(), 9);
        assert_eq!(summary[0], 2.);
        assert_eq!(summary[7..], [2., 2.]);
        assert_eq!(flow.workers(), 1);
        let mut draw = Vec::new();
        flow.instances(&mut draw, 3, &[]).unwrap();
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
        flow.instances(&mut draw, 2, &parent).unwrap();
        assert_eq!(draw.len(), 1);
        assert_eq!(draw[0].matrix[12..15], [110.2, 5., 51.]);
        assert_eq!(flow.snapshot()[7], 1.);
        flow.update(0., -1., [0.; 4]).unwrap();
        flow.instances(&mut draw, 1, &[]).unwrap();
        assert!(draw.is_empty());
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
        let mut draw = Vec::new();
        assert!(flow.instances(&mut draw, u32::MAX, &[]).is_err());
        assert!(flow.instances(&mut draw, 0, &[0.; 15]).is_err());
        assert!(flow.instances(&mut draw, 0, &[f32::NAN; 16]).is_err());
    }
}
