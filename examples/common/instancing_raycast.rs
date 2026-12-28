//! Rust scene matching three.js examples/webgl_instancing_raycast.html.
use std::f32::consts::{FRAC_PI_2, FRAC_PI_4};
use tide3d::prelude::*;

const AMOUNT: usize = 10;
const OFFSET: f32 = (AMOUNT - 1) as f32 * 0.5;

pub struct Raycast {
    pub app: App,
    mesh: NodeId,
    raycaster: Raycaster,
    seed: u32,
}

impl Raycast {
    pub fn new() -> Self {
        let mut app = App::new();
        app.title = "Tide3D · Instancing and raycasting".into();
        app.background = 0;
        app.lod_pixels = 0.;
        app.camera = PerspectiveCamera::new(60., 0.1, 100.);
        app.camera.eye = Vec3::splat(AMOUNT as f32);
        let material = app.add_material(StandardMaterial::new().hemisphere(0xffffff, 0x888888, 3.));
        let mesh = app.add_instances(Geometry::Icosahedron, AMOUNT.pow(3), |i| {
            let x = i / AMOUNT / AMOUNT;
            let y = i / AMOUNT % AMOUNT;
            let z = i % AMOUNT;
            Instance::new(0xffffff).material(material).at(
                OFFSET - x as f32,
                OFFSET - y as f32,
                OFFSET - z as f32,
            )
        });
        Self {
            app,
            mesh,
            raycaster: Raycaster::new(),
            seed: 0x1234_5678,
        }
    }

    /// Mouse coordinates are NDC (+Y up). Yaw and elevation are radian offsets
    /// from (10, 10, 10). Returns the nearest index even on a repeated hit.
    pub fn frame(
        &mut self,
        mouse_x: f32,
        mouse_y: f32,
        aspect: f32,
        yaw: f32,
        pitch: f32,
    ) -> Option<usize> {
        let camera = &mut self.app.camera;
        camera.eye = eye(yaw, pitch);
        let forward = (camera.target - camera.eye).normalize();
        let up = if forward.y.abs() > 0.9999 {
            Vec3::Z
        } else {
            Vec3::Y
        };
        let right = forward.cross(up).normalize();
        let up = right.cross(forward);
        let height = (camera.fov_y * 0.5).tan();
        let direction = forward + height * (right * mouse_x * aspect + up * mouse_y);
        let hit = self.raycaster.intersect_instances(
            &mut self.app.scene,
            self.mesh,
            camera.eye,
            direction,
        )?;
        let mut instances = self.app.instanced(self.mesh);
        if instances.get(hit.index).color[..3] == [255; 3] {
            // JS equivalent: seed = (Math.imul(1664525,seed) + 1013904223) >>> 0
            // followed by Color.setHex(seed / 2**32 * 0xffffff).
            self.seed = self
                .seed
                .wrapping_mul(1_664_525)
                .wrapping_add(1_013_904_223);
            let color = ((u64::from(self.seed) * 0xffffff) >> 32) as u32;
            instances.set_color_at(hit.index, color);
        }
        Some(hit.index)
    }
}

fn eye(yaw: f32, pitch: f32) -> Vec3 {
    let start = Vec3::splat(AMOUNT as f32);
    if yaw == 0. && pitch == 0. {
        return start;
    }
    let limit = FRAC_PI_2 - 1e-6;
    let elevation = ((start.y / start.length()).asin() + pitch).clamp(-limit, limit);
    let (s, c) = (FRAC_PI_4 + yaw).sin_cos();
    let (y, r) = elevation.sin_cos();
    start.length() * Vec3::new(r * s, y, r * c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oblique_rays_match_three_js_at_sixteen_by_nine() {
        // Measured using THREE.Raycaster and IcosahedronGeometry(0.5, 3).
        let mut demo = Raycast::new();
        for (x, y, yaw, pitch, expected) in [
            (0.16, 0.2, 0., 0., Some(3)),
            (-0.13, 0.18, 0.2, 0.1, Some(201)),
            (0.08, -0.15, -0.73, 0.02, Some(320)),
            (0.45, 0.6, 0., 0., None),
        ] {
            assert_eq!(demo.frame(x, y, 16. / 9., yaw, pitch), expected);
        }
    }

    #[test]
    fn matches_grid_and_colors_only_new_hits() {
        let mut demo = Raycast::new();
        assert_eq!(demo.frame(1., 1., 1., 0., 0.), None);
        let batch = &demo.app.scene.batches()[0];
        assert_eq!(batch.instances.len(), 1000);
        assert_eq!(batch.geometry, Geometry::Icosahedron);
        assert_eq!(&batch.instances[0].matrix[12..15], &[4.5; 3]);
        assert_eq!(&batch.instances[123].matrix[12..15], &[3.5, 2.5, 1.5]);
        assert_eq!(&batch.instances[999].matrix[12..15], &[-4.5; 3]);
        assert!(
            batch
                .instances
                .iter()
                .all(|i| i.color == [255, 255, 255, 0])
        );
        let revision = batch.revision();
        assert_eq!(demo.frame(0., 0., 1., 0., 0.), Some(0));
        let batch = &demo.app.scene.batches()[0];
        assert_eq!(batch.instances[0].color, [0x75, 0x43, 0x27, 0]);
        assert_eq!(batch.changes_since(revision), Some([0].as_slice()));
        let revision = demo.app.scene.revision();
        assert_eq!(demo.frame(0., 0., 1., 0., 0.), Some(0));
        assert_eq!(revision, demo.app.scene.revision());
        assert_eq!(demo.frame(0., 0., 1., FRAC_PI_2, 0.), Some(9));
        let batch = &demo.app.scene.batches()[0];
        assert_eq!(batch.instances[9].color, [0xcd, 0x30, 0x5d, 0]);
    }
}
