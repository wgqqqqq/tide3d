//! cargo run --release --locked --example skin_check
//! Read back every deformed vertex of the reef fixture at and between keyframes.
#[path = "common/reef.rs"]
mod reef;

use serde_json::json;
use std::sync::mpsc;
use tide3d::{Frame, Vec3, Vertex, wgpu as gpu};
use tide3d_gltf::Model;

const REEF: &[u8] = include_bytes!("data/reef.glb");
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn main() -> Result<()> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let info = adapter.get_info();
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let mut fish = reef::Reef::with_gpu(&device, &queue, REEF)?;
    if !fish.gpu_skinning() {
        println!("{}", json!({"supported":false, "adapter":info.name}));
        return Ok(());
    }
    let mut cpu = Model::from_glb(REEF)?;
    let vertex_count: usize = cpu.meshes().iter().map(|m| m.vertices.len()).sum();
    let vertex_bytes = vertex_count * size_of::<Vertex>();
    let palette_bytes = size_of_val(cpu.palette(0).unwrap());
    let readback = device.create_buffer(&gpu::BufferDescriptor {
        label: Some("skinned vertices"),
        size: vertex_bytes as u64,
        usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let target = device
        .create_texture(&gpu::TextureDescriptor {
            label: Some("skin verification"),
            size: gpu::Extent3d {
                width: 256,
                height: 160,
                depth_or_array_layers: 1,
            },
            dimension: gpu::TextureDimension::D2,
            format: FORMAT,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT,
            sample_count: 1,
            mip_level_count: 1,
            view_formats: &[],
        })
        .create_view(&Default::default());
    let mut pos_error = 0_f32;
    let mut normal_error = 0_f32;
    let mut uploaded = 0;
    // reef.glb contains 33 keys at 1/16 second intervals. Check all keys,
    // fractional times, a repeat and a clamped negative seek.
    let times = (0..=32)
        .map(|i| i as f32 / 16.)
        .chain([0.03125, 0.777, 1.862, 1.862, -1.]);
    let mut samples = 0;
    let mut prior = None;
    for time in times {
        cpu.sample(time)?;
        let mut encoder = device.create_command_encoder(&Default::default());
        fish.draw(
            Frame {
                device: &device,
                queue: &queue,
                encoder: &mut encoder,
                target: &target,
                format: FORMAT,
                size: (256, 160),
            },
            time,
            -0.32,
            0.12,
            1.,
        )?;
        let bytes = fish.renderer.palette_bytes();
        assert_eq!(
            bytes,
            if prior == Some(time) {
                0
            } else {
                palette_bytes
            }
        );
        prior = Some(time);
        uploaded += bytes;
        let mut offset = 0;
        for (index, mesh) in cpu.meshes().iter().enumerate() {
            fish.renderer
                .copy_skinned_vertices(&mut encoder, index, &readback, offset)?;
            offset += size_of_val(mesh.vertices.as_slice()) as u64;
        }
        queue.submit([encoder.finish()]);
        let (tx, rx) = mpsc::channel();
        let slice = readback.slice(..);
        slice.map_async(gpu::MapMode::Read, move |status| tx.send(status).unwrap());
        device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let bytes = slice.get_mapped_range()?;
        let vertices: &[Vertex] = bytemuck::cast_slice(&bytes);
        assert_eq!(vertices.len(), vertex_count);
        for (v, expected) in vertices
            .iter()
            .zip(cpu.meshes().iter().flat_map(|m| &m.vertices))
        {
            assert_eq!(v.uv, expected.uv);
            let p = Vec3::from_array(v.position);
            let n = Vec3::from_array(v.normal);
            assert!(
                p.is_finite() && n.is_normalized(),
                "invalid vertex at {time}s"
            );
            pos_error = pos_error.max(p.distance(Vec3::from_array(expected.position)));
            normal_error = normal_error.max(n.distance(Vec3::from_array(expected.normal)));
        }
        drop(bytes);
        readback.unmap();
        samples += 1;
    }
    assert!(pos_error < 1e-4, "max position error {pos_error}");
    assert!(normal_error < 1e-4, "max normal error {normal_error}");
    assert_eq!(uploaded, (samples - 1) * palette_bytes);
    // Restore CPU geometry and release GPU skin bindings on the same renderer.
    fish.model.sample(0.5)?;
    fish.renderer.update(&queue, fish.model.meshes())?;
    assert!(!fish.gpu_skinning());
    println!(
        "{}",
        json!({
            "supported":true, "adapter":info.name, "backend":format!("{:?}", info.backend),
            "samples":samples, "keyframes":33, "vertices_per_sample": vertex_count,
            "max_position_error":pos_error, "max_normal_error":normal_error, "uv_exact":true,
            "full_vertex_bytes":vertex_bytes, "changed_palette_bytes":palette_bytes,
            "repeated_palette_bytes":0, "total_palette_bytes":uploaded,
        })
    );
    Ok(())
}
