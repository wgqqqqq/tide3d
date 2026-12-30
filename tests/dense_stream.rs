//! Explicit GPU tests. Run with:
//! cargo test --locked --release -p tide3d --test dense_stream -- --ignored --test-threads=1 --nocapture
#![cfg(not(target_arch = "wasm32"))]

use std::{error::Error, time::Instant};
use tide3d::{
    App, BatchRenderer, Frame, Instance, Mat4, Material, Mesh, RenderMode, SyncStats, Vec3, Vertex,
    driven::RenderPath, wgpu as gpu,
};

fn setup() -> Result<(gpu::Device, gpu::Queue, BatchRenderer), Box<dyn Error>> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    eprintln!(
        "{} ({:?})",
        adapter.get_info().name,
        adapter.get_info().backend
    );
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let mut renderer = BatchRenderer::new(&device);
    let triangle = Mesh {
        vertices: [
            [-0.025, -0.025, 0.25],
            [0.025, -0.025, 0.25],
            [0., 0.025, 0.25],
        ]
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
    renderer.upload(&device, &queue, 1, &triangle)?;
    Ok((device, queue, renderer))
}

fn instance(x: f32, y: f32) -> Instance {
    Instance {
        matrix: Mat4::from_translation(Vec3::new(x, y, 0.)).to_cols_array(),
        color: [252, 142, 17, 255],
    }
}

