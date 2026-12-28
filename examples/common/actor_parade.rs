//! The same animated school for replay hosts. Only placements change on CPU.
//! Each fish has its own clock. Sampling, hierarchy evaluation and skinning
//! stay on the GPU, including on devices without indirect draws.
use std::f32::consts::TAU;
use tide3d::{gltf::Model, prelude::*};

const ACTORS: usize = 10_000;

pub struct Animation {
    pub(super) school: NodeId,
    lanes: Vec<Lane>,
    metrics: [u32; 4],
}

struct Lane {
    angle: f32,
    radius: f32,
    height: f32,
    speed: f32,
    size: f32,
    phase: f32,
    color: u32,
}

// Absolute-time orbits make a replay seek independent of previous frames.
impl Lane {
    fn placement(&self, time: f32) -> Instance {
        let a = self.angle - time * self.speed;
        let (s, c) = a.sin_cos();
        let wave = self.phase + 2. * a + time * 0.62;
        let y = self.height + 3.4 * wave.sin() + 0.24 * (self.angle * 30. + time * 2.).sin();
        let r = self.radius + 2.4 * wave.cos();
        let k = self.size;
        let mut fish = Instance::new(self.color);
        // The original model faces -X. Rotate it toward the orbit tangent.
        fish.matrix = [
            c * k,
            0.,
            -s * k,
            0.,
            0.,
            k,
            0.,
            0.,
            s * k,
            0.,
            c * k,
            0.,
            s * r,
            y,
            c * r,
            1.,
        ];
        fish
    }
}

pub fn create() -> Result<(App, Animation), String> {
    let mut app = App::new();
    app.background = 0x07354f;
    app.fog = Some(Fog::new(app.background, 7., 64.));
    app.camera = PerspectiveCamera::new(52., 0.15, 120.);
    app.add_light(AmbientLight::new(0x99dfff, 0.6))?;
    app.add_light(SunLight::new(0xa8efff, 2.8))?;

    // A basalt reef under the shoal, in one instanced batch.
    app.add_instances(Geometry::Box, 480, |i| {
        let a = i as f32 * 2.39996;
        let r = 1.62 * (i as f32).sqrt();
        let top = -13. + 2. * (a * 4.).sin() + 3. * (-r * 0.19).exp();
        let stone = [0x186577, 0x0d4f61, 0x357f87, 0x187584][i % 4];
        Instance::new(stone)
            .scale(3.4, 20., 3.4)
            .transformed(Mat4::from_rotation_y(a))
            .at(r * a.sin(), top - 10., r * a.cos())
    });

    let model = Model::from_glb(include_bytes!("../data/reef-crowd.glb"))?;
    let metrics = [
        ACTORS as u32,
        model.palette(0).ok_or("missing reef skin")?.len() as u32,
        model
            .meshes()
            .iter()
            .map(|m| m.indices.len() as u32 / 3)
            .sum(),
        (ACTORS * size_of::<Instance>()) as u32,
    ];
    let mut seed = 0x5449_4445u32;
    let mut rand = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed >> 8) as f32 / 16_777_216.
    };
    let mut lanes = Vec::with_capacity(ACTORS);
    let school = app.add_crowd(model, 0, ACTORS, |i| {
        let band = i % 5;
        let radius = 9. + band as f32 * 4.1 + (rand() - 0.5) * 4.;
        let lane = Lane {
            radius,
            angle: rand() * TAU,
            height: (band as f32 - 2.) * 3.8 + (rand() + rand() - 1.) * 5.,
            phase: band as f32 * 1.2,
            speed: (2.25 + rand() * 0.85) / radius,
            size: 0.12 + rand() * 0.14,
            color: [0xff835e, 0xffc054, 0xffedab, 0x68dfed, 0xadcfff][band],
        };
        let pose = lane.placement(0.);
        lanes.push(lane);
        (
            pose,
            Playback {
                offset: rand() * 2.,
                speed: 0.75 + rand() * 0.7,
            },
        )
    })?;
    app.crowd(school)?.set_cull_radius(Some(4.))?;
    let mut animation = Animation {
        school,
        lanes,
        metrics,
    };
    animation.frame(&mut app, 0)?;
    Ok((app, animation))
}

impl Animation {
    pub fn frame(&mut self, app: &mut App, tick: u32) -> Result<(), String> {
        let t = tick as f32 / 60.;
        app.animation_time = t;
        let orbit = 0.22 * t;
        app.camera.eye = Vec3::new(
            37. * orbit.sin(),
            6. + 8. * (0.6 * t).cos(),
            37. * orbit.cos(),
        );
        app.camera.target = Vec3::new(0., 0.5, 0.);
        app.crowd(self.school)?.update(|i, transform, _| {
            *transform = self.lanes[i].placement(t);
        })
    }

    /// Actors, joints per actor, triangles per actor, full placement payload bytes.
    pub fn metrics(&self) -> [u32; 4] {
        self.metrics
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn actors(app: &mut App, animation: &Animation) -> Vec<(Instance, Playback)> {
        let group = app.crowd(animation.school).unwrap();
        (0..group.len()).map(|i| group.get(i).unwrap()).collect()
    }

    #[test]
    fn seeking_restores_all_placements_and_independent_clocks() -> Result<(), String> {
        let (mut app, mut animation) = create()?;
        assert_eq!(animation.metrics(), [10_000, 5, 166, 680_000]);
        animation.frame(&mut app, 221)?;
        let saved = actors(&mut app, &animation);
        assert_ne!(saved[0].1, saved[1].1);
        animation.frame(&mut app, 420)?;
        for ((m, clock), (old, prior)) in actors(&mut app, &animation).iter().zip(&saved) {
            assert_ne!(m, old);
            assert_eq!(clock, prior);
        }
        animation.frame(&mut app, 90)?;
        animation.frame(&mut app, 221)?;
        assert_eq!(saved, actors(&mut app, &animation));
        let (mut fresh, mut replay) = create()?;
        replay.frame(&mut fresh, 221)?;
        assert_eq!(saved, actors(&mut fresh, &replay));
        Ok(())
    }
}
