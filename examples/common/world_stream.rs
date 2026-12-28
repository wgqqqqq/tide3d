//! Alpine road. A procedural archive supplies vegetation pages to Regions.
//! The terrain renderer maintains its own GPU page pool over the same window.
use tide3d::{
    paging::{Detail, PageKey},
    prelude::*,
};

const BASE: f64 = 1_000_000_000.;
const SIZE: f64 = 32.;
const RADIUS: u8 = 4;
const FINE: u8 = 2;
const TREES: usize = 36;
const ROAD_BLOCKS: usize = (RADIUS as usize * 2 + 1) * 8;
const PIECES: usize = 9;

pub struct Animation {
    regions: Regions,
    road: NodeId,
    car: NodeId,
}

// Coordinates relative to BASE. The road never leaves its column of cells.
fn bend(z: f64) -> f64 {
    16. + 8. * (z / 34.).sin() + 1.5 * (z / 15.).cos()
}

fn ground(x: f64, z: f64) -> f32 {
    let z = z - BASE;
    let d = (x - BASE - bend(z)).abs();
    let hill = 0.24 + 0.13 * (z / 19.).sin() + 0.1 * (d / 12. + z / 14.).cos();
    ((d - 6.).max(0.) * hill) as f32
}

// One record per grove location. Four coarse bytes place a tree. The
// independently evictable fine page adds rocks, shrubs and crown variation.
fn page(key: PageKey) -> Vec<u8> {
    let mut seed = (key.cell.x as u32).wrapping_mul(0x9e3779b9)
        ^ (key.cell.z as u32).wrapping_mul(0x85ebca6b)
        ^ if key.detail == Detail::Fine {
            0x768213fa
        } else {
            0
        };
    (0..TREES * 4)
        .map(|_| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 24) as u8
        })
        .collect()
}

fn plant(batch: &mut InstancesMut<'_>, cell: Cell, trees: &[u8], detail: Option<&[u8]>) {
    for (i, &[u, v, size, kind]) in trees.as_chunks::<4>().0.iter().enumerate() {
        let x = (i % 6) as f32 * (32. / 6.) + 0.7 + u as f32 / 66.;
        let z = (i / 6) as f32 * (32. / 6.) + 0.7 + v as f32 / 66.;
        let wz = cell.z as f64 * SIZE + z as f64;
        let wx = cell.x as f64 * SIZE + x as f64;
        let offset = (wx - BASE - bend(wz - BASE)) as f32;
        let x = x + offset.signum() * (7.9 - offset.abs()).max(0.);
        let y = ground(cell.x as f64 * SIZE + x as f64, wz);
        let h = 3.4 + size as f32 * 0.025;
        let w = 1.35 + h * 0.22;
        let (bark, top) = [
            (0x116155, 0x429969),
            (0x387449, 0x8fbc53),
            (0x126760, 0x1da875),
            (0xbe4621, 0xff993a),
            (0x116155, 0x37765e),
            (0xbc6b16, 0xfcd143),
        ][kind as usize % 6];
        let block = |c, y, w, h| Instance::new(c).at(x, y, z).scale(w, h, w);
        batch.set_at(i * 4, block(0x5f3640, y + 0.18 * h, 0.47, 0.68 * h));
        batch.set_at(i * 4 + 1, block(bark, y + 0.53 * h, w, 0.49 * h));
        batch.set_at(i * 4 + 2, block(top, y + 0.81 * h, w * 0.73, 0.37 * h));
        let extra = if let Some(bytes) = detail {
            let [a, b, c, d] = bytes.as_chunks::<4>().0[i];
            let color = [0x82ab47, 0xe7b34a, 0x39715c, 0x978776][d as usize % 4];
            let k = 0.64 + a as f32 * 0.004;
            Instance::new(color).scale(k, k, k).at(
                x + b as f32 * 0.016 - 2.,
                y + k * 0.15,
                z + c as f32 * 0.016 - 2.,
            )
        } else {
            block(top, y + h, w * 0.45, 0.13 * h)
        };
        batch.set_at(i * 4 + 3, extra);
    }
}

