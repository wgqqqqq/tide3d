//! cargo run --release --locked --features models --example characters
//! The robot follows a detour, waves on arrival and holds the final pose.
#[path = "common/capture.rs"]
mod capture;
use capture::Host;
use serde_json::json;
use std::{fs, io::BufWriter, sync::mpsc};
use tide3d::{
    characters::{AnimationMixer, NavGrid},
    crowd::Crowd,
    gltf::Model,
    prelude::*,
    wgpu as gpu,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 960,
    height: 560,
    depth_or_array_layers: 1,
};
const SCOUT: &[u8] = include_bytes!("../crates/tide3d-gltf/tests/data/scout.glb");

fn position([x, z]: [usize; 2]) -> Vec3 {
    Vec3::new(x as f32 - 2., 0., z as f32 - 1.)
}

fn route(app: &mut App) -> Result<Vec<[usize; 2]>> {
    let mut grid = NavGrid::new(5, 3)?;
    for cell in [[2, 1], [2, 2], [3, 2]] {
        grid.set_blocked(cell, true)?;
        let p = position(cell);
        app.add(
            Object::cube(0x265372)
                .at(p.x, 0.42, p.z)
                .scale(0.92, 0.84, 0.92),
        );
        app.add(
            Object::cube(0x407c98)
                .at(p.x, 0.84, p.z)
                .scale(0.95, 0.06, 0.95),
        );
    }
    let path = grid.path([0, 1], [4, 2]).ok_or("no route")?;
    for z in 0..3 {
        for x in 0..5 {
            let cell = [x, z];
            let p = position(cell);
            let color = if path.contains(&cell) {
                0x48c5c1
            } else {
                0x234155
            };
            app.add(
                Object::cube(color)
                    .at(p.x, -0.07, p.z)
                    .scale(0.955, 0.14, 0.955),
            );
        }
    }
    Ok(path)
}

fn main() -> Result<()> {
    let host = Host::new()?;
    let mut app = App::new();
    app.background = 0x101f32;
    app.gpu_driven = true;
    app.camera = PerspectiveCamera::new(35., 0.1, 50.)
        .at(3.2, 4.9, 7.45)
        .looking_at(0., 0.65, 0.);
    let path = route(&mut app)?;
    let scout = app.add_character(Model::from_glb(SCOUT)?)?;
    app.crowd(scout)?.set_cull_radius(Some(2.3))?;
    let mut view = SceneRenderer::new(&host.device);
    let mut model = Model::from_glb(SCOUT)?;
    let mut mixer = AnimationMixer::default();
    let crowd = Crowd::new(&host.device, &model, 0, &[Playback::default()])?;
    let mut max_error = 0_f32;
    let mut wave = vec![];
    let mut moving = 0;
    let mut checked = 0;
    let arrival = 10 + (path.len() - 1) * 10;
    let mut heading = 0.;
    for tick in 0..=arrival + 40 {
        let now = tick as f32 / 20.;
        app.animation_time = now;
        if tick == 10 {
            app.play(scout, "Walk", 0.3)?;
            mixer.play(&model, "Walk", now, 0.3)?;
        } else if tick == arrival {
            app.play_once(scout, "Wave", 0.2)?;
            mixer.play_once(&model, "Wave", now, 0.2)?;
        }
        let distance = tick.saturating_sub(10) as f32 / 10.;
        let i = (distance as usize).min(path.len() - 1);
        let a = position(path[i]);
        let b = position(path[(i + 1).min(path.len() - 1)]);
        let p = a.lerp(b, distance.fract());
        if tick >= 10 && tick < arrival {
            heading = (b.x - a.x).atan2(b.z - a.z);
            moving += 1;
        }
        app.object(scout)
            .set_position(p.x, p.y, p.z)
            .set_rotation(0., heading, 0.);
        if tick % 5 != 0 && tick != 13 && tick != arrival + 2 {
            continue;
        }
        let pixels = host.capture(&mut view, &mut app)?;
        assert_eq!(view.frame_graph().crowd_actors, 1);
        max_error = max_error.max(check(&host, &crowd, &mixer, &mut model, now)?);
        checked += 1;
        match tick {
            0 => save("idle", &pixels)?,
            13 => save("transition", &pixels)?,
            35 => save("walk", &pixels)?,
            t if t == arrival + 10 => {
                save("wave", &pixels)?;
                wave = pixels;
            }
            t if t == arrival + 40 => {
                save("held", &pixels)?;
                let changed = wave
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .zip(pixels.as_chunks::<4>().0)
                    .filter(|(a, b)| a != b)
                    .count();
                assert!(changed > 300, "wave must change the rendered arm");
            }
            _ => {}
        }
    }
    assert!(max_error < 0.001);
    let report = json!({
        "asset":"Scout","clips":model.clips().iter().map(|c|&c.name).collect::<Vec<_>>(),
        "path":path,"movement_ticks":moving,"rendered_frames":checked,
        "joints":crowd.stats().joints,"max_palette_element_error":max_error,
        "scratch_bytes_per_actor":crowd.stats().scratch_bytes,"palette_bytes_per_actor":crowd.stats().palette_bytes,
        "poses":["idle","transition","walk","wave","held"]
    });
    println!("{}", serde_json::to_string_pretty(&report)?);
    Ok(())
}

// Wait only in this diagnostic. Production rendering never reads palettes back.
fn check(
    host: &Host,
    crowd: &Crowd,
    mixer: &AnimationMixer,
    model: &mut Model,
    now: f32,
) -> Result<f32> {
    let size = crowd.stats().palette_bytes;
    let staging = host.device.create_buffer(&gpu::BufferDescriptor {
        label: Some("Joint readback"),
        size,
        usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = host.device.create_command_encoder(&Default::default());
    crowd.sample_mixer(&host.queue, &mut encoder, mixer, now)?;
    encoder.copy_buffer_to_buffer(crowd.palettes(), 0, &staging, 0, size);
    host.queue.submit([encoder.finish()]);
    let (tx, rx) = mpsc::channel();
    let slice = staging.slice(..);
    slice.map_async(gpu::MapMode::Read, move |r| tx.send(r).unwrap());
    host.device.poll(gpu::PollType::wait_indefinitely())?;
    rx.recv()??;
    mixer.sample(model, now)?;
    let bytes = slice.get_mapped_range()?;
    let mut max_error = 0_f32;
    for (joint, raw) in model
        .palette(0)
        .unwrap()
        .iter()
        .zip(bytes.as_chunks::<64>().0)
    {
        for (expected, actual) in joint
            .to_cols_array()
            .into_iter()
            .zip(bytemuck::pod_read_unaligned::<[f32; 16]>(raw))
        {
            assert!(actual.is_finite());
            max_error = max_error.max((expected - actual).abs());
        }
    }
    Ok(max_error)
}

fn save(name: &str, pixels: &[u8]) -> Result<()> {
    fs::create_dir_all("target/characters")?;
    let path = format!("target/characters/{name}.png");
    let mut png = png::Encoder::new(
        BufWriter::new(fs::File::create(path)?),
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
