//! cargo run --release --locked --example streaming
//! Read a real GLB on the worker. Each cell gets its own baked animation
//! pose and transform. The CPU budget covers indexed geometry and RGBA8 only.
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tide3d::{Mat4, Mesh};
use tide3d_assets::AssetStream;
use tide3d_gltf::Model;
use tide3d_world::{Cell, Shape, Vec3, World, WorldPartition};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIDE: f32 = 16.;
const HOME: Cell = Cell { x: -1, z: 0 };
const CAPACITY: usize = 2;
const SLOTS: usize = 5;

struct Tile {
    key: Cell,
    meshes: Vec<Mesh>,
}

impl Tile {
    fn load(key: Cell, broken: bool) -> std::result::Result<Self, String> {
        let mut bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/examples/data/reef.glb"
        ))
        .map_err(|error| error.to_string())?;
        if broken {
            bytes.truncate(16);
        }
        let mut model = Model::from_glb(&bytes)?;
        let phase = (key.x + 3 * key.z).rem_euclid(17) as f32 / 17.;
        model.sample(phase * model.duration())?;
        let mut meshes = model.into_meshes();
        let offset =
            Mat4::from_translation(Vec3::new(key.x as f32 + 0.5, 0., key.z as f32 + 0.5) * SIDE);
        for mesh in &mut meshes {
            mesh.transform = offset * mesh.transform;
        }
        Ok(Self { key, meshes })
    }

    fn payload(&self) -> usize {
        let mut textures = HashSet::new();
        let mut bytes = 0;
        for mesh in &self.meshes {
            bytes += size_of_val(mesh.vertices.as_slice()) + size_of_val(mesh.indices.as_slice());
            if let Some(image) = &mesh.material.texture
                && textures.insert(Arc::as_ptr(image))
            {
                bytes += image.rgba.len();
            }
        }
        bytes
    }
}

// A real host calls pump once per frame. This harness waits for each stop
// to settle, except for the deliberate immediate reversal at the far stop.
fn settle(stream: &mut AssetStream<Tile, Cell>, budget: usize) -> Result<usize> {
    let start = Instant::now();
    let mut published = 0;
    loop {
        let added = stream.pump(1)?;
        assert!(added <= 1);
        published += added;
        let s = stream.stats();
        assert!(s.resident_bytes <= s.reserved_bytes && s.reserved_bytes <= budget);
        assert!(s.in_flight <= CAPACITY);
        if s.queued == 0 && s.in_flight == 0 {
            assert_eq!(s.cache.pending, 0);
            return Ok(published);
        }
        if start.elapsed() > Duration::from_secs(20) {
            return Err("decode timeout".into());
        }
        std::thread::sleep(Duration::from_millis(1));
    }
}

fn main() -> Result<()> {
    let map = WorldPartition::new(SIDE, 1)?;
    let mut world = World::new([-500.; 2], [500.; 2]);
    let player = world.spawn(Vec3::ZERO, Shape::Actor);
    // Stand-in for a manifest's maximum payload per tile.
    let bytes = Tile::load(HOME, false)?.payload();
    let budget = bytes * SLOTS;
    let corrupt = Arc::new(AtomicBool::new(false));
    let worker_flag = corrupt.clone();
    let mut stream = AssetStream::background(budget, Tile::payload, CAPACITY, move |cell| {
        Tile::load(cell, worker_flag.swap(false, Ordering::Relaxed))
    })?;
    let mut stops: Vec<Value> = vec![];
    let mut reader = None;
    for (label, x, pause) in [
        ("home", -0.25, true),
        ("east", 0.25, true),
        ("jump", 320., false),
        ("return", -0.25, true),
    ] {
        assert!(world.teleport(player, Vec3::new(x, 0., 1.)));
        let cells = map.cells(world.position(player).unwrap())?;
        let center = cells.clone().next().unwrap();
        stream.plan(cells.clone().map(|key| (key, bytes)))?;
        let published = if pause {
            settle(&mut stream, budget)?
        } else {
            stream.pump(0)?
        };
        let stats = stream.stats();
        assert_eq!(stats.skipped, 4);
        if pause {
            assert_eq!(stats.cache.ready, SLOTS);
            for cell in cells.take(SLOTS) {
                assert_eq!(stream.get(&cell).unwrap().key, cell);
            }
        } else {
            assert_eq!(stats.in_flight, CAPACITY);
            assert_eq!(published, 0);
        }
        if label == "home" {
            reader = stream.get(&HOME);
            assert!(Arc::ptr_eq(
                reader.as_ref().unwrap(),
                &stream.get(&HOME).unwrap()
            ));
        }
        stops.push(json!({
            "stop":label,"center":[center.x,center.z],"newPublications":published,
            "residentBytes":stats.resident_bytes,"retiredBytes":stats.retired_bytes,
            "queued":stats.queued,"workerSlots":stats.in_flight,"skipped":stats.skipped,
            "evictedTotal":stats.evicted,"ticketsTotal":stats.cache.loads,
        }));
    }
    assert_eq!(stops[1]["newPublications"], 3);
    assert_eq!(stream.stats().cache.stale, 5);
    assert_eq!(stream.stats().retired_bytes, bytes);
    assert_eq!(reader.as_ref().unwrap().key, HOME);
    drop(reader);
    assert_eq!(stream.stats().retired_bytes, 0);

    // Reject a truncated GLB, then retry. A reader holds the old visible pose.
    let previous = stream.get(&HOME).unwrap();
    corrupt.store(true, Ordering::Relaxed);
    assert!(stream.reload(&HOME));
    assert_eq!(settle(&mut stream, budget)?, 0);
    assert!(stream.error(&HOME).is_some());
    assert!(Arc::ptr_eq(&previous, &stream.get(&HOME).unwrap()));
    assert!(stream.reload(&HOME));
    assert_eq!(settle(&mut stream, budget)?, 1);
    assert!(stream.error(&HOME).is_none());
    assert_eq!(stream.stats().retired_bytes, bytes);
    drop(previous);
    let stats = stream.stats();
    assert_eq!(stats.retired_bytes, 0);
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "fixture":"reef.glb","cellSize":SIDE,"radius":1,"payloadPerTile":bytes,
            "budgetBytes":budget,"maxWorkerSlots":CAPACITY,"maxResultsPerPump":1,
            "stops":stops,"tickets":stats.cache.loads,"published":stats.cache.published,
            "stale":stats.cache.stale,"rejected":stats.cache.failures,
            "residentBytes":stats.resident_bytes,"retiredBytes":stats.retired_bytes
        }))?
    );
    Ok(())
}