// A small overlap on both ends closes the inside and outside of bends.
fn highway(app: &mut App, road: NodeId, view: &FloatingOrigin) {
    let mut blocks = app.instanced(road);
    for i in 0..ROAD_BLOCKS {
        let wz = (view.center().z - i32::from(RADIUS)) as f64 * SIZE + 4. * i as f64 + 2.;
        let z = wz - BASE;
        let p = view.local([BASE + bend(z), 0., wz]);
        let dx = (bend(z + 2.) - bend(z - 2.)) as f32;
        let turn = Mat4::from_rotation_y(dx.atan2(4.));
        let len = dx.hypot(4.) + 0.37;
        let piece = |c, x, y, w, h, length| {
            Instance::new(c)
                .scale(w, h, length)
                .at(x, y, 0.)
                .transformed(Mat4::from_translation(p) * turn)
        };
        let yellow = if i % 2 == 0 { 0xffa819 } else { 0xffebbf };
        let parts = [
            piece(0x374359, 0., 0., 10.3, 0.32, len),
            piece(0xffd749, 0., 0.18, 0.16, 0.03, 2.1),
            piece(0xfff6dd, -4.54, 0.18, 0.16, 0.03, len),
            piece(0xfff6dd, 4.54, 0.18, 0.16, 0.03, len),
            piece(0x534043, -5.18, 0.42, 0.18, 1., 0.22),
            piece(0x534043, 5.18, 0.42, 0.18, 1., 0.22),
            piece(yellow, -5.18, 0.78, 0.24, 0.22, len),
            piece(yellow, 5.18, 0.78, 0.24, 0.22, len),
            piece(0xc29a72, 0., -0.17, 11.5, 0.49, len),
        ];
        for (j, part) in parts.into_iter().enumerate() {
            blocks.set_at(i * PIECES + j, part);
        }
    }
}

fn rally_car(app: &mut App) -> NodeId {
    const RED: u32 = 0xff421b;
    const INK: u32 = 0x16202d;
    const WHITE: u32 = 0xfff2cd;
    let root = app.add(Object::group());
    let mut part = |c, x, y, z, w, h, d| {
        app.add_to(root, Object::cube(c).scale(w, h, d).at(x, y, z));
    };
    part(INK, 0., 0.33, 0., 1.95, 0.25, 4.25);
    part(RED, 0., 0.69, 0., 2.08, 0.53, 4.24);
    part(0x184259, 0., 1.14, 0.26, 1.73, 0.55, 2.16);
    part(RED, 0., 1.46, 0.26, 1.79, 0.12, 2.27);
    part(INK, 0., 1.08, 1.97, 2.18, 0.1, 0.33);
    part(INK, 0., 0.7, 2.13, 1.98, 0.28, 0.06);
    part(WHITE, 0., 0.63, 2.18, 0.45, 0.16, 0.04);
    for side in [-1., 1.] {
        part(WHITE, 0.16 * side, 1.53, 0.26, 0.17, 0.03, 2.27);
        part(WHITE, 0.16 * side, 0.96, 0., 0.17, 0.025, 4.22);
        part(RED, 0.8 * side, 1.1, 1.31, 0.15, 0.61, 0.1);
        part(RED, 1.05 * side, 1.07, -0.62, 0.32, 0.18, 0.22);
        part(INK, 0.75 * side, 0.97, 1.97, 0.1, 0.25, 0.14);
        part(0xff3011, 0.7 * side, 0.71, 2.18, 0.4, 0.17, 0.07);
    }
    for x in [-1., 1.] {
        for z in [-1.36, 1.36] {
            app.add_to(
                root,
                Object::cylinder(INK)
                    .at(x, 0.36, z)
                    .scale(0.72, 0.29, 0.72)
                    .rotate(0., 0., std::f32::consts::FRAC_PI_2),
            );
        }
    }
    root
}

pub fn create() -> Result<(App, Animation), String> {
    let mut app = App::new();
    app.background = 0xbfe9ff;
    app.fog = Some(Fog::new(app.background, 12., 117.));
    app.camera = PerspectiveCamera::new(56., 0.12, 145.);
    app.shadows = true;
    app.shadow_radius = 36.;
    app.add_light(AmbientLight::new(0xc4e8ff, 0.8))?;
    app.add_light(SunLight::new(0xffe0b4, 3.4).from(-0.55, 0.95, 0.39))?;
    let regions = Regions::new(SIZE as f32, RADIUS, FINE)?
        .with_terrain(0x9dbc58, ground)
        .with_instances(Geometry::Box, TREES * 4, |_, _| Instance::new(0))
        .with_pages(TREES * 4)?;
    let car = rally_car(&mut app);
    let road = app.add_instances(Geometry::Box, ROAD_BLOCKS * PIECES, |_| Instance::new(0));
    let mut animation = Animation { regions, road, car };
    animation.frame(&mut app, 0)?;
    // The entire working set must be publishable even on a cold, random seek.
    let terrain = app.terrain.as_mut().ok_or("missing shared terrain")?;
    terrain.upload_bytes = 768 * 1024;
    terrain.lod_pixels = 0.;
    Ok((app, animation))
}

