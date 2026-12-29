// Force the simulator's masked pipelines on a hardware adapter.
// Only the test build grants COPY_SRC on the two visible-ID lists.
use super::*;
use crate::{
    Frame, Mat4, Material, Mesh, Vec3, Vertex,
    driven::{DrivenRenderer, Key, RenderPath},
};

#[test]
#[ignore = "requires vertex storage and compute"]
fn masked_lod_streams() -> Result<(), Box<dyn std::error::Error>> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let (d, q) = pollster::block_on(adapter.request_device(&Default::default()))?;
    eprintln!(
        "{} {:?}",
        adapter.get_info().name,
        adapter.get_info().backend
    );
    let target = d.create_texture(&gpu::TextureDescriptor {
        label: None,
        size: gpu::Extent3d {
            width: 64,
            height: 64,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: gpu::TextureFormat::Rgba8Unorm,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT,
        view_formats: &[],
    });
    let view = target.create_view(&Default::default());
    let triangle = |width: f32| Mesh {
        vertices: [[-width, -0.01, 0.], [width, -0.01, 0.], [0., 0.01, 0.]]
            .map(|position| Vertex {
                position,
                normal: [0., 0., 1.],
                uv: [0.; 2],
            })
            .to_vec(),
        indices: vec![0, 1, 2],
        material: Material::default(),
        transform: Mat4::IDENTITY,
    };
    for specialized in [false, true] {
        let mut renderer = DrivenRenderer::new(&d);
        renderer.raster = Raster::new(&d, true, true);
        renderer.compute = Some(Compute::configured(&d, &renderer.raster, specialized));
        renderer.set_gpu_driven(true);
        renderer.set_lod_pixels(4.);
        renderer.upload_key(
            &d,
            &q,
            Key::External(1),
            &triangle(0.125),
            &triangle(0.0625),
        )?;
        for (count, empty) in [
            (10_000, false),
            (100_000, false),
            (100_000, true),
            (513, false),
            (512, false),
            (101, true),
            (1, false),
            (100_003, false),
        ] {
            let mut ids = [vec![], vec![]];
            let mut poses = Vec::with_capacity(count);
            for i in 0..count {
                // Yaw by 90 degrees turns the broad axis edge-on, selecting the low mesh.
                let pose = match if empty { 3 } else { i % 4 } {
                    0 | 2 => {
                        ids[0].push(i as u32);
                        [if i % 4 == 0 { 0. } else { 1.125 }, 0.5, 0., -1.]
                    }
                    1 => {
                        ids[1].push(i as u32);
                        [0., 0.5, 1., 0.]
                    }
                    _ => [1.126, 0.5, 0., -1.],
                };
                poses.push(pose);
            }
            renderer.sync_planar(&d, &q, 1, &poses, 0)?;
            let mut encoder = d.create_command_encoder(&Default::default());
            renderer.draw_projected(
                Frame {
                    device: &d,
                    queue: &q,
                    target: &view,
                    encoder: &mut encoder,
                    format: target.format(),
                    size: (64, 64),
                },
                Mat4::IDENTITY,
                Vec3::Z,
            );
            let graph = renderer.frame_graph();
            assert_eq!(graph.path, RenderPath::Masked);
            assert_eq!(
                graph.planar_classified,
                if specialized && count > 512 { count } else { 0 }
            );
            assert_eq!(
                graph.visibility_dispatches(),
                if count > 512 { 3 } else { 1 } + u32::from(!specialized)
            );
            let lists = renderer.batches[0]
                .data
                .as_ref()
                .unwrap()
                .lists
                .as_ref()
                .unwrap();
            let dst = d.create_buffer(&gpu::BufferDescriptor {
                label: None,
                size: 8 + 8 * count as u64,
                usage: Usage::MAP_READ | Usage::COPY_DST,
                mapped_at_creation: false,
            });
            assert!(renderer.copy_draw_counts(&mut encoder, &dst));
            let size = count as u64 * 4;
            for level in 0..2 {
                encoder.copy_buffer_to_buffer(
                    &lists.ids,
                    level * 4 * lists.capacity as u64,
                    &dst,
                    8 + level * size,
                    size,
                );
            }
            q.submit([encoder.finish()]);
            let (tx, rx) = std::sync::mpsc::channel();
            dst.slice(..)
                .map_async(gpu::MapMode::Read, move |s| tx.send(s).unwrap());
            d.poll(gpu::PollType::wait_indefinitely())?;
            rx.recv()??;
            let data = dst.slice(..).get_mapped_range()?;
            let result = bytemuck::cast_slice::<u8, u32>(&data);
            eprintln!(
                "specialized={specialized} n={count} draws={:?} dispatches={}",
                &result[..2],
                graph.visibility_dispatches()
            );
            for (level, mut expected) in ids.into_iter().enumerate() {
                assert_eq!(result[level] as usize, expected.len());
                expected.resize(count, u32::MAX);
                let actual = &result[2 + level * count..][..count];
                assert!(
                    expected == actual,
                    "wrong order or stale mask for LOD {level}"
                );
            }
        }
    }
    Ok(())
}
