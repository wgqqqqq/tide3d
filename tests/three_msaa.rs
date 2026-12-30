//! cargo test -p tide3d --test three_msaa -- --include-ignored
#![cfg(not(target_arch = "wasm32"))]

use std::sync::mpsc;
use tide3d::{App, BatchRenderer, Frame, Instance, Mat4, Mesh, Vertex, wgpu as gpu};

const COVERAGE: f32 = 16_777_230.;
const TRANSPARENT: u32 = 32;
const NODE_FOG: u32 = 4;
const LINE_LIST: u32 = 8;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn camera(samples: u32, coverage: u32) -> Vec<f32> {
    let mut view = vec![0.; 56];
    view[..16].copy_from_slice(&Mat4::IDENTITY.to_cols_array());
    view[18] = 2.;
    view[25] = 1.;
    if coverage != 0 {
        view.extend([COVERAGE, 0., coverage as f32, 0., 0., 0.]);
    }
    if samples == 1 {
        view.extend([-5., 1.]);
    }
    view
}

#[test]
fn coverage_cannot_alias_depth_or_ordering_data() -> Result<()> {
    let mut legacy = camera(4, 1);
    legacy.extend([-4., 0., 1., 2., 3., 4., -1.]);
    assert_eq!(BatchRenderer::three_view_samples(&legacy)?, 4);
    BatchRenderer::validate_three_view(&legacy, &[0.; 8])?;
    let mut lower_left = camera(4, 1);
    lower_left.extend([-4., 0., -5., 4., 1., 2., 3., 4., -1.]);
    assert_eq!(BatchRenderer::three_view_samples(&lower_left)?, 4);
    BatchRenderer::validate_three_view(&lower_left, &[0.; 8])?;
    let mut single = camera(4, 2);
    single.extend([-2., 0.7, -5., 1., 1., 2., 3., 4., -1.]);
    assert_eq!(BatchRenderer::three_view_samples(&single)?, 1);
    BatchRenderer::validate_three_view(&single, &[0.; 8])?;
    for (samples, flags) in [
        (1, NODE_FOG),
        (4, NODE_FOG | 1),
        (1, LINE_LIST),
        (4, LINE_LIST),
        (4, LINE_LIST | 1),
    ] {
        BatchRenderer::validate_three_view(&camera(samples, flags), &[0.; 8])?;
    }
    for flags in [LINE_LIST | 1, LINE_LIST | 2, LINE_LIST | 4, 16] {
        assert!(BatchRenderer::validate_three_view(&camera(1, flags), &[0.; 8]).is_err());
    }
    let mut depth = camera(4, 1);
    depth.extend([-4., 1.]);
    let mut duplicate = camera(4, 1);
    duplicate.extend([COVERAGE, 0., 1., 0., 0., 0.]);
    let mut out_of_range = camera(4, 1);
    out_of_range[57] = 1.;
    for invalid in [
        depth,
        duplicate,
        out_of_range,
        camera(4, LINE_LIST | NODE_FOG),
        camera(1, NODE_FOG | 1),
        camera(1, 1),
    ] {
        assert!(BatchRenderer::validate_three_view(&invalid, &[0.; 8]).is_err());
    }
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn coverage_resolves_geometry_opacity_and_storage_sprites() -> Result<()> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let image = device.create_texture(&gpu::TextureDescriptor {
        label: None,
        size: gpu::Extent3d {
            width: 64,
            height: 64,
            depth_or_array_layers: 1,
        },
        dimension: gpu::TextureDimension::D2,
        format: gpu::TextureFormat::Rgba8Unorm,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        sample_count: 1,
        mip_level_count: 1,
        view_formats: &[],
    });
    let target = image.create_view(&Default::default());
    let staging = device.create_buffer(&gpu::BufferDescriptor {
        label: None,
        size: 64 * 256,
        usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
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
    let instance = Instance {
        matrix: Mat4::IDENTITY.to_cols_array(),
        color: [255, 255, 255, 0],
    };
    let mut settings = App::new();
    let mut read = |r: &mut BatchRenderer,
                    samples,
                    view: &[f32],
                    flags: u32,
                    switches: f32|
     -> Result<Vec<u8>> {
        let mut encoder = device.create_command_encoder(&Default::default());
        let frame = Frame {
            device: &device,
            queue: &queue,
            target: &target,
            encoder: &mut encoder,
            format: image.format(),
            size: (64, 64),
        };
        let palette = [1., 1., 1., flags as f32, switches, 1., 0., 0.];
        r.render_three(frame, &mut settings, view, &palette)?;
        assert_eq!(r.frame_graph().samples, samples);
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
        let pixels = slice.get_mapped_range()?.to_vec();
        staging.unmap();
        Ok(pixels)
    };
    let mut draw = |r: &mut BatchRenderer, samples, coverage, flags| {
        read(r, samples, &camera(samples, coverage), flags, 0.)
    };
    let partial = |rgba: &[u8]| {
        rgba.as_chunks::<4>()
            .0
            .iter()
            .filter(|p| (1..254).contains(&p[0]))
            .count()
    };
    renderer.upload(&device, &queue, 1, &mesh)?;
    renderer.sync(&device, &queue, 1, &[instance])?;
    renderer.update_indices(&device, &queue, 1, &[0, 1, 2])?;
    for samples in [1, 4, 1, 4] {
        let edge = draw(&mut renderer, samples, 0, 0)?;
        assert_eq!(partial(&edge), if samples == 4 { 64 } else { 0 });
    }
    renderer.update_indices(&device, &queue, 1, &mesh.indices)?;
    // A2C and conventional alpha blending are independent pipeline states.
    let half = 127 << 8;
    let center = (32 * 64 + 32) * 4;
    for (coverage, blend, expected) in [
        (0, 0, 255),
        (0, TRANSPARENT, 128),
        (1, 0, 128),
        (1, TRANSPARENT, 64),
    ] {
        let rgba = draw(&mut renderer, 4, coverage, half | blend)?;
        assert!(
            rgba[center].abs_diff(expected) <= 2,
            "got {} expected {expected}",
            rgba[center]
        );
    }
    // Line packets contain independent pairs. The final unused pairs are
    // degenerate and must never brighten the first endpoint. At 1× the
    // diagonal has one fragment per pixel column, at 4× it has partial edges.
    let opacity = half | TRANSPARENT;
    renderer.update_indices(&device, &queue, 1, &[0, 3, 0, 0, 0, 0])?;
    let line = draw(&mut renderer, 1, LINE_LIST, opacity)?;
    let covered = |p: &[u8]| p.as_chunks::<4>().0.iter().filter(|c| c[0] != 0).count();
    assert!((63..=65).contains(&covered(&line)));
    assert_eq!(line.iter().step_by(4).copied().max(), Some(128));
    let smooth_line = draw(&mut renderer, 4, LINE_LIST, 0)?;
    assert!(partial(&smooth_line) > 32);
    renderer.update_indices(&device, &queue, 1, &[0, 3, 0, 3, 0, 0])?;
    let over = draw(&mut renderer, 1, LINE_LIST, opacity)?;
    assert_eq!(covered(&over), covered(&line));
    assert!(over.iter().step_by(4).copied().max().unwrap().abs_diff(192) <= 1);
    renderer.update_indices(&device, &queue, 1, &mesh.indices)?;
    // Match a GPU-produced billboard: no CPU copy of instance data for sorting.
    let storage = renderer.resident_output(&device, &queue, 1, 1)?;
    queue.write_buffer(&storage, 0, bytemuck::bytes_of(&instance));
    assert!(renderer.resident_instances(1).is_none());
    let hard = draw(&mut renderer, 1, 2, TRANSPARENT)?;
    let smooth = draw(&mut renderer, 4, 3, TRANSPARENT)?;
    assert_eq!(partial(&hard), 0);
    assert!(partial(&smooth) > 100);
    for pixels in [hard, smooth] {
        assert_eq!((pixels[0], pixels[center]), (0, 255));
    }
    let uv = draw(&mut renderer, 4, 7, TRANSPARENT)?;
    assert!(uv[center] > uv[center + 1] && uv[center + 1] > 170 && uv[center + 2] == 0);
    renderer.clear(&device);
    assert_eq!(renderer.frame_graph().samples, 0);
    assert_eq!(renderer.stats().instances, 0);
    renderer.upload(&device, &queue, 1, &mesh)?;
    renderer.sync(&device, &queue, 1, &[instance])?;
    assert_eq!(draw(&mut renderer, 1, 0, 0)?[0], 255);

    // The WebGL origin changes the oriented sample pattern, never the
    // displayed triangle, winding, or the depth and visibility spaces.
    renderer.update_indices(&device, &queue, 1, &[0, 1, 2])?;
    let mut lower = camera(4, 0);
    lower[0] = 0.83;
    lower[5] = 0.73;
    lower.extend([-5., 4.]);
    for mirrored in [false, true, false] {
        let view = if mirrored { &lower[..] } else { &lower[..56] };
        let image = read(&mut renderer, 4, view, 0, 2048.)?;
        assert_eq!(renderer.frame_graph().post_draws, usize::from(mirrored));
        assert_eq!(image[(46 * 64 + 12) * 4], 255);
        assert_eq!(image[(17 * 64 + 48) * 4], 0);
        assert!(partial(&image) > 24);
    }
    // Flat shading derives the face normal after vertex deformation.
    // Use misleading vertex normals so the two paths must differ.
    let mut flat = mesh.clone();
    for v in &mut flat.vertices {
        v.normal = [1., 0., 0.];
    }
    renderer.clear(&device);
    renderer.upload(&device, &queue, 1, &flat)?;
    renderer.sync(&device, &queue, 1, &[instance])?;
    let mut normals = camera(4, 0);
    normals[55] = 1.;
    normals.extend([16_777_220., 0., 1., 0., 0., 0.]);
    let smooth = read(&mut renderer, 4, &normals, 0, 2048.)?;
    assert!(smooth[center] > 248 && smooth[center + 2] < 132);
    // A normal visualization is not attenuated by the scene's fog.
    let mut foggy = normals.clone();
    foggy[32] = 0.25;
    assert_eq!(smooth, read(&mut renderer, 4, &foggy, 0, 2048.)?);
    for flip in [false, true] {
        if flip {
            normals.extend([-5., 4.]);
        }
        let face = read(&mut renderer, 4, &normals, 0, 2048. + 4096.)?;
        assert!(face[center] < 132 && face[center + 2] > 248);
    }
    // In a depth-cleared HUD, the resolve is rgb + (1 - a) * world.
    // Additive glow contributes light without obscuring the previous camera.
    let mut hud = camera(1, LINE_LIST);
    hud[19] = 16_777_216.;
    renderer.update_indices(&device, &queue, 1, &[0, 3, 0, 3, 0, 0])?;
    let glow = read(&mut renderer, 1, &hud, opacity, 8.)?;
    assert!(glow.as_chunks::<4>().0.iter().all(|p| p[3] == 0));
    assert_eq!(glow.iter().step_by(4).copied().max(), Some(255));
    let normal = read(&mut renderer, 1, &hud, opacity, 0.)?;
    assert!(
        normal
            .iter()
            .skip(3)
            .step_by(4)
            .copied()
            .max()
            .unwrap()
            .abs_diff(192)
            <= 1
    );

    // A nonuniform instance scale changes lengths before interpolation.
    // MeshNormalMaterial normalizes the two endpoint normals independently.
    let mut normals = mesh;
    for vertex in &mut normals.vertices {
        if vertex.position[0] > 0. {
            vertex.normal = [1., 0., 0.];
        }
    }
    let mut view = camera(4, 0);
    view[55] = 1.;
    view.extend([16_777_220., 0., 1., 0., 0., 0.]);
    let mut scaled = instance;
    scaled.matrix[10] = 0.25;
    renderer.upload(&device, &queue, 1, &normals)?;
    renderer.sync(&device, &queue, 1, &[scaled])?;
    let image = read(&mut renderer, 4, &view, 0, 0.)?;
    let middle = &image[center..center + 3];
    assert!(
        middle[0].abs_diff(219) <= 2
            && middle[1].abs_diff(128) <= 1
            && middle[2].abs_diff(216) <= 2,
        "{middle:?}"
    );
    Ok(())
}
