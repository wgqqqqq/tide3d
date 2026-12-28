//! A resident indexed mesh on a real adapter. Exercise both streams, including
//! a pose edit that must not be overwritten when the index list changes.
#![cfg(not(target_arch = "wasm32"))]
use tide3d::{
    BatchRenderer, Frame, Instance, Mat4, Material, Mesh, Vertex, prelude::*, wgpu as gpu,
};

#[test]
#[ignore = "requires a wgpu adapter"]
fn pose_and_indices_survive_alternating_edits() -> Result<(), Box<dyn std::error::Error>> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let target = device.create_texture(&gpu::TextureDescriptor {
        label: None,
        size: gpu::Extent3d {
            width: 64,
            height: 4,
            depth_or_array_layers: 1,
        },
        dimension: gpu::TextureDimension::D2,
        format: gpu::TextureFormat::Rgba8Unorm,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        sample_count: 1,
        mip_level_count: 1,
        view_formats: &[],
    });
    let output = target.create_view(&Default::default());
    let stage = device.create_buffer(&gpu::BufferDescriptor {
        label: None,
        size: 1024,
        usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut renderer = BatchRenderer::new(&device);
    let mut app = App::new();
    let mut rest = vec![];
    let vertices = [-0.5, 0.5]
        .into_iter()
        .flat_map(|x| [[x - 0.4, -1.], [x + 0.4, -1.], [x, 1.]])
        .map(|[x, y]| {
            rest.extend_from_slice(&[
                x, y, 0.25, 0., 0., 1., 0., 0., 0., 1., 0., 0., 0.5, 0.5, 0., 0.,
            ]);
            Vertex {
                position: [x, y, 0.25],
                normal: [0., 0., 1.],
                uv: [0.; 2],
            }
        })
        .collect();
    let mesh = Mesh {
        vertices,
        indices: vec![0, 1, 2],
        material: Material::default(),
        transform: Mat4::IDENTITY,
    };
    renderer.upload(&device, &queue, 42, &mesh)?;
    renderer.sync(
        &device,
        &queue,
        42,
        &[Instance {
            matrix: Mat4::IDENTITY.to_cols_array(),
            color: [255, 255, 255, 0],
        }],
    )?;
    let mut view = [0.; 56];
    view[..16].copy_from_slice(&Mat4::IDENTITY.to_cols_array());
    view[18] = 1.;
    view[25] = 1.;
    view[23] = 1.;
    let mut check = |renderer: &mut BatchRenderer,
                     expected: [bool; 2]|
     -> Result<(), Box<dyn std::error::Error>> {
        let mut encoder = device.create_command_encoder(&Default::default());
        renderer.render_three(
            Frame {
                device: &device,
                queue: &queue,
                target: &output,
                format: target.format(),
                encoder: &mut encoder,
                size: (64, 4),
            },
            &mut app,
            &view,
            &[1., 0., 0., 0., 0., 1., 0., 0.],
        )?;
        encoder.copy_texture_to_buffer(
            target.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &stage,
                layout: gpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(256),
                    rows_per_image: Some(4),
                },
            },
            target.size(),
        );
        queue.submit([encoder.finish()]);
        let (tx, rx) = std::sync::mpsc::channel();
        stage
            .slice(..)
            .map_async(gpu::MapMode::Read, move |r| tx.send(r).unwrap());
        device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        {
            let bytes = stage.slice(..).get_mapped_range()?;
            assert_eq!([16, 48].map(|x| bytes[256 + x * 4] > 128), expected);
        }
        stage.unmap();
        Ok(())
    };
    let palette = |dx| {
        [
            Mat4::IDENTITY.to_cols_array(),
            Mat4::from_translation(Vec3::X * dx).to_cols_array(),
        ]
        .concat()
    };
    renderer.pose(&device, &queue, 42, &rest, &palette(0.))?;
    check(&mut renderer, [true, false])?;
    renderer.pose(&device, &queue, 42, &[], &palette(2.))?;
    check(&mut renderer, [false, true])?;
    renderer.update_indices(&device, &queue, 42, &[3, 4, 5])?;
    check(&mut renderer, [false, false])?;
    renderer.pose(&device, &queue, 42, &[], &palette(0.))?;
    renderer.update_indices(&device, &queue, 42, &[0, 1, 2, 3, 4, 5])?;
    assert!(
        renderer
            .update_indices(&device, &queue, 42, &[3, 4, 6])
            .is_err()
    );
    assert!(renderer.pose(&device, &queue, 42, &[], &[0.; 16]).is_err());
    check(&mut renderer, [true, true])?;
    renderer.update_indices(&device, &queue, 42, &[3, 4, 5])?;
    check(&mut renderer, [false, true])?;
    renderer.upload(&device, &queue, 42, &mesh)?;
    assert!(
        renderer
            .pose(&device, &queue, 42, &[], &palette(0.))
            .is_err()
    );
    Ok(())
}
