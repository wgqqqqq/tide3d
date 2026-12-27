//! Identical transform workload for Tide3D and Bevy. The JS driver runs
//! three.js and verifies all output matrices before publishing timing data.
use bevy_ecs::prelude::*;
use bevy_transform::{
    components::{GlobalTransform, Transform},
    systems::{
        StaticTransformOptimizations, mark_dirty_trees, propagate_parent_transforms,
        sync_simple_transforms,
    },
};
use serde_json::{Value, json};
use std::{hint::black_box, time::Instant};
use tide3d_core::{Mat4, Scene};
const FIXTURE: &[u8] = include_bytes!("../../examples/data/scene.json");
type Batch = [[f32; 16]];
const COUNT: usize = 898;

#[derive(Component)]
struct Slot(usize);

fn spawn(
    world: &mut World,
    node: &Value,
    parent: Option<Entity>,
    count: &mut usize,
    boat: &mut Option<Entity>,
) {
    let pose: [f32; 16] = serde_json::from_value(node["matrix"].clone()).unwrap();
    let mut obj = world.spawn(Transform::from_matrix(Mat4::from_cols_array(&pose)));
    if let Some(parent) = parent {
        obj.insert(ChildOf(parent));
    }
    if node["type"] == "Mesh" {
        obj.insert(Slot(*count));
        *count += 1;
    }
    let id = obj.id();
    if node["name"] == "Sailboat" {
        *boat = Some(id);
    }
    if let Some(children) = node["children"].as_array() {
        for child in children {
            spawn(world, child, Some(id), count, boat);
        }
    }
}

fn bevy() -> impl FnMut(f32, &mut Batch) {
    let doc: Value = serde_json::from_slice(FIXTURE).unwrap();
    let mut world = World::new();
    world.init_resource::<StaticTransformOptimizations>();
    let mut count = 0;
    let mut boat = None;
    spawn(&mut world, &doc["object"], None, &mut count, &mut boat);
    assert_eq!(count, COUNT);
    let boat = boat.unwrap();
    let mut schedule = Schedule::default();
    schedule.add_systems(
        (
            mark_dirty_trees,
            propagate_parent_transforms,
            sync_simple_transforms,
        )
            .chain(),
    );
    let mut query = world.query::<(&Slot, &GlobalTransform)>();
    move |x, dst| {
        world.get_mut::<Transform>(boat).unwrap().translation.x = x;
        schedule.run(&mut world);
        for (slot, global) in query.iter(&world) {
            dst[slot.0] = global.to_matrix().to_cols_array();
        }
    }
}

fn tide() -> impl FnMut(f32, &mut Batch) {
    let mut scene = Scene::from_three_json(FIXTURE).unwrap();
    let boat = scene.find("Sailboat").unwrap();
    let mut pose = scene.local(boat);
    assert_eq!(scene.instances().len(), COUNT);
    move |x, dst| {
        pose.w_axis.x = x;
        scene.set_local(boat, pose);
        for (slot, obj) in dst.iter_mut().zip(scene.instances()) {
            *slot = obj.matrix;
        }
    }
}

fn main() {
    if cfg!(debug_assertions) {
        eprintln!("Rebuild this benchmark with --release");
        std::process::exit(2);
    }
    let args: Vec<_> = std::env::args().collect();
    let frames: usize = args[2].parse().unwrap();
    let warmup: usize = args[3].parse().unwrap();
    match args[1].as_str() {
        "bevy" => run(bevy(), frames, warmup),
        "tide" => run(tide(), frames, warmup),
        _ => panic!("choose tide or bevy"),
    }
}
fn run(mut step: impl FnMut(f32, &mut Batch), frames: usize, warmup: usize) {
    let mut positions = vec![[0.; 16]; COUNT];
    let mut samples = Vec::with_capacity(frames);
    let mut snapshots = Vec::new();
    for i in 0..warmup + frames {
        let x = (i % 128) as f32 / 32.;
        let now = Instant::now();
        step(x, &mut positions);
        black_box(&positions);
        let elapsed = now.elapsed().as_nanos() as u64;
        if i >= warmup {
            samples.push(elapsed);
            if [0, frames / 2, frames - 1].contains(&(i - warmup)) {
                snapshots.push(positions.clone());
            }
        }
    }
    println!("{}", json!({"ns":samples,"snapshots":snapshots}));
}