fn course(distance: f64, lane: f64, height: f64) -> [f64; 3] {
    let z = 16. - distance;
    [BASE + bend(z) + lane, height, BASE + z]
}

impl Animation {
    pub fn frame(&mut self, app: &mut App, tick: u32) -> Result<(), String> {
        self.drive(app, f64::from(tick) * 0.8, 1.9, 0.)
    }

    /// Road-level position and yaw in the current floating origin. Query
    /// after driving each frame so nearby props follow any origin changes.
    pub fn anchor(&self, distance: f64, lane: f64) -> (Vec3, f32) {
        let z = 16. - distance;
        let local = self.regions.view().local(course(distance, lane, 0.17));
        let yaw = (0.5 * (bend(z + 1.) - bend(z - 1.))).atan() as f32;
        (local, yaw)
    }

    /// Metres travelled along -Z, lateral offset in metres, steering in radians.
    pub fn drive(
        &mut self,
        app: &mut App,
        distance: f64,
        lane: f64,
        steering: f32,
    ) -> Result<(), String> {
        let p = course(distance, lane, 0.17);
        let old = self.regions.view().center();
        let changes = self.regions.update(app, p)?;
        if !changes.entered.is_empty() {
            while let Some(job) = self.regions.next_job() {
                let bytes = page(*job.key());
                if !job.complete(Ok(bytes)) {
                    return Err("stale vegetation page".into());
                }
            }
            highway(app, self.road, self.regions.view());
            let stream = self.regions.stream();
            for region in self.regions.active() {
                let cell = region.cell;
                let fine = stream.get(&PageKey {
                    cell,
                    detail: Detail::Fine,
                });
                let was_fine = old.x.abs_diff(cell.x).max(old.z.abs_diff(cell.z)) <= FINE as u32;
                if fine.is_some() == was_fine && !changes.entered.contains(&region) {
                    continue;
                }
                let trees = stream
                    .get(&PageKey {
                        cell,
                        detail: Detail::Coarse,
                    })
                    .ok_or("missing forest page")?;
                let mut batch = self
                    .regions
                    .instances(app, region)
                    .ok_or("expired forest slot")?;
                plant(
                    &mut batch,
                    cell,
                    trees.as_slice(),
                    fine.as_ref().map(|f| f.as_slice()),
                );
            }
        }
        let view = self.regions.view();
        let (local, yaw) = self.anchor(distance, lane);
        app.object(self.car)
            .set_position(local.x, local.y, local.z)
            .set_rotation(0., yaw + steering, 0.);
        app.camera.eye = view.local(course(distance - 8., lane, 4.3));
        app.camera.target = view.local(course(distance + 9., lane, 1.1));
        Ok(())
    }

    /// Live regions, resident vegetation pages, their bytes and cumulative evictions.
    pub fn metrics(&self) -> [u32; 4] {
        let stats = self.regions.stream().stats();
        [
            self.regions.active().count() as u32,
            stats.cache.ready as u32,
            stats.resident_bytes as u32,
            stats.evicted as u32,
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Physical slots can be recycled in a different order. Compare by region.
    fn forest(app: &mut App, animation: &Animation) -> Vec<Instance> {
        let mut pieces = Vec::new();
        for owner in animation.regions.active() {
            let batch = animation.regions.instances(app, owner).unwrap();
            pieces.extend((0..batch.len()).map(|i| batch.get(i)));
        }
        pieces
    }

    #[test]
    fn replay_streams_and_reclaims_across_seeks() -> Result<(), String> {
        let (mut app, mut animation) = create()?;
        let first = animation.regions.active().next().unwrap();
        assert_eq!(animation.metrics(), [81, 106, 15_264, 0]);
        animation.frame(&mut app, 21)?;
        assert_eq!(animation.metrics()[3], 14);
        animation.frame(&mut app, 221)?;
        let recorded = forest(&mut app, &animation);
        let eye = app.camera.eye;
        for tick in [90, 420, 30_000, 221] {
            animation.frame(&mut app, tick)?;
            assert_eq!(&animation.metrics()[..3], &[81, 106, 15_264]);
            assert_eq!(animation.regions.stream().stats().retired_bytes, 0);
        }
        assert!(animation.regions.instances(&mut app, first).is_none());
        assert_eq!(app.camera.eye, eye);
        assert_eq!(recorded, forest(&mut app, &animation));
        let (mut fresh, mut replay) = create()?;
        replay.frame(&mut fresh, 221)?;
        assert_eq!(recorded, forest(&mut fresh, &replay));
        Ok(())
    }
}
