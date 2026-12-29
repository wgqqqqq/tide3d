//! cargo test --locked -p tide3d --test three_pbr -- --ignored
#![cfg(not(target_arch = "wasm32"))]
use gpu::util::DeviceExt;
use std::sync::mpsc;
use tide3d::{BatchRenderer, Frame, Instance, Mat4, Mesh, Vertex, prelude::*, wgpu as gpu};

#[test]
#[ignore = "requires a physical or software wgpu adapter"]
fn standard_channels_match_scalar_reference_and_normal_scale_reverses_light()
-> Result<(), Box<dyn std::error::Error>> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let format = gpu::TextureFormat::Rgba8Unorm;
    let image = device.create_texture(&gpu::TextureDescriptor {
        label: None,
        size: gpu::Extent3d {
            width: 64,
            height: 8,
            depth_or_array_layers: 1,
        },
        dimension: gpu::TextureDimension::D2,
        format,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        sample_count: 1,
        mip_level_count: 1,
        view_formats: &[],
    });
    let target = image.create_view(&Default::default());
    let staging = device.create_buffer(&gpu::BufferDescriptor {
        label: None,
        size: 2048,
        usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let linear = |pixels: &[u8; 8]| {
        device
            .create_texture_with_data(
                &queue,
                &gpu::TextureDescriptor {
                    label: None,
                    size: gpu::Extent3d {
                        width: 2,
                        height: 1,
                        depth_or_array_layers: 1,
                    },
                    dimension: gpu::TextureDimension::D2,
                    format,
                    usage: gpu::TextureUsages::TEXTURE_BINDING,
                    sample_count: 1,
                    mip_level_count: 1,
                    view_formats: &[],
                },
                gpu::util::TextureDataOrder::LayerMajor,
                pixels,
            )
            .create_view(&Default::default())
    };
    let factors = linear(&[0, 128, 64, 255, 0, 255, 255, 255]);
    let normals = linear(&[217, 128, 218, 255, 38, 128, 218, 255]);
    let mut renderer = BatchRenderer::new(&device);
    let mesh = Mesh {
        vertices: [[-1., -1.], [1., -1.], [-1., 1.], [1., 1.]]
            .map(|[x, y]| Vertex {
                position: [x, y, 0.5],
                normal: [0., 0., 1.],
                uv: [(x + 1.) * 0.5, (y + 1.) * 0.5],
            })
            .into(),
        indices: vec![0, 1, 2, 2, 1, 3],
        material: Default::default(),
        transform: Mat4::IDENTITY,
    };
    renderer.upload(&device, &queue, 1, &mesh)?;
    renderer.sync(
        &device,
        &queue,
        1,
        &[Instance {
            matrix: Mat4::IDENTITY.to_cols_array(),
            color: [255, 255, 255, 0],
        }],
    )?;
    let mut view = [0.; 56];
    view[..16].copy_from_slice(&Mat4::IDENTITY.to_cols_array());
    view[18] = 2.;
    view[20..27].copy_from_slice(&[16777215., 1., 16777215., 1.5, 0.32, 0., 1.]);
    view[55] = 1.; // Orthographic eye. Both samples have the same view vector.
    let mut app = App::new();
    let mut draw = |maps: [Option<&gpu::TextureView>; 3],
                    rough: f32,
                    metal: f32,
                    scale: f32|
     -> Result<[u8; 2], Box<dyn std::error::Error>> {
        let mut params = [0.; 36];
        params[0] = scale;
        params[1] = 1.;
        params[2] = f32::from(maps[0].is_some() && maps[1].is_some());
        for (map, transform) in maps.iter().zip(params[12..].chunks_exact_mut(8)) {
            if map.is_some() {
                transform.copy_from_slice(&[1., 0., 0., 1., 0., 1., 0., 1.]);
            }
        }
        renderer.surface_maps(&device, 1, maps, &params)?;
        let mut encoder = device.create_command_encoder(&Default::default());
        renderer.render_three(
            Frame {
                device: &device,
                queue: &queue,
                target: &target,
                encoder: &mut encoder,
                format,
                size: (64, 8),
            },
            &mut app,
            &view,
            &[0.38, 0.26, 0.1, 3., metal, rough, 0., 0.],
        )?;
        encoder.copy_texture_to_buffer(
            image.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &staging,
                layout: gpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(256),
                    rows_per_image: None,
                },
            },
            image.size(),
        );
        queue.submit([encoder.finish()]);
        let (tx, rx) = mpsc::channel();
        let slice = staging.slice(..);
        slice.map_async(gpu::MapMode::Read, move |r| tx.send(r).unwrap());
        device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let values = {
            let data = slice.get_mapped_range()?;
            [8, 56].map(|x| data[4 * 256 + x * 4])
        };
        staging.unmap();
        Ok(values)
    };
    let rough = 0.9;
    let metal = 0.68;
    let plain = draw([None; 3], rough, metal, 1.)?;
    for (r, m) in [(true, false), (false, true), (true, true)] {
        let expected = draw(
            [None; 3],
            if r { rough * 128. / 255. } else { rough },
            if m { metal * 64. / 255. } else { metal },
            1.,
        )?[0];
        let [left, right] = draw(
            [r.then_some(&factors), m.then_some(&factors), None],
            rough,
            metal,
            1.,
        )?;
        assert!(
            left.abs_diff(expected) <= 2,
            "G={r}, B={m}, got {left}, expected {expected}"
        );
        assert!(right.abs_diff(plain[1]) <= 2);
        assert!(left.abs_diff(right) > 5, "G={r}, B={m}, {left} vs {right}");
    }
    let map = [None, None, Some(&normals)];
    let a = draw(map, rough, 0., 1.)?;
    let b = draw(map, rough, 0., -1.)?;
    let flat = draw(map, rough, 0., 0.)?;
    assert!(a[0] > a[1] + 15 && b[1] > b[0] + 15, "{a:?} {b:?}");
    assert!(flat[0].abs_diff(flat[1]) <= 1);
    assert_eq!(draw([None; 3], rough, metal, 1.)?, plain);
    Ok(())
}
