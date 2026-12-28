//! cargo run --release --locked --features models --example actors
//! Steer 10,000 independent ECS agents. Compare GPU selection, animation
//! and skinning to drawing every actor with exactly the same CPU state.
#[path = "common/capture.rs"]
mod capture;
use capture::Host;
use serde_json::json;
use std::{fs, io::BufWriter, sync::mpsc, time::Instant};
use tide3d::{prelude::*, wgpu as gpu};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 1024,
    height: 640,
    depth_or_array_layers: 1,
};
const N: usize = 10_000;
const RADIUS: f32 = 4.;
const SCALE: f32 = 0.30;
const REEF: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/examples/data/reef.glb");

struct Patrol {
    home: Vec3,
    phase: f32,
    speed: f32,
}

fn start(i: usize) -> Vec3 {
    Vec3::new((i % 100) as f32 * 2. - 99., (i / 100) as f32 * 2. - 99., 0.)
}

fn population() -> (World, Vec<Entity>, Schedule) {
    let mut world = World::new([-120.; 2], [120.; 2]);
    let entities = (0..N)
        .map(|i| {
            let home = start(i);
            let e = world.spawn(home, Shape::Actor);
            world.insert(
                e,
                Patrol {
                    home,
                    phase: i as f32 * 0.295,
                    speed: 1.1 + (i % 47) as f32 / 40.,
                },
            );
            e
        })
        .collect();
    let mut steps = Schedule::new(Jobs::new(4));
    steps.add(|world, tick| {
        let seconds = tick.tick as f32 * tick.delta;
        world.update_actors::<Patrol>(tick.jobs, |_, p, agent| {
            let t = agent.phase + seconds * agent.speed;
            let (s, c) = t.sin_cos();
            let waypoint = agent.home + Vec3::new(c * 0.18, s * 0.36, (t * 0.7).sin() * 0.24);
            // Smooth pursuit of each agent's own patrol point.
            p + (waypoint - p) * (tick.delta * 8.)
        })
    });
    (world, entities, steps)
}

fn instance(i: usize) -> (Instance, Playback) {
    let p = start(i);
    let tint = [0xffffdd, 0xffa98a, 0x70d4ff, 0xffe493][(i * 13 + i / 100 * 3) % 4];
    (
        Instance::new(tint)
            .at(p.x, p.y, p.z)
            .scale(SCALE, SCALE, SCALE),
        Playback {
            offset: i as f32 * 0.137,
            speed: 0.75 + (i % 41) as f32 * 0.01,
        },
    )
}

