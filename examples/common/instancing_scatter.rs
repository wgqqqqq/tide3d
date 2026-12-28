//! webgl_instancing_scatter. Default unweighted distribution on a torus knot.
use super::advanced::Random;
use std::f32::consts::PI;
use tide3d::{gltf::Model, prelude::*};

const N: usize = 2000;
const PALETTE: [u32; 5] = [0xf20587, 0xf2d479, 0xf2c879, 0xf2b077, 0xf24405];
const LAMP: Vec3 = Vec3::new(50., -25., 75.);

struct Flower {
    age: f32,
    pose: Mat4,
    color: u32,
}
pub struct Field {
    surface: NodeId,
    blossom: NodeId,
    stem: NodeId,
    sampler: SurfaceSampler,
    flowers: Vec<Flower>,
    rng: Random,
    initial: Random,
    batch: Vec<Instance>,
    tick: u32,
}

fn pose(sampler: &SurfaceSampler, rng: &mut Random) -> Mat4 {
    let (p, z) = sampler.sample([rng.next(), rng.next(), rng.next()]);
    let x = Vec3::Y.cross(z).try_normalize().unwrap_or(Vec3::X);
    Mat4::from_cols(
        x.extend(0.),
        z.cross(x).extend(0.),
        z.extend(0.),
        p.extend(1.),
    )
}

pub fn create(surface: &[u8], flower: &[u8]) -> Result<(App, Field), String> {
    let mut app = App::new();
    app.camera = PerspectiveCamera::new(60., 0.1, 100.).at(25., 25., 25.);
    app.background = 0xe39469;
    app.lighting = Lighting::dark();
    app.add_light(AmbientLight::new(0xffffff, 3. / PI))?;
    let mut lamp = PointLight::new(0xaa8899, 2.5);
    lamp.constant = true;
    app.add_light(lamp)?;
    let knot = Model::from_glb(surface)?
        .into_meshes()
        .pop()
        .ok_or("Missing knot")?;
    let sampler = SurfaceSampler::new(&knot)?;
    let surface = app.add_mesh("knot", knot)?;
    let id = app.model_material(surface, 0).unwrap();
    *app.material(id) = StandardMaterial::new().color(0xfff784).lambert();
    let mut parts = Model::from_glb(flower)?.into_meshes().into_iter();
    let mut part = |key| -> Result<_, String> {
        let mut mesh = parts.next().ok_or("Missing Flower mesh")?;
        mesh.transform = Mat4::from_rotation_x(PI) * Mat4::from_scale(Vec3::splat(7.));
        app.add_mesh(key, mesh)
    };
    let blossom = part("Blossom")?;
    let stem = part("Stem")?;
    let mut rng = Random::default();
    let flowers = (0..N)
        .map(|_| Flower {
            color: PALETTE[(rng.next() * 5.) as usize],
            age: 0.,
            pose: Mat4::IDENTITY,
        })
        .collect();
    let mut field = Field {
        surface,
        blossom,
        stem,
        sampler,
        flowers,
        rng,
        initial: rng,
        batch: Vec::with_capacity(N),
        tick: 0,
    };
    field.reset();
    Ok((app, field))
}
impl Field {
    fn reset(&mut self) {
        self.rng = self.initial;
        self.tick = 0;
        for f in &mut self.flowers {
            f.age = self.rng.next() as f32;
            f.pose = pose(&self.sampler, &mut self.rng);
        }
    }
    pub fn frame(&mut self, app: &mut App, tick: u32) {
        if tick < self.tick {
            self.reset();
        }
        while self.tick < tick {
            for f in &mut self.flowers {
                f.age = (f64::from(f.age) + 0.005) as f32;
                if f.age >= 1. {
                    f.age = 0.001;
                    f.pose = pose(&self.sampler, &mut self.rng);
                }
            }
            self.tick += 1;
        }
        let t = tick as f32 / 60.;
        let (x, y) = ((t / 4.).sin(), (t / 2.).sin());
        for id in [self.surface, self.stem, self.blossom] {
            app.object(id).set_rotation(x, y, 0.);
        }
        app.lighting.points[0].position =
            (Mat4::from_rotation_x(x) * Mat4::from_rotation_y(y)).transform_vector3(LAMP);
        self.batch.clear();
        for f in &self.flowers {
            let s = 1. - (2. * f.age - 1.).abs().powi(3);
            self.batch
                .push(Instance::new(f.color).scale(s, s, s).transformed(f.pose));
        }
        app.set_mesh_instances(self.blossom, &self.batch).unwrap();
        for i in &mut self.batch {
            i.color = [255; 4];
        }
        app.set_mesh_instances(self.stem, &self.batch).unwrap();
    }
}