#[test]
#[ignore = "requires a wgpu adapter with indirect draws"]
fn dense_updates_match_direct_and_rebuild_visible_ids() -> Result<(), Box<dyn Error>> {
    let (device, queue, mut renderer) = setup()?;
    let mut app = App::new();
    let target = device.create_texture(&gpu::TextureDescriptor {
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
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = target.create_view(&Default::default());
    let buffer = |size| {
        device.create_buffer(&gpu::BufferDescriptor {
            label: None,
            size,
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        })
    };
    let counts = buffer(8);
    let image = buffer(64 * 256);
    let mut draw = |r: &mut BatchRenderer,
                    mode,
                    visible: Option<u32>,
                    dispatches: u32|
     -> Result<Vec<u8>, Box<dyn Error>> {
        app.set_render_mode(mode);
        let mut encoder = device.create_command_encoder(&Default::default());
        r.render(
            Frame {
                device: &device,
                queue: &queue,
                target: &view,
                encoder: &mut encoder,
                format: target.format(),
                size: (64, 64),
            },
            &app,
            Mat4::IDENTITY,
            Vec3::Z,
        )?;
        let graph = r.frame_graph();
        let read = r.copy_draw_counts(&mut encoder, &counts);
        assert_eq!(read, visible.is_some());
        assert_eq!(
            graph.path,
            if read {
                RenderPath::Instanced
            } else {
                RenderPath::Direct
            }
        );
        assert_eq!(graph.visibility_dispatches(), dispatches);
        encoder.copy_texture_to_buffer(
            target.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &image,
                layout: gpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(256),
                    rows_per_image: Some(64),
                },
            },
            target.size(),
        );
        queue.submit([encoder.finish()]);
        let (tx, rx) = std::sync::mpsc::channel();
        for buf in [&image, &counts] {
            let done = tx.clone();
            buf.slice(..)
                .map_async(gpu::MapMode::Read, move |status| done.send(status).unwrap());
        }
        device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        rx.recv()??;
        if let Some(expected) = visible {
            let args = counts.slice(..).get_mapped_range()?;
            let actual = bytemuck::cast_slice::<u8, u32>(&args);
            assert_eq!(actual, [expected, 0]);
            eprintln!(
                "source={} indirect={} dispatches={dispatches}",
                r.stats().instances,
                actual[0]
            );
        }
        let pixels = image.slice(..).get_mapped_range()?.to_vec();
        counts.unmap();
        image.unmap();
        Ok(pixels)
    };

    // Moving agents cross the clip volume while the batch changes length.
    let mut data = Vec::new();
    let mut kernels = 0;
    for (count, inside) in [
        (10_000, 2_500),
        (100_000, 25_000),
        (100_000, 0),
        (10_000, 5_000),
        (100, 50),
        (10_000, 100),
    ] {
        data.clear();
        data.extend((0..count).map(|i| {
            let x = (i % 30) as f32 / 16. - 0.9;
            let y = (i / 30 % 30) as f32 / 16. - 0.9;
            instance(if i < inside { x } else { x + 4. }, y)
        }));
        let old = resident_pointer(&renderer);
        let new = data.as_ptr();
        let stats = renderer.sync_dense(&device, &queue, 1, &mut data)?;
        assert_eq!(stats.bytes, count * size_of::<Instance>());
        assert_eq!(resident_pointer(&renderer), new);
        assert_eq!(old, data.as_ptr());
        assert_eq!(renderer.stats().instances, count);
        let direct = draw(&mut renderer, RenderMode::Direct, None, 0)?;
        let graph = renderer.frame_graph();
        assert_eq!(graph.raster_pipeline_creations, usize::from(kernels == 0));
        assert_eq!(graph.instance_pipeline_count, kernels);
        assert_eq!(graph.instance_pipeline_creations, 0);
        // Force GPU for a small cropped window that Auto would draw directly.
        let (mode, dirty) = if count == 100 {
            (RenderMode::GpuDriven, 1) // fused compaction
        } else {
            (RenderMode::Auto, 3) // classify, prefix sums, scatter
        };
        let driven = draw(&mut renderer, mode, Some(inside as u32), dirty)?;
        let graph = renderer.frame_graph();
        assert_eq!(graph.raster_pipeline_creations, usize::from(kernels == 0));
        assert_eq!(graph.raster_pipeline_count, 2);
        // Only the initial large stream and first short one need new kernels.
        let required = kernels.max(if dirty == 1 { 4 } else { 3 });
        assert_eq!(graph.instance_pipeline_creations, required - kernels);
        assert_eq!(graph.instance_pipeline_count, required);
        kernels = required;
        assert!(driven == direct);
        assert_eq!(
            driven.as_chunks::<4>().0.iter().any(|p| *p != driven[..4]),
            inside > 0
        );
        let cached = draw(&mut renderer, RenderMode::GpuDriven, Some(inside as u32), 0)?;
        assert!(cached == direct);
        assert_eq!(renderer.frame_graph().instance_pipeline_creations, 0);
        assert_eq!(renderer.frame_graph().raster_pipeline_creations, 0);

        // Alternate full simulation output and sparse edits on the same mesh.
        // The last row of the current window is outside. Move just that row
        // into an unoccupied corner, then change only its tint.
        let mut sparse = renderer.resident_instances(1).unwrap().to_vec();
        sparse[count - 1] = instance(0.96, 0.96);
        let stats = renderer.sync(&device, &queue, 1, &sparse)?;
        assert_eq!(stats.bytes, size_of::<Instance>());
        assert_eq!(resident_pointer(&renderer), new);
        let expected = Some(inside as u32 + 1);
        let moved = draw(&mut renderer, RenderMode::GpuDriven, expected, dirty)?;
        assert!(moved != cached);
        sparse[count - 1].color = [24, 247, 247, 255];
        let stats = renderer.sync(&device, &queue, 1, &sparse)?;
        assert_eq!(stats.bytes, size_of::<Instance>());
        assert_eq!(renderer.resident_instances(1).unwrap(), &sparse);
        let tinted = draw(&mut renderer, RenderMode::GpuDriven, expected, 0)?;
        assert!(tinted != moved);
        assert!(tinted == draw(&mut renderer, RenderMode::Direct, None, 0)?);
        assert_eq!(renderer.sync(&device, &queue, 1, &sparse)?.bytes, 0);
    }
    let size = renderer.stats().instances;
    let old = resident_pointer(&renderer);
    data.last_mut().unwrap().matrix[14] = f32::NAN;
    assert!(renderer.sync_dense(&device, &queue, 1, &mut data).is_err());
    assert_eq!(resident_pointer(&renderer), old);
    assert_eq!(renderer.stats().instances, size);
    let mut same = renderer.resident_instances(1).unwrap().to_vec();
    assert_eq!(renderer.sync(&device, &queue, 1, &same)?.bytes, 0);
    same.clear();
    renderer.sync_dense(&device, &queue, 1, &mut same)?;
    assert_eq!(same.as_ptr(), old);
    assert_eq!(renderer.stats().instances, 0);
    same.clear();
    same.extend([instance(0., 0.), instance(4., 0.)]);
    renderer.sync_dense(&device, &queue, 1, &mut same)?;
    assert!(same.is_empty());
    let initial = draw(&mut renderer, RenderMode::GpuDriven, Some(1), 1)?;
    // Taking ownership of the same rows leaves the visibility result valid.
    let mut rows = renderer.resident_instances(1).unwrap().to_vec();
    assert_eq!(
        renderer.sync_owned(&device, &queue, 1, &mut rows)?.writes,
        0
    );
    assert!(draw(&mut renderer, RenderMode::GpuDriven, Some(1), 0)? == initial);
    rows[0].color = [11, 232, 47, 255];
    renderer.sync_owned(&device, &queue, 1, &mut rows)?;
    let colored = draw(&mut renderer, RenderMode::GpuDriven, Some(1), 0)?;
    assert!(colored != initial);
    rows[1] = instance(0.5, 0.);
    renderer.sync_owned(&device, &queue, 1, &mut rows)?;
    let moved = draw(&mut renderer, RenderMode::GpuDriven, Some(2), 1)?;
    assert!(moved != colored);
    assert!(moved == draw(&mut renderer, RenderMode::Direct, None, 0)?);
    Ok(())
}

fn resident_pointer(renderer: &BatchRenderer) -> *const Instance {
    renderer.resident_instances(1).unwrap().as_ptr()
}