// This deliberate GPU wait is for diagnostics. Neither indirect command
// requires a host readback in the game loop.
fn selected(host: &Host, view: &SceneRenderer, group: NodeId) -> Result<usize> {
    let dst = host.device.create_buffer(&gpu::BufferDescriptor {
        label: Some("Visible actor count"),
        size: 4,
        usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = host.device.create_command_encoder(&Default::default());
    assert!(view.copy_crowd_count(group, &mut encoder, &dst));
    host.queue.submit([encoder.finish()]);
    let (tx, rx) = mpsc::channel();
    dst.slice(..)
        .map_async(gpu::MapMode::Read, move |r| tx.send(r).unwrap());
    host.device.poll(gpu::PollType::wait_indefinitely())?;
    rx.recv()??;
    let count = u32::from_le_bytes(dst.slice(..).get_mapped_range()?[..4].try_into()?) as usize;
    dst.unmap();
    Ok(count)
}

fn difference(a: &[u8], b: &[u8]) -> usize {
    a.as_chunks::<4>()
        .0
        .iter()
        .zip(b.as_chunks::<4>().0)
        .filter(|(x, y)| x != y)
        .count()
}

// MSAA coverage and interpolants on a tile GPU can vary slightly even
// between identical draws. Bound both average error and large outliers.
fn compare(a: &[u8], b: &[u8]) -> serde_json::Value {
    assert_eq!(a.len(), b.len());
    let mut total = 0u64;
    let mut max = 0;
    let mut large = 0;
    for (x, y) in a.as_chunks::<4>().0.iter().zip(b.as_chunks::<4>().0) {
        let d = std::array::from_fn::<_, 3, _>(|i| x[i].abs_diff(y[i]));
        let peak = d.into_iter().max().unwrap();
        total += d.into_iter().map(u64::from).sum::<u64>();
        max = max.max(peak);
        large += usize::from(peak > 8);
    }
    let mean = total as f64 / (a.len() / 4 * 3) as f64;
    assert!(
        mean < 0.015 && large < 32,
        "mean channel delta {mean}, peak {max}, {large} outliers"
    );
    json!({"different_pixels":difference(a,b),"max_channel_delta":max,"mean_channel_delta":mean,"pixels_over_8":large})
}

fn save(name: &str, pixels: &[u8]) -> Result<()> {
    fs::create_dir_all("target/actors")?;
    let mut png = png::Encoder::new(
        BufWriter::new(fs::File::create(format!("target/actors/{name}.png"))?),
        SIZE.width,
        SIZE.height,
    );
    png.set_color(png::ColorType::Rgba);
    png.set_depth(png::BitDepth::Eight);
    let mut writer = png.write_header()?;
    writer.write_image_data(pixels)?;
    writer.finish()?;
    Ok(())
}

fn main() -> Result<()> {
    let (mut world, actors, mut schedule) = population();
    let mut app = App::new();
    app.background = 0x09243a;
    app.camera = PerspectiveCamera::new(42., 0.1, 500.).at(0., 0., 18.);
    let group = pollster::block_on(app.load_crowd(REEF, N, instance))?;
    app.crowd(group)?.set_cull_radius(Some(RADIUS))?;
    let host = Host::new()?;
    let mut view = SceneRenderer::new(&host.device);
    let first = host.capture(&mut view, &mut app)?;
    let mut second = SceneRenderer::new(&host.device);
    let repeated = compare(&host.capture(&mut second, &mut app)?, &first);
    let mut simulation = 0.;
    let mut publication = 0.;
    let mut snapshots = vec![];
    for tick in 1..=60 {
        let now = Instant::now();
        schedule.run(&mut world);
        simulation += now.elapsed().as_secs_f64() * 1000.;
        let now = Instant::now();
        app.animation_time = tick as f32 / 60.;
        app.crowd(group)?.update(|i, placement, _| {
            let p = world.position(actors[i]).unwrap();
            *placement = placement.at(p.x, p.y, p.z);
        })?;
        publication += now.elapsed().as_secs_f64() * 1000.;
        if tick % 5 != 0 {
            continue;
        }
        let pixels = host.capture(&mut view, &mut app)?;
        let sent = view.crowd_uploads();
        assert_eq!(sent.placement_bytes, N * size_of::<Instance>());
        assert_eq!((sent.playback_bytes, sent.writes), (0, 1));
        let visible = selected(&host, &view, group)?;
        assert!(visible > 0 && visible < N);
        let graph = view.frame_graph();
        assert_eq!((graph.crowd_actors, graph.crowd_draws), (N, 1));
        assert!(difference(&pixels, &first) > 1000);
        if tick == 60 {
            compare(&host.capture(&mut second, &mut app)?, &pixels);
            assert_eq!(second.crowd_uploads(), sent);
            save("close", &pixels)?;
        }
        snapshots
            .push(json!({"tick":tick,"visible":visible,"pose_workgroups":visible.div_ceil(64)}));
    }
    let moved = actors
        .iter()
        .enumerate()
        .filter(|(i, e)| world.position(**e).unwrap() != start(*i))
        .count();
    assert_eq!(moved, N);
    for (i, e) in actors.iter().enumerate() {
        let p = world.position(*e).unwrap();
        assert_eq!(
            app.crowd(group)?.get(i).unwrap().0.matrix[12..15],
            p.to_array()
        );
    }

    let mut views = vec![];
    for (name, z) in [("near", 18.), ("all", 285.), ("empty", -18.)] {
        app.camera.eye = Vec3::new(0., 0., z);
        app.camera.target = Vec3::new(0., 0., z - 1.);
        app.gpu_driven = true;
        let packed = host.capture(&mut view, &mut app)?;
        let count = selected(&host, &view, group)?;
        if name == "all" {
            assert_eq!(count, N);
            save("all", &packed)?
        }
        if name == "empty" {
            assert_eq!(count, 0)
        }
        app.gpu_driven = false;
        let baseline = host.capture(&mut view, &mut app)?;
        let diff = compare(&packed, &baseline);
        assert_eq!(view.crowd_uploads().writes, 0);
        views.push(json!({"view":name,"visible":count,"pixel_check":diff}));
    }

    app.gpu_driven = true;
    app.camera = PerspectiveCamera::new(42., 0.1, 500.).at(0., 0., 18.);
    let before = host.capture(&mut view, &mut app)?;
    let slot = 5050;
    app.object(group).set_visible(false);
    {
        let mut edit = app.crowd(group)?;
        edit.set_position_at(slot, 1., 1.6, 0.)?;
        edit.set_playback_at(
            slot,
            Playback {
                speed: 0.,
                offset: 0.02,
            },
        )?;
    }
    host.capture(&mut view, &mut app)?;
    assert_eq!(view.crowd_uploads().writes, 0);
    app.object(group).set_visible(true);
    let after = host.capture(&mut view, &mut app)?;
    let sparse = view.crowd_uploads();
    assert_eq!(
        (sparse.placement_bytes, sparse.playback_bytes, sparse.writes),
        (68, 8, 2)
    );
    assert!(difference(&before, &after) > 100);
    let late_comparison = compare(&host.capture(&mut second, &mut app)?, &after);
    assert_eq!(second.crowd_uploads(), sparse);
    compare(&host.capture(&mut view, &mut app)?, &after);
    assert_eq!(view.crowd_uploads().writes, 0);
    app.crowd(group)?.set_cull_radius(None)?;
    let unrestricted = host.capture(&mut view, &mut app)?;
    compare(&after, &unrestricted);
    let report = json!({
        "adapter":host.device.adapter_info().name,"backend":format!("{:?}",host.device.adapter_info().backend),
        "size":[SIZE.width,SIZE.height],"msaa":4,"actors":N,"actors_moved":moved,"ticks":60,
        "mean_simulation_ms":simulation/60.,"mean_cpu_publication_ms":publication/60.,
        "dense_placement_bytes":N*size_of::<Instance>(),"dense_writes":1,
        "sparse_bytes":sparse.placement_bytes+sparse.playback_bytes,"sparse_writes":sparse.writes,
        "unchanged_bytes":0,"dynamic_snapshots":snapshots,"checks":views,"late_view":late_comparison,"repeated_view":repeated,
        "hidden_catch_up":true,"draws_per_group":1,
    });
    println!("{}", serde_json::to_string_pretty(&report)?);
    Ok(())
}

#[test]
fn every_patrol_advances() {
    let (mut world, actors, mut schedule) = population();
    schedule.run(&mut world);
    assert!(
        actors
            .iter()
            .enumerate()
            .all(|(i, &e)| world.position(e).unwrap() != start(i))
    );
}
