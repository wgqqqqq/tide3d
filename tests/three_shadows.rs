//! cargo test --locked -p tide3d --test three_shadows -- --ignored
#![cfg(not(target_arch = "wasm32"))]
use tide3d::{BatchRenderer, Frame, Instance, Mat4, Mesh, Vertex, prelude::*, wgpu as gpu};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
struct Rig {
    device: gpu::Device,
    queue: gpu::Queue,
    renderer: BatchRenderer,
    app: App,
}

impl Rig {
    fn new() -> Result<Self> {
        let adapter =
            pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
        let renderer = BatchRenderer::new(&device);
        Ok(Self {
            device,
            queue,
            renderer,
            app: App::new(),
        })
    }
    fn plane(&mut self, id: u32, half: f32, z: f32, normal: [f32; 3]) -> Result<()> {
        let mesh = Mesh {
            vertices: [[-half, -half], [half, -half], [-half, half], [half, half]]
                .map(|[x, y]| Vertex {
                    position: [x, y, z],
                    normal,
                    uv: [0., 0.],
                })
                .into(),
            indices: vec![0, 1, 2, 2, 1, 3],
            material: Default::default(),
            transform: Mat4::IDENTITY,
        };
        self.renderer.upload(&self.device, &self.queue, id, &mesh)?;
        self.place(id, Mat4::IDENTITY)
    }
    fn place(&mut self, id: u32, world: Mat4) -> Result<()> {
        self.renderer.sync(
            &self.device,
            &self.queue,
            id,
            &[Instance {
                matrix: world.to_cols_array(),
                color: [255, 255, 255, id as u8],
            }],
        )?;
        Ok(())
    }
    fn draw(&mut self, view: &[f32], palette: &[f32], height: u32) -> Result<Vec<[u8; 3]>> {
        let format = gpu::TextureFormat::Rgba8Unorm;
        let image = self.device.create_texture(&gpu::TextureDescriptor {
            label: None,
            size: gpu::Extent3d {
                width: 64,
                height,
                depth_or_array_layers: 1,
            },
            dimension: gpu::TextureDimension::D2,
            format,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
            sample_count: 1,
            mip_level_count: 1,
            view_formats: &[],
        });
        let staging = self.device.create_buffer(&gpu::BufferDescriptor {
            label: None,
            size: 256 * height as u64,
            usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let mut encoder = self.device.create_command_encoder(&Default::default());
        self.renderer.render_three(
            Frame {
                device: &self.device,
                queue: &self.queue,
                target: &image.create_view(&Default::default()),
                encoder: &mut encoder,
                format,
                size: (64, height),
            },
            &mut self.app,
            view,
            palette,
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
        self.queue.submit([encoder.finish()]);
        let (tx, rx) = std::sync::mpsc::channel();
        staging
            .slice(..)
            .map_async(gpu::MapMode::Read, move |r| tx.send(r).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let row = staging.slice(..).get_mapped_range()?[128 * height as usize..]
            .chunks_exact(4)
            .take(64)
            .map(|p| [p[0], p[1], p[2]])
            .collect();
        staging.unmap();
        Ok(row)
    }
}

fn camera() -> Vec<f32> {
    let mut view = vec![0.; 56];
    let clip =
        Mat4::orthographic_rh(-2., 2., -2., 2., 0.1, 10.) * Mat4::from_translation(-Vec3::Z * 4.);
    view[..16].copy_from_slice(&clip.to_cols_array());
    view[18] = 4.;
    view[25] = 1.;
    view[55] = 1.;
    view
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn two_point_shadows_straddle_cube_edges_and_release() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 0., [0., 0., 1.])?;
    rig.plane(1, 0.16, 1., [0., 0., 1.])?;
    let palette = [
        1., 1., 1., 9., 0., 1., 0., 0., 0., 0., 0., 4., 0., 1., 0., 0.,
    ];
    let red = [16711680., 12., -1., 0., 2., 0.];
    let blue = [255., 12., 1., 0., 2., 0.];
    let mut draw = |lights: &[[f32; 6]], shadows: &[usize]| -> Result<Vec<[u8; 3]>> {
        let mut view = camera();
        view.extend_from_slice(lights.as_flattened());
        for &slot in shadows {
            let side = if lights[slot - 1][0] == 255. {
                128.
            } else {
                256.
            };
            view.extend([
                16777216.,
                slot as f32,
                6.,
                side,
                -0.001,
                0.,
                1.,
                2.,
                0.1,
                20.,
                0.,
                0.,
            ]);
        }
        let row = rig.draw(&view, &palette, 64)?;
        let graph = rig.renderer.frame_graph();
        assert_eq!(graph.shadow_maps, 6 * shadows.len());
        assert_eq!(graph.shadow_draws, graph.shadow_maps);
        Ok(row)
    };
    let both = draw(&[red, blue], &[1, 2])?;
    let reference = draw(&[red, blue], &[])?;
    // The X and -Z face depths are equal at x=+/-1. Check both sides
    // of each boundary, isolating each light by channel.
    for x in 14..18 {
        assert!(
            both[x][2] < 4 && reference[x][2] > 100 && both[x][0] > 150,
            "{:?}",
            both[x]
        );
        assert!(
            both[x + 32][0] < 4 && reference[x + 32][0] > 100 && both[x + 32][2] > 150,
            "{:?}",
            both[x + 32]
        );
    }
    assert_eq!(draw(&[blue, red], &[1, 2])?, both);
    let moved = draw(&[[16711680., 12., -0.5, 0., 2., 0.], blue], &[1, 2])?;
    assert!(moved[48][0] > 100 && moved[40][0] < 4 && moved[16][2] < 4);
    let blue_only = draw(&[blue], &[1])?;
    assert!(blue_only[16][2] < 4 && blue_only[48][2] > 150 && blue_only[48][0] == 0);
    assert!(draw(&[], &[])?.iter().all(|rgb| *rgb == [0; 3]));
    assert_eq!(draw(&[red, blue], &[1, 2])?, both);
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn transmission_samples_this_frames_opaque_marker_before_display() -> Result<()> {
    let mut rig = Rig::new()?;
    // Tilt the normal to shift the refracted exit left relative to the marker.
    rig.plane(0, 2., 1., [0.8, 0., 0.6])?;
    rig.plane(1, 0.18, 0., [0., 0., 1.])?;
    let palette = [
        1., 1., 1., 3., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0.,
    ];
    let mut params = [0.; 108];
    params[94..103].copy_from_slice(&[1., 1.5, 1., 1., 1., 1., 1., 1., 1.]);
    params[104] = 1.;
    let mut view = camera();
    view.extend([-2., 0.7]);
    for (x, height, transmission) in [
        (-0.5, 64, 1.),
        (0.5, 64, 1.),
        (0.5, 32, 1.),
        (0.5, 32, 0.),
        (-0.5, 64, 1.),
    ] {
        params[94] = transmission;
        rig.renderer
            .physical_maps(&rig.device, 0, [None; 9], &params)?;
        rig.place(1, Mat4::from_translation(Vec3::X * x))?;
        let row = rig.draw(&view, &palette, height)?;
        let lit: Vec<_> = row
            .iter()
            .enumerate()
            .filter_map(|(i, p)| (p[0] > 120 && p[1] < 70).then_some(i))
            .collect();
        if transmission == 0. {
            assert!(lit.is_empty());
        } else {
            // At ior=1.5 the projected x shift is 0.357 scene units.
            let expected = 32. + (x + 0.357) * 16.;
            assert!(
                lit.len() >= 4 && lit.iter().all(|&i| (i as f32 + 0.5 - expected).abs() < 4.),
                "x={x}: {lit:?}"
            );
        }
    }
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn glass_captures_linear_sky_rows_with_independent_background_gain() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 1., [0., 0., 1.])?;
    rig.plane(1, 2., 0., [0., 0., 1.])?;
    rig.place(1, Mat4::from_scale(Vec3::new(-1., 1., 1.)))?;
    // The display proxy is green, far-depth and back-facing. Its HDR
    // source has red and blue rows (south first), both well above 1.
    let palette = [
        1., 1., 1., 3., 0., 0., 0., 0., 0., 1., 0., 64., 1284., 1., 0., 0.,
    ];
    let rgba = [4., 0., 0., 1., 0., 0., 4., 1.].map(|v| half::f16::from_f32(v).to_le_bytes());
    let mut env = Environment::from_hdr_panorama(1, 2, rgba.as_flattened(), false, true)?;
    env.intensity = 0.;
    rig.app.environment = Some(env);
    let mut params = [0.; 108];
    params[94..103].copy_from_slice(&[1., 1.5, 0., 0., 0., 0., 1., 1., 1.]);
    rig.renderer
        .physical_maps(&rig.device, 0, [None; 9], &params)?;
    let mut draw = |gain: f32, flip: f32| -> Result<[u8; 3]> {
        let mut view = camera();
        if flip != 0. {
            view.extend([16777218., gain, flip, 0., 0., 0.]);
        }
        view.extend([-2., 0.5]);
        Ok(rig.draw(&view, &palette, 64)?[32])
    };
    let proxy = draw(1., 0.)?;
    let south = draw(1., -1.)?;
    let north = draw(1., 1.)?;
    let dim = draw(0.125, -1.)?;
    assert!(proxy[1] > 120 && proxy[0] < 95, "{proxy:?}");
    assert!(south[0] > 200 && south[2] < 95, "{south:?}");
    assert!(north[2] > 200 && north[0] < 95, "{north:?}");
    assert!(
        dim[0] > 70 && dim[0] < south[0].saturating_sub(40),
        "{dim:?}"
    );
    assert_eq!(draw(0., 1.)?, [0; 3]);
    assert_eq!(draw(1., 0.)?, proxy);
    Ok(())
}