#[test]
#[ignore = "requires a compute-capable wgpu adapter"]
fn owned_stream_reuses_storage_and_writes_changed_spans() -> Result<(), Box<dyn Error>> {
    let (device, queue, mut renderer) = setup()?;
    let (d, q) = (&device, &queue);
    let publish =
        |r: &mut BatchRenderer, input: &mut Vec<Instance>, records, writes, allocations| {
            let old = resident_pointer(r);
            let new = input.as_ptr();
            let expected = SyncStats {
                bytes: records * size_of::<Instance>(),
                writes,
                allocations,
                scanned: input.len(),
                sparse: 0,
            };
            let stats = r.sync_owned(d, q, 1, input).unwrap();
            assert_eq!(stats, expected);
            assert_eq!(resident_pointer(r), new);
            assert_eq!(input.as_ptr(), old);
            eprintln!("{stats:?}");
        };
    let a = instance(0., 0.);
    let b = instance(0.5, 0.);
    let mut rows = vec![a; 64];
    assert!(renderer.contains(1));
    publish(&mut renderer, &mut rows, 64, 1, 1);
    rows.resize(64, a);
    publish(&mut renderer, &mut rows, 0, 0, 0);
    rows[0] = b;
    rows[63] = b;
    publish(&mut renderer, &mut rows, 2, 2, 0);
    // A malformed last span cannot commit the earlier span or exchange storage.
    let old = resident_pointer(&renderer);
    let new = rows.as_ptr();
    rows[63].matrix[15] = f32::NAN;
    assert!(renderer.sync_owned(d, q, 1, &mut rows).is_err());
    assert_eq!(resident_pointer(&renderer), old);
    assert_eq!(rows.as_ptr(), new);
    assert_eq!(renderer.resident_instances(1).unwrap()[0], b);
    rows.fill(instance(-0.5, 0.));
    publish(&mut renderer, &mut rows, 64, 1, 0);
    rows.fill(a);
    publish(&mut renderer, &mut rows, 64, 1, 0);
    // Truncation, append, growth beyond capacity and a hide/show cycle.
    rows.clear();
    rows.resize(20, a);
    publish(&mut renderer, &mut rows, 0, 0, 0);
    publish(&mut renderer, &mut rows, 44, 1, 0);
    rows.resize(65, a);
    publish(&mut renderer, &mut rows, 65, 1, 1);
    rows.clear();
    publish(&mut renderer, &mut rows, 0, 0, 0);
    assert_eq!(renderer.stats().instances, 0);
    publish(&mut renderer, &mut rows, 65, 1, 0);

    // A different writer invalidates the snapshot even with identical count.
    renderer.sync_planar(d, q, 1, &[[1., 0., 0., -1.]; 65], 0)?;
    rows.resize(65, a);
    let stats = renderer.sync_owned(d, q, 1, &mut rows)?;
    assert_eq!((stats.bytes, stats.writes), (65 * 68, 1));
    assert!(rows.is_empty());
    renderer.resident_output(d, q, 1, 65)?;
    assert!(renderer.contains(1));
    assert!(renderer.resident_instances(1).is_none());
    rows.resize(65, a);
    let stats = renderer.sync_owned(d, q, 1, &mut rows)?;
    assert_eq!(
        (stats.bytes, stats.writes, stats.allocations),
        (65 * 68, 1, 0)
    );
    renderer.remove(1);
    assert!(!renderer.contains(1));
    assert!(renderer.sync_owned(d, q, 1, &mut rows).is_err());
    queue.submit([]);
    device.poll(gpu::PollType::wait_indefinitely())?;
    Ok(())
}

#[test]
#[ignore = "measures CPU upload preparation on a real wgpu device"]
fn bench_dynamic_sync() -> Result<(), Box<dyn Error>> {
    let (device, queue, mut renderer) = setup()?;
    // Time only the sync API, including queue.write_buffer. Generate the
    // input and submit/wait outside the timer. Interleave both strategies.
    for count in [10_000, 100_000] {
        let mut data = vec![instance(0., 0.); count];
        renderer.sync(&device, &queue, 1, &data)?;
        let mut samples = [vec![], vec![]];
        for i in 0..72 {
            for j in [i % 2, 1 - i % 2] {
                let x = (i * 2 + j + 1) as f32;
                for v in &mut data {
                    v.matrix[12] = x;
                }
                let start = Instant::now();
                let stats = if j == 0 {
                    renderer.sync(&device, &queue, 1, &data)?
                } else {
                    renderer.sync_dense(&device, &queue, 1, &mut data)?
                };
                let us = start.elapsed().as_secs_f64() * 1e6;
                assert_eq!(stats.bytes, count * size_of::<Instance>());
                if i >= 8 {
                    samples[j].push(us);
                }
                queue.submit([]);
                device.poll(gpu::PollType::wait_indefinitely())?;
            }
        }
        for (label, mut rows) in ["diff", "dense"].into_iter().zip(samples) {
            rows.sort_unstable_by(f64::total_cmp);
            eprintln!(
                "instances={count} mode={label} sync_cpu_us p50={:.2} p95={:.2}",
                rows[31], rows[60]
            );
        }
    }
    Ok(())
}
