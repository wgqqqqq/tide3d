//! One bounded world, a fixed-step pilot and a reusable pool of terrain tiles.
//! cargo tide run desktop frontier
use tide3d::prelude::*;

const SIDE: usize = 16;
const CELLS: usize = 25;
type Tile = [Instance; SIDE * SIDE];
const BYTES: usize = size_of::<Tile>();

fn terrain(key: Cell) -> Tile {
    std::array::from_fn(|i| {
        let x = (key.x * SIDE as i32 + (i % SIDE) as i32) as f32;
        let z = (key.z * SIDE as i32 + (i / SIDE) as i32) as f32;
        let h = 1.35 * (x * 0.21 + z * 0.16).sin()
            + 1.2 * (x * 0.095 - z * 0.18).cos()
            + 0.7 * (x * 0.54 + z * 0.35).sin()
            + 0.3 * (x + z * 1.3).cos();
        let colors = [
            0x155589, 0x116ca0, 0x118fbd, 0x19abcd, 0x50d5d7, 0xf8d898, 0xa4c54d, 0x60aa5d,
            0x268e67, 0x18665d, 0x244c54,
        ];
        let band = (h * 1.6 + 4.).clamp(0., 10.) as usize;
        let top = if band < 5 {
            0.
        } else {
            (band - 4) as f32 * 0.48
        };
        Instance::new(colors[band])
            .at(x, top * 0.5 - 0.6, z)
            .scale(1., top + 1.2, 1.)
    })
}

struct Flight {
    world: World,
    player: Entity,
    plane: NodeId,
    map: WorldPartition,
    center: Option<Cell>,
    stream: AssetStream<Tile, Cell>,
    slots: [(Option<Cell>, NodeId); CELLS],
}

impl Flight {
    fn new(app: &mut App) -> Result<Self, String> {
        app.background = 0x93d3ea;
        app.title = "Tide3D / Frontier".into();
        app.camera = PerspectiveCamera::new(40., 0.1, 115.);
        let plane = app.add(Object::group());
        for (color, scale, offset) in [
            (0xff5123, [2.8, 0.55, 0.54], [0., 0., 0.]),
            (0xffac30, [0.76, 0.14, 3.7], [0.35, 0., 0.]),
            (0xfff5d2, [0.54, 0.11, 1.25], [-1.18, 0.18, 0.]),
            (0xff4b21, [0.47, 0.70, 0.13], [-1.16, 0.4, 0.]),
            (0x183553, [0.66, 0.32, 0.43], [0.21, 0.34, 0.]),
            (0xfff5d2, [0.36, 0.48, 0.48], [1.46, 0., 0.]),
        ] {
            app.add_to(
                plane,
                Object::cube(color)
                    .scale(scale[0], scale[1], scale[2])
                    .at(offset[0], offset[1], offset[2]),
            );
        }
        let mut world = World::new([-100_000.; 2], [100_000.; 2]);
        let player = world.spawn(Vec3::new(-8., 5., -8.), Shape::Actor);
        let slots = std::array::from_fn(|_| {
            let node = app.add_instances(Geometry::Box, SIDE * SIDE, |_| Instance::new(0));
            app.object(node).set_visible(false);
            (None, node)
        });
        Ok(Self {
            world,
            player,
            plane,
            map: WorldPartition::new(SIDE as f32, 2)?,
            center: None,
            stream: AssetStream::new(BYTES * CELLS, size_of_val),
            slots,
        })
    }
}

impl Game for Flight {
    fn fixed_update(&mut self, _: &mut App, step: Step) {
        let t = step.tick as f32 * step.delta;
        self.world
            .step(self.player, Vec3::new(8., 0., 3. * (t * 0.65).cos()));
    }

    fn update(&mut self, app: &mut App, time: Time) {
        let pos = self.world.position(self.player).unwrap();
        let cells = self.map.cells(pos).unwrap();
        let center = cells.clone().next();
        if center != self.center {
            self.stream.plan(cells.map(|key| (key, BYTES))).unwrap();
            self.center = center;
            for (key, node) in &mut self.slots {
                if key.is_some_and(|k| self.stream.get(&k).is_none()) {
                    app.object(*node).set_visible(false);
                    *key = None;
                }
            }
        }
        // A host can complete the same jobs asynchronously. This scene uses
        // cheap generated terrain, with a fixed publication budget per frame.
        for _ in 0..3 {
            let Some(job) = self.stream.next_job() else {
                break;
            };
            let key = *job.key();
            assert!(job.complete(Ok(terrain(key))));
            let tile = self.stream.get(&key).unwrap();
            let (slot, node) = self.slots.iter_mut().find(|(k, _)| k.is_none()).unwrap();
            *slot = Some(key);
            let mut batch = app.instanced(*node);
            for (i, instance) in tile.iter().enumerate() {
                batch.set_at(i, *instance);
            }
            app.object(*node).set_visible(true);
        }
        let t = time.elapsed;
        app.object(self.plane)
            .set_position(pos.x, pos.y + 0.2 * (2. * t).sin(), pos.z)
            .set_rotation(0.22 * (t * 0.65).sin(), -0.34 * (t * 0.65).cos(), 0.04);
        app.camera.eye = pos + Vec3::new(-8., 8., 9.);
        app.camera.target = pos + Vec3::new(1., -1., 0.);
    }
}

fn replay(hz: u32) -> Result<(Vec3, usize), String> {
    let mut app = App::new();
    let mut runtime = GameLoop::new(Flight::new(&mut app)?);
    for frame in 1..=hz * 12 {
        runtime.advance(
            &mut app,
            Time {
                delta: 1. / hz as f32,
                elapsed: frame as f32 / hz as f32,
                aspect: 1.6,
            },
        );
        app.scene.batches();
    }
    assert_eq!(runtime.tick(), 720);
    let flight = runtime.game;
    let stats = flight.stream.stats();
    assert_eq!(stats.resident_bytes, CELLS * BYTES);
    assert!(stats.evicted > 0);
    assert!(
        flight
            .slots
            .iter()
            .all(|(key, node)| key.is_some() && app.object(*node).visible())
    );
    Ok((flight.world.position(flight.player).unwrap(), stats.evicted))
}

fn main() -> AppResult {
    if std::env::args().nth(1).as_deref() == Some("--check") {
        let (p, evicted) = replay(30)?;
        assert_eq!((p, evicted), replay(120)?);
        println!(
            "{}",
            serde_json::json!({"ticks":720,"presentation_hz":[30,120],"end":p.to_array(),
          "terrain_instances":CELLS*SIDE*SIDE,"cells":CELLS,"evictions":evicted,"managed_bytes":CELLS*BYTES})
        );
        return Ok(());
    }
    let mut app = App::new();
    let flight = Flight::new(&mut app)?;
    app.run_game(flight)
}

#[test]
fn changing_frame_rate_preserves_flight_and_recycling() {
    assert_eq!(replay(30).unwrap(), replay(120).unwrap());
}
