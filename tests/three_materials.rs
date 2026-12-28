//! cargo test -p tide3d --test three_materials -- --ignored
#![cfg(not(target_arch = "wasm32"))]

use std::sync::mpsc;
use tide3d::{
    BatchRenderer, Frame, Instance, Mat4, Material, Mesh, Texture, Vertex, prelude::*, wgpu as gpu,
};

#[test]
#[ignore = "requires a physical or software wgpu adapter"]
fn three_cutout_tint_and_transparency() -> Result<(), Box<dyn std::error::Error>> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let format = gpu::TextureFormat::Rgba8Unorm;
    let image = device.create_texture(&gpu::TextureDescriptor {
        label: None,
        size: gpu::Extent3d {
            width: 64,
            height: 4,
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
        size: 1024,
        usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let mut renderer = BatchRenderer::new(&device);
    // Upload foreground first. The blending pass must still follow the opaque
    // background, and must keep the original batch's vertex/texture bindings.
    for id in 0..=1 {
        let front = id == 0;
        let mesh = Mesh {
            vertices: [[-1., -1.], [1., -1.], [-1., 1.], [1., 1.]]
                .map(|[x, y]| Vertex {
                    position: [x, y, if front { 0.25 } else { 0.75 }],
                    normal: if front {
                        [4., 0., 0x00ff00 as f32]
                    } else {
                        [0., 0., 1.]
                    },
                    uv: [1.5 + x * 0.5, 0.5],
                })
                .into(),
            indices: vec![0, 1, 2, 2, 1, 3],
            material: Material {
                texture: front.then(|| {
                    Texture {
                        width: 2,
                        height: 1,
                        rgba: vec![255, 255, 255, 255, 255, 255, 255, 0],
                    }
                    .into()
                }),
                ..Default::default()
            },
            transform: Mat4::IDENTITY,
        };
        renderer.upload(&device, &queue, id, &mesh)?;
        renderer.sync(
            &device,
            &queue,
            id,
            &[Instance {
                matrix: Mat4::IDENTITY.to_cols_array(),
                color: [255, 255, 255, id as u8],
            }],
        )?;
    }
    let mut view = [0.; 56];
    view[..16].copy_from_slice(&Mat4::IDENTITY.to_cols_array());
    view[18] = 1.;
    view[25] = 1.;
    view[23] = 1.;
    view[33] = 64.;
    view[36] = 1.;
    view[37..53].copy_from_slice(&Mat4::IDENTITY.to_cols_array());
    let mut app = App::new();
    let mut check =
        |flags: u32, switches: f32, left: [u8; 3]| -> Result<(), Box<dyn std::error::Error>> {
            let mut encoder = device.create_command_encoder(&Default::default());
            let palette = [
                1.,
                1.,
                1.,
                (16 | 4 | flags) as f32,
                switches,
                1.,
                0.,
                0.,
                1.,
                0.,
                0.,
                8.,
                0.,
                1.,
                0.,
                0.,
            ];
            renderer.render_three(
                Frame {
                    device: &device,
                    queue: &queue,
                    target: &target,
                    encoder: &mut encoder,
                    format,
                    size: (64, 4),
                },
                &mut app,
                &view,
                &palette,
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
            {
                let data = slice.get_mapped_range()?;
                for (x, rgb) in [(16, left), (48, [255, 0, 0])] {
                    let i = 256 + x * 4;
                    let actual = &data[i..i + 3];
                    assert!(
                        actual.iter().zip(rgb).all(|(&a, b)| a.abs_diff(b) <= 2),
                        "rgb at x={x} was {actual:?}, expected {rgb:?}"
                    );
                }
            }
            staging.unmap();
            Ok(())
        };
    let cutoff = 128 << 16;
    check(cutoff, 0., [0, 255, 0])?;
    check(cutoff, 32., [255, 0, 0])?;
    check(32 | 64 | (127 << 8), 0., [129, 126, 0])?;
    check(32 | 64 | (127 << 8), 8., [255, 126, 0])?;
    check(cutoff, 4., [255, 0, 0])?;
    Ok(())
}
