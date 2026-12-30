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
            .as_chunks::<4>()
            .0
            .iter()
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
    // Both layer count and map size changed, and the prior attachments
    // were released. The caster and receiver pipelines still match.
    assert_eq!(rig.renderer.frame_graph().raster_pipeline_creations, 0);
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
    let mut params = [0.; 120];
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
fn shared_hdr_background_filters_radiance_before_display_without_lighting() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 1., [0., 0., 1.])?;
    rig.place(0, Mat4::from_scale(Vec3::new(-1., 1., 1.)))?;
    // Local +Z points at longitude 3/4. The two sides of that meridian
    // see different HDR emitters. The sky mesh itself carries no texture.
    let mut rgba = Vec::new();
    for i in 0..32 * 16 {
        let pixel = if i % 32 < 24 {
            [4., 0., 0., 1.]
        } else {
            [0., 0., 4., 1.]
        };
        rgba.extend(pixel.map(|v| half::f16::from_f32(v).to_le_bytes()));
    }
    let mut env = Environment::from_hdr_panorama(32, 16, rgba.as_flattened(), true, true)?;
    env.intensity = 0.;
    env.rotation = 1.;
    rig.app.environment = Some(env);
    let palette = [0., 1., 0., 64., 1028., 1., 0., 0.];
    let mut draw = |gain: f32, blur: f32| {
        let mut view = camera();
        view.extend([16777218., gain, 1., blur, 2., 0.]);
        rig.draw(&view, &palette, 64)
    };
    let quarter = draw(0.0625, 0.)?;
    // 4 * 1/16 is 0.25 in linear light, approximately 137 after sRGB.
    assert!(quarter[12][0].abs_diff(137) <= 1 && quarter[12][2] == 0);
    assert!(quarter[52][2].abs_diff(137) <= 1 && quarter[52][0] == 0);
    assert!(quarter[32][0] > 0 && quarter[32][2] > 0);
    assert_eq!(draw(0., 0.)?[12], [0; 3]);
    assert!(draw(1., 0.5).is_err());
    assert_eq!(draw(0.0625, 0.)?, quarter);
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
    let mut params = [0.; 120];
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

#[test]
#[ignore = "requires a wgpu adapter"]
fn clipping_planes_update_independently_and_follow_clip_shadows() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 0., [0., 0., 1.])?;
    let white = [1., 1., 1., 0., 0., 1., 0., 0.];
    let mut view = camera();
    view.extend([16777222., -1., 1., 0., 0., 1.]); // global x >= -1
    let after_global = view.len();
    view.extend([
        16777220., 0., 0., 0., 0., 2., 16777222., 0., 1., 0., 0., 0., 16777222., 0., -1., 0., 0.,
        1.,
    ]);
    let clipped = rig.draw(&view, &white, 64)?;
    for (i, pixel) in clipped.iter().enumerate() {
        assert_eq!(
            *pixel,
            if (32..48).contains(&i) {
                [255; 3]
            } else {
                [0; 3]
            }
        );
    }
    view[after_global + 2] = 4.; // intersection of rejected halves is empty
    let union = rig.draw(&view, &white, 64)?;
    assert_eq!(union[15], [0; 3]);
    assert_eq!(union[16], [255; 3]);
    assert_eq!(union[48], [255; 3]);
    assert!(
        rig.draw(&camera(), &white, 64)?
            .iter()
            .all(|p| *p == [255; 3])
    );
    rig.plane(1, 0.16, 1., [0., 0., 1.])?;
    let palette = [
        1., 1., 1., 9., 0., 1., 0., 0., 0., 0., 0., 4., 0., 1., 0., 0.,
    ];
    let mut view = camera();
    view.extend([16711680., 12., -1., 0., 2., 0.]);
    view.extend([
        16777216., 1., 6., 256., -0.001, 0., 1., 2., 0.1, 20., 0., 0.,
    ]);
    let start = view.len();
    view.extend([
        16777220., 1., 8., 0., 0., 1., 16777222., 1., 1., 0., 0., -0.5,
    ]);
    let clear = rig.draw(&view, &palette, 64)?;
    view[start + 2] = 0.;
    let shadow = rig.draw(&view, &palette, 64)?;
    assert!(clear[48][0] > 100 && shadow[48][0] < 4);
    // Local clipping is unchanged on the visible pass.
    assert_eq!(clear[32], shadow[32]);
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn normal_material_is_view_space_and_unlit() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 0., [0.6, 0., 0.8])?;
    let mut view = camera();
    view.extend([16777220., 0., 1., 0., 0., 0.]);
    let palette = [1., 1., 1., 0., 0., 1., 0., 0.];
    let a = rig.draw(&view, &palette, 64)?;
    assert!(
        a[32][0].abs_diff(204) <= 1 && a[32][1].abs_diff(128) <= 1 && a[32][2].abs_diff(230) <= 1,
        "{:?}",
        a[32]
    );
    let turned =
        Mat4::from_cols_slice(&view[..16]) * Mat4::from_rotation_z(std::f32::consts::FRAC_PI_2);
    view[..16].copy_from_slice(&turned.to_cols_array());
    let b = rig.draw(&view, &palette, 64)?;
    assert!(
        b[32][0].abs_diff(128) <= 1 && b[32][1].abs_diff(204) <= 1 && b[32][2].abs_diff(230) <= 1,
        "{:?}",
        b[32]
    );
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn moving_hemispheres_and_point_falloff_preserve_secondary_sun_direction() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 0., [0., 0., 1.])?;
    let palette = [1., 1., 1., 1., 0., 1., 0., 0.];
    let mut view = camera();
    view.extend([16711680., 1., 0., 0., 1., -2.]); // additional red sun
    view.extend([65280., 1., 0., 0., 2., 0.]); // green point
    view.extend([16777226., 255., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0.]);
    let front = rig.draw(&view, &palette, 64)?;
    // Rotating this hemisphere reverses blue sky and black ground.
    view[76] = -1.;
    view.extend([16777224., 2., 0., 0., 0., 0.]); // constant attenuation
    let back = rig.draw(&view, &palette, 64)?;
    assert_eq!(front[4][0], front[32][0]);
    assert_eq!(front[32][0], front[32][2]);
    assert!(front[32][0] > 120 && back[32][2] == 0);
    assert!(back[32][1] > front[32][1] + 60);
    assert!(back[32][0].abs_diff(back[32][1]) < 2);
    assert_eq!(rig.draw(&camera(), &palette, 64)?[32], [0; 3]);
    Ok(())
}

fn factor(roles: u32) -> f32 {
    ((1 << 13) | roles) as f32
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn clearcoat_and_specular_masks_sample_their_own_channels() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 0., [0., 0., 1.])?;
    let palette = [0., 0., 0., 3., 0., 0.45, 0., 0.];
    let mut view = camera();
    view[22..27].copy_from_slice(&[16777215., 2., 0., 0., 1.]);
    let mask = rig.device.create_texture(&gpu::TextureDescriptor {
        label: None,
        size: gpu::Extent3d {
            width: 1,
            height: 1,
            depth_or_array_layers: 1,
        },
        dimension: gpu::TextureDimension::D2,
        format: gpu::TextureFormat::Rgba8Unorm,
        usage: gpu::TextureUsages::COPY_DST | gpu::TextureUsages::TEXTURE_BINDING,
        view_formats: &[],
        mip_level_count: 1,
        sample_count: 1,
    });
    let mask_view = mask.create_view(&Default::default());
    let mut maps = [None; 9];
    maps[6] = Some(&mask_view);
    maps[7] = Some(&mask_view);
    let mut params = [0.; 120];
    params[3] = 65535.;
    params[95..100].copy_from_slice(&[1., 1., 1., 1., 1.]);
    params[71] = 1.;
    params[79] = 1.;
    params[106..108].copy_from_slice(&[factor(1), factor(2)]);
    let mut sample = |params: &[f32; 120], rgba: [u8; 4]| -> Result<[u8; 3]> {
        rig.queue.write_texture(
            mask.as_image_copy(),
            &rgba,
            gpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: None,
                rows_per_image: None,
            },
            mask.size(),
        );
        rig.renderer.physical_maps(&rig.device, 0, maps, params)?;
        Ok(rig.draw(&view, &palette, 64)?[32])
    };
    let none = sample(&params, [0, 128, 255, 255])?;
    let gloss = sample(&params, [255, 128, 0, 0])?;
    let matte = sample(&params, [255, 255, 0, 0])?;
    assert!(
        gloss[0] > matte[0] + 40 && matte[0] > none[0],
        "{none:?} {matte:?} {gloss:?}"
    );
    params[3] = 0.;
    params[95] = 1.5;
    params[106..108].copy_from_slice(&[factor(4), factor(8)]);
    let off = sample(&params, [0, 255, 0, 0])?;
    // The fitted Schlick weight is small but non-zero even at normal
    // incidence. Compare RGB at equal intensity so the F90 term cancels.
    let black = sample(&params, [0, 0, 0, 255])?;
    let green = sample(&params, [0, 255, 0, 255])?;
    assert_eq!(off, [0; 3]);
    assert!(black[0] > 0 && black == [black[0]; 3], "{black:?}");
    assert!(
        green[1] > black[1] + 80 && green[0] == black[0] && green[2] == black[2],
        "{green:?} {black:?}"
    );
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn physical_layers_separate_film_sheen_and_anisotropic_axes() -> Result<()> {
    let mut rig = Rig::new()?;
    // +Z normal, +X tangent and positive handedness, as in scene-geometry.js.
    let tangent = (0x800000 | (1024 << 11) | 2047) as f32;
    rig.plane(0, 2., 0., [4., 0., tangent])?;
    let mask = rig.device.create_texture(&gpu::TextureDescriptor {
        label: None,
        size: gpu::Extent3d {
            width: 1,
            height: 1,
            depth_or_array_layers: 1,
        },
        dimension: gpu::TextureDimension::D2,
        format: gpu::TextureFormat::Rgba8Unorm,
        usage: gpu::TextureUsages::COPY_DST | gpu::TextureUsages::TEXTURE_BINDING,
        view_formats: &[],
        mip_level_count: 1,
        sample_count: 1,
    });
    let texture = mask.create_view(&Default::default());
    let mut maps = [None; 9];
    maps[6] = Some(&texture);
    maps[7] = Some(&texture);
    let mut sample = |params: &[f32; 120], rgba: [u8; 4], view: &[f32]| -> Result<[u8; 3]> {
        rig.queue
            .write_texture(mask.as_image_copy(), &rgba, Default::default(), mask.size());
        rig.renderer.physical_maps(&rig.device, 0, maps, params)?;
        let palette = [0., 0., 0., 3., 0., 0.32, 0., 0.];
        Ok(rig.draw(view, &palette, 64)?[32])
    };
    let mut ambient = camera();
    ambient[20..22].copy_from_slice(&[16777215., std::f32::consts::PI]);
    let mut params = [0.; 120];
    params[95..100].copy_from_slice(&[1.5, 1., 1., 1., 1.]);
    let reference = sample(&params, [0; 4], &ambient)?;
    params[71] = 1.;
    params[79] = 1.;
    params[106..112].copy_from_slice(&[factor(16), factor(32), 1., 1.8, 210., 405.]);
    assert_eq!(sample(&params, [0, 255, 255, 255], &ambient)?, reference);
    let thin = sample(&params, [255, 0, 0, 0], &ambient)?;
    let thick = sample(&params, [255; 4], &ambient)?;
    // R + G in one sample must match separate film masks. In particular,
    // a shared sample must not ignore the second consumer of the texel.
    let mut packed = params;
    packed[79] = 0.;
    packed[106] = factor(16 | 32);
    packed[107] = 0.;
    assert_eq!(sample(&packed, [255, 0, 0, 0], &ambient)?, thin);
    assert_eq!(sample(&packed, [255; 4], &ambient)?, thick);
    packed[107] = factor(32);
    assert!(sample(&packed, [255; 4], &ambient).is_err());
    packed[79] = 1.;
    for invalid in [0., 1., factor(0), factor(1) + 0.5, 16384.] {
        packed[107] = invalid;
        assert!(sample(&packed, [255; 4], &ambient).is_err());
    }
    assert!(thin[0].abs_diff(thick[0]) > 10, "{thin:?} {thick:?}");
    assert!(thin[0].abs_diff(thin[2]) > 10, "{thin:?}");
    params[110..112].fill(0.);
    assert_eq!(sample(&params, [255; 4], &ambient)?, reference);

    params[106..112].copy_from_slice(&[factor(64), factor(128), 0., 0., 0., 0.]);
    params[112..116].fill(1.);
    let velvet = sample(&params, [255, 0, 0, 255], &ambient)?;
    let smooth = sample(&params, [255, 0, 0, 0], &ambient)?;
    assert!(velvet[0] > smooth[0] + 20 && velvet[1] <= reference[1]);
    assert_eq!(velvet[1], velvet[2]);

    let mut sun = camera();
    sun[22..27].copy_from_slice(&[16777215., 2., 0.6, 0., 0.8]);
    params[79] = 0.;
    params[106] = factor(256);
    params[107..116].fill(0.);
    let isotropic = sample(&params, [255; 4], &sun)?;
    params[116] = 0.8;
    assert_eq!(sample(&params, [255, 128, 0, 255], &sun)?, isotropic);
    let x = sample(&params, [255, 128, 255, 0], &sun)?;
    let y = sample(&params, [128, 255, 255, 0], &sun)?;
    assert!(x[0] > y[0] + 40, "{x:?} {y:?}");
    params[116..118].copy_from_slice(&[0., 0.8]);
    let rotated = sample(&params, [255, 128, 255, 0], &sun)?;
    assert!(rotated[0].abs_diff(y[0]) < 2);
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn indirect_light_pipeline_survives_direct_source_changes() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 0., [0., 0., 1.])?;
    let palette = [0.5, 0.5, 0.5, 3., 0., 0.68, 0., 0.];
    let mut ambient = camera();
    ambient[20..22].copy_from_slice(&[16777215., 0.5]);
    let baseline = rig.draw(&ambient, &palette, 64)?;
    assert_eq!(rig.renderer.frame_graph().raster_pipeline_count, 1);
    assert!(baseline[32][0] > 20);
    // A zero-intensity local light forces the general shader. Preserve
    // indirect energy before and after direct sources come and go.
    let mut regular = ambient.clone();
    regular.extend([65280., 0., 0., 0., 2., 0.]);
    assert_eq!(rig.draw(&regular, &palette, 64)?, baseline);
    assert_eq!(rig.renderer.frame_graph().raster_pipeline_creations, 1);
    regular[57] = 3.;
    let lit = rig.draw(&regular, &palette, 64)?;
    assert!(lit[32][1] > baseline[32][1] + 20);
    assert_eq!(rig.draw(&ambient, &palette, 64)?, baseline);
    // Dynamic points are not counted in the ordinary local-light array.
    let mut dynamic = ambient.clone();
    dynamic.extend([16777228., 65280., 3., 0., 2., 0., 0., 0., 2., 0., 0., 0.]);
    assert_eq!(rig.draw(&dynamic, &palette, 64)?, lit);
    let mut sun = ambient.clone();
    sun[22..27].copy_from_slice(&[16711680., 1., 0., 0., 1.]);
    assert!(rig.draw(&sun, &palette, 64)?[32][0] > baseline[32][0] + 20);
    assert_eq!(rig.draw(&ambient, &palette, 64)?, baseline);
    assert_eq!(rig.renderer.frame_graph().raster_pipeline_creations, 0);
    assert_eq!(rig.renderer.frame_graph().raster_pipeline_count, 2);
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn dynamic_points_preserve_the_existing_direct_light_and_shadow_path() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 0., [0., 0., 1.])?;
    rig.plane(1, 0.16, 1., [0., 0., 1.])?;
    let palette = [
        1., 1., 1., 9., 0., 1., 0., 0., 0., 0., 0., 4., 0., 1., 0., 0.,
    ];
    let mut regular = camera();
    regular.extend([16711680., 12., -1., 0., 2., 0.]);
    let mut view = regular.clone();
    regular.extend([65280., 5., 0., 0., 2., 0.]);
    let shadow = [
        16777216., 1., 6., 256., -0.001, 0., 1., 2., 0.1, 20., 0., 0.,
    ];
    regular.extend(shadow);
    view.extend(shadow);
    let reference = rig.draw(&regular, &palette, 64)?;
    let mut small = view.clone();
    small.extend([16777228., 65280., 5., 0., 2., 0., 0., 0., 2., 0., 0., 0.]);
    assert_eq!(rig.draw(&small, &palette, 64)?, reference);
    let one = [
        16777228.,
        65280.,
        5. / 64.,
        0.,
        2.,
        0.,
        0.,
        0.,
        2.,
        0.,
        0.,
        0.,
    ];
    for _ in 0..64 {
        view.extend(one);
    }
    let full = rig.draw(&view, &palette, 64)?;
    for (pixel, target) in full.iter().zip(reference) {
        assert_eq!(pixel[0], target[0]);
        assert!(pixel[1].abs_diff(target[1]) <= 1);
    }
    assert!(full[48][0] < 4 && full[48][1] > 90);
    // Keep the shadow active while the dynamic list repeatedly shrinks
    // to zero. Stale light uniforms would leave green in the empty pass.
    let no_fill = &view[..view.len() - 64 * one.len()];
    for _ in 0..4 {
        assert!(rig.draw(no_fill, &palette, 64)?.iter().all(|p| p[1] == 0));
        assert_eq!(rig.draw(&view, &palette, 64)?, full);
    }
    view.extend(one);
    assert!(BatchRenderer::validate_three_view(&view, &palette).is_err());
    assert_eq!(rig.draw(&camera(), &palette, 64)?[48], [0; 3]);
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn transmission_roughness_spreads_a_marker_and_dispersion_separates_wavelengths() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 1., [0.8, 0., 0.6])?;
    rig.plane(1, 0.18, 0., [0., 0., 1.])?;
    let mut palette = [
        1., 1., 1., 3., 0., 0., 0., 0., 1., 1., 1., 0., 0., 1., 0., 0.,
    ];
    let mut params = [0.; 120];
    params[94..103].copy_from_slice(&[1., 1.5, 1., 1., 1., 1., 1., 1., 1.]);
    params[99] = 0.; // Isolate refraction from the roughness-dependent Fresnel term.
    params[104] = 1.;
    let mut draw = |roughness, dispersion, ior| -> Result<Vec<[u8; 3]>> {
        palette[5] = roughness;
        params[56] = dispersion;
        params[95] = ior;
        rig.renderer
            .physical_maps(&rig.device, 0, [None; 9], &params)?;
        rig.draw(&camera(), &palette, 64)
    };
    let clear = draw(0., 0., 1.5)?;
    let rough = draw(0.65, 0., 1.5)?;
    let split = draw(0., 12., 1.5)?;
    assert_eq!(draw(0., 0., 1.5)?, clear);
    // No index discontinuity means no rough refraction or color splitting.
    assert_eq!(draw(0., 0., 1.)?, draw(0.75, 12., 1.)?);
    assert!(rough[37][0] < clear[37][0] / 2);
    assert!(rough[45][0] > clear[45][0] + 10);
    assert!(clear.iter().all(|p| p[0] == p[1] && p[1] == p[2]));
    assert!(split.iter().zip(&clear).all(|(s, c)| s[1] == c[1]));
    // A lower IOR shifts the red marker less to the right, blue more.
    assert!(split.iter().any(|p| p[0].saturating_sub(p[2]) > 70));
    assert!(split.iter().any(|p| p[2].saturating_sub(p[0]) > 70));
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn transmission_back_faces_are_sampled_once_and_released() -> Result<()> {
    let mut rig = Rig::new()?;
    // Two sheets of the same mesh. The front sheet samples the rear
    // sheet's attenuation, which in turn samples an opaque white plane.
    let mesh = Mesh {
        vertices: [1., 0.5]
            .into_iter()
            .flat_map(|z| {
                [[-2., -2.], [2., -2.], [-2., 2.], [2., 2.]].map(|[x, y]| Vertex {
                    position: [x, y, z],
                    normal: [0., 0., if z == 1. { 1. } else { -1. }],
                    uv: [0., 0.],
                })
            })
            .collect(),
        indices: vec![0, 1, 2, 2, 1, 3, 4, 6, 5, 6, 7, 5],
        material: Default::default(),
        transform: Mat4::IDENTITY,
    };
    rig.renderer.upload(&rig.device, &rig.queue, 0, &mesh)?;
    rig.plane(1, 2., 0., [0., 0., 1.])?;
    let palette = [
        1., 1., 1., 35., 0., 0., 0., 0., 1., 1., 1., 0., 0., 1., 0., 0.,
    ];
    let mut params = [0.; 120];
    params[94..105].copy_from_slice(&[1., 1., 1., 1., 1., 0., 0.5, 1., 1., 1., 1.]);
    let mut draw = |faces, height| -> Result<[u8; 3]> {
        params[57] = faces;
        rig.place(
            0,
            Mat4::from_scale(Vec3::new(if faces < 0. { -1. } else { 1. }, 1., 1.)),
        )?;
        rig.renderer
            .physical_maps(&rig.device, 0, [None; 9], &params)?;
        Ok(rig.draw(&camera(), &palette, height)?[32])
    };
    let one = draw(0., 64)?;
    let two = draw(2., 64)?;
    assert!((186..=189).contains(&one[0]), "{one:?}");
    assert!((135..=139).contains(&two[0]), "{two:?}");
    assert_eq!(two[1..], [255, 255]);
    assert_eq!(draw(-2., 31)?, two);
    assert_eq!(draw(1., 64)?, two);
    assert_eq!(draw(0., 64)?, one);
    Ok(())
}

fn volume(ior: f32, absorption: [f32; 3]) -> [f32; 120] {
    let mut params = [0.; 120];
    params[94..100].copy_from_slice(&[1., ior, 1., 1., 1., 0.]);
    params[100..103].copy_from_slice(&absorption);
    params[103..105].copy_from_slice(&[1., 1.]);
    params
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn transmission_refracts_another_object_and_respects_depth_and_order() -> Result<()> {
    let mut rig = Rig::new()?;
    // Closest glass is uploaded first. With the default reverse painter's
    // order the tinted sheet must be visible through the clear tilted pane.
    rig.plane(1, 2., 1., [0.8, 0., 0.6])?;
    rig.plane(2, 0.18, 0.5, [0., 0., 1.])?;
    rig.plane(0, 2., 0., [0., 0., 1.])?;
    rig.plane(3, 0.1, 2., [0., 0., 1.])?;
    rig.renderer
        .physical_maps(&rig.device, 1, [None; 9], &volume(1.5, [1.; 3]))?;
    rig.renderer
        .physical_maps(&rig.device, 2, [None; 9], &volume(1., [0.01, 1., 1.]))?;
    let palette = [
        1., 1., 1., 0., 0., 1., 0., 0., 1., 1., 1., 3., 2048., 0., 0., 0., 1., 1., 1., 35., 2048.,
        0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0.,
    ];
    for (height, samples, driven) in [(64, 4, false), (32, 1, true), (64, 4, true)] {
        rig.app.set_render_mode(if driven {
            tide3d::RenderMode::GpuDriven
        } else {
            tide3d::RenderMode::Direct
        });
        let mut view = camera();
        view.extend([-5., samples as f32]);
        for x in [-0.8, 0.6] {
            rig.place(2, Mat4::from_translation(Vec3::X * x))?;
            let row = rig.draw(&view, &palette, height)?;
            let expected = 32. + (x + 0.357) * 16.;
            let cyan: Vec<_> = row
                .iter()
                .enumerate()
                .filter_map(|(i, p)| (p[0] < 200 && p[1] > 245).then_some(i))
                .collect();
            assert!(
                cyan.len() >= 3 && cyan.iter().all(|&i| (i as f32 + 0.5 - expected).abs() < 4.),
                "height={height}, x={x}, cyan={cyan:?}"
            );
            // A closer opaque fragment must survive every layer's depth store.
            assert_eq!(row[32], [255, 0, 0]);
        }
        // Force the near, depth-writing pane to draw first. The sheet behind
        // it must not have been baked into the near pane's source in advance.
        view.extend([1., 0., -1., 1., 2., 0., 0., 2., -2.]);
        let row = rig.draw(&view, &palette, height)?;
        assert!(row.iter().all(|p| p[0] > 240 || p[1] < 245));
    }
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn transmission_interleaves_transparency_across_shared_and_distinct_inputs() -> Result<()> {
    let mut rig = Rig::new()?;
    // A green layer among nine black panes with 32/255 opacity. The two
    // farthest panes share a refraction input but retain distinct sort keys.
    // Each pane drawn after green attenuates its contribution exactly once.
    let mut palette = vec![0.; 8];
    rig.plane(1, 2., 0., [0., 0., 1.])?;
    palette.extend([0., 1., 0., 96., 0., 1., 0., 0.]);
    let flags = (3 | 32 | 64 | (223 << 8)) as f32;
    for id in 2..=10 {
        rig.plane(id, 2., 0., [0., 0., 1.])?;
        palette.extend([0., 0., 0., flags, 2048., 0., 0., 0.]);
        rig.renderer
            .physical_maps(&rig.device, id, [None; 9], &volume(1., [1.; 3]))?;
    }
    for (mode, samples) in [
        (tide3d::RenderMode::Direct, 1.),
        (tide3d::RenderMode::GpuDriven, 4.),
    ] {
        rig.app.set_render_mode(mode);
        // Submit panes in reverse rank. With tied renderOrder and depth,
        // the original object id alone determines the merge position.
        for (interleave, before, tied) in [
            (true, 0, false),
            (true, 1, false),
            (true, 5, false),
            (true, 9, false),
            (true, 1, true),
            (true, 5, true),
            (false, 0, false),
        ] {
            let mut view = camera();
            if interleave {
                view.extend([16_777_234., 0.5, 1., 0., 0., 0.]);
            }
            view.extend([-5., samples]);
            let row = |id: i32, rank: i32| {
                let rank = rank as f32;
                let id = id as f32;
                [
                    id,
                    0.,
                    if tied { 0. } else { rank },
                    if tied { rank } else { id },
                ]
            };
            view.extend(row(1, 2 * before + 1));
            for id in 2..=10 {
                view.extend(row(id, 2 * (11 - id)));
            }
            view.push(-10.);
            let rgb = rig.draw(&view, &palette, 64)?[32];
            let after = if interleave { 9 - before } else { 0 };
            let expected = (255. * (223.0_f32 / 255.).powi(after)).round() as u8;
            assert!(
                rgb[1].abs_diff(expected) <= 3,
                "{samples}x, after={after}, {rgb:?}, expected green {expected}"
            );
        }
    }
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn transmission_reuses_two_resolves_for_eight_layers_and_resets() -> Result<()> {
    let mut rig = Rig::new()?;
    let mut palette = vec![1., 1., 1., 0., 0., 1., 0., 0.];
    rig.plane(0, 2., 0., [0., 0., 1.])?;
    // Each sheet halves the incoming red channel in linear space. Nine
    // overlapping batches use eight stages, with two in the most distant one.
    for id in 1..=9 {
        rig.plane(id, 2., id as f32 * 0.2, [0., 0., 1.])?;
        palette.extend([1., 1., 1., 3., 2048., 0., 0., 0.]);
        rig.renderer
            .physical_maps(&rig.device, id, [None; 9], &volume(1., [0.5, 1., 1.]))?;
    }
    for (count, expected) in [
        (9, 13u8),
        (8, 13),
        (7, 22),
        (6, 34),
        (5, 49),
        (4, 71),
        (3, 99),
        (2, 137),
        (1, 188),
        (0, 255),
        (3, 99),
    ] {
        for id in 1..=9 {
            if id > count {
                rig.renderer.sync(&rig.device, &rig.queue, id, &[])?;
            } else {
                rig.place(id, Mat4::IDENTITY)?;
            }
        }
        let pixel = rig.draw(&camera(), &palette, 64)?[32];
        assert!(
            pixel[0].abs_diff(expected) <= 1,
            "count={count}, pixel={pixel:?}"
        );
        assert_eq!(pixel[1..], [255, 255]);
    }
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn transmission_reentry_reuses_storage_without_reusing_pixels() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 0., [0., 0., 1.])?;
    rig.plane(1, 2., 0.2, [0., 0., 1.])?;
    rig.renderer
        .physical_maps(&rig.device, 1, [None; 9], &volume(1., [0.5, 1., 1.]))?;
    let mut palette = [
        1., 1., 1., 0., 0., 1., 0., 0., 1., 1., 1., 3., 2048., 0., 0., 0.,
    ];
    let first = rig.draw(&camera(), &palette, 64)?[32];
    assert!(rig.renderer.frame_graph().transmission_allocated);
    assert!(first[0].abs_diff(188) <= 1);
    rig.renderer.sync(&rig.device, &rig.queue, 1, &[])?;
    assert_eq!(rig.draw(&camera(), &palette, 64)?[32], [255; 3]);
    assert!(!rig.renderer.frame_graph().transmission_allocated);
    palette[1] = 0.;
    rig.place(1, Mat4::IDENTITY)?;
    let returned = rig.draw(&camera(), &palette, 64)?[32];
    assert_eq!(returned, [first[0], 0, 255]);
    assert!(!rig.renderer.frame_graph().transmission_allocated);
    rig.draw(&camera(), &palette, 96)?;
    assert!(rig.renderer.frame_graph().transmission_allocated);
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn transmission_shared_shading_matches_independent_capture_and_preserves_depth() -> Result<()> {
    let mut rig = Rig::new()?;
    // Leave a strip of clear color. The two opaque surfaces straddle the
    // pane, so forgetting to load either main color or depth is observable.
    for (id, half, z) in [(0, 1.82, 0.), (1, 1.15, 1.), (2, 0.29, 2.), (3, 0.5, 0.5)] {
        rig.plane(id, half, z, [0., 0., 1.])?;
    }
    let red = [1., 0., 0., 0., 0., 1., 0., 0.];
    let pane = [1., 1., 1., 3., 2048., 0., 0., 0.];
    let green = [0., 1., 0., 0., 0., 1., 0., 0.];
    let palette = [red, pane, green, pane];
    for id in [1, 3] {
        rig.renderer
            .physical_maps(&rig.device, id, [None; 9], &volume(1., [0.25, 1., 1.]))?;
    }
    for (mode, samples) in [
        (tide3d::RenderMode::Direct, 1.),
        (tide3d::RenderMode::GpuDriven, 4.),
    ] {
        rig.app.set_render_mode(mode);
        let mut view = camera();
        view[19] = 255.;
        view.extend([-2., 0.7, -5., samples]);
        // A second pane entirely outside the viewport forces independent
        // HDR/depth capture without changing any visible fragments.
        rig.place(3, Mat4::from_translation(Vec3::X * 10.))?;
        let separate = rig.draw(&view, palette.as_flattened(), 64)?;
        rig.renderer.sync(&rig.device, &rig.queue, 3, &[])?;
        let shared = rig.draw(&view, palette.as_flattened(), 64)?;
        assert_eq!(shared, separate);
        assert_eq!(shared[0], [0, 0, 255]);
        // ACES mixes channels even for the pure green foreground.
        let [r, g, b] = shared[32];
        assert!(g > 200 && g > r && g > b, "{:?}", shared[32]);
        assert!(shared[7][0] > shared[18][0] && shared[18][0] > 0);
    }
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn transmission_resolution_and_origin_follow_the_active_camera() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 1., [0., 0.8, 0.6])?;
    rig.plane(1, 0.13, 0., [0., 0., 1.])?;
    // An off-center white patch lies directly behind the projected exit.
    // Flipping only one of the passes moves it off the sampled row.
    rig.place(1, Mat4::from_translation(Vec3::Y * -0.38))?;
    rig.renderer
        .physical_maps(&rig.device, 0, [None; 9], &volume(1.5, [1.; 3]))?;
    let palette = [
        1., 1., 1., 3., 0., 0., 0., 0., 1., 1., 1., 0., 0., 1., 0., 0.,
    ];
    for (samples, revisit) in [(4., false), (1., false), (4., true)] {
        let mut view = camera();
        view.extend([-5., samples]);
        let full = rig.draw(&view, &palette, 64)?;
        let created = rig.renderer.frame_graph().raster_pipeline_creations;
        assert_eq!(created, if revisit { 0 } else { 2 }); // pane and MRT
        assert!(full[32][0] > 240, "{samples}x {:?}", full[32]);
        let mut reduced = camera();
        reduced.extend([16777234., 0.125, 0., 0., 0., 0., -5., samples]);
        let small = rig.draw(&reduced, &palette, 64)?;
        assert!(small[32][0] < 180, "{samples}x {:?}", small[32]);
        if revisit {
            assert_eq!(rig.renderer.frame_graph().raster_pipeline_creations, 0);
        }
        assert_eq!(rig.draw(&view, &palette, 64)?, full);
        assert_eq!(rig.renderer.frame_graph().raster_pipeline_creations, 0);
    }
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn transmission_pmrem_background_uses_radiance_with_illumination_disabled() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 1., [0., 0., 1.])?;
    rig.plane(1, 2., 0.5, [0., 0., 1.])?;
    rig.place(1, Mat4::from_scale(Vec3::new(-1., 1., 1.)))?;
    let mut env = Environment::from_fn(|dir| {
        if dir.z > 0.9 {
            [1., 0., 0.]
        } else {
            [0., 0., 1.]
        }
    });
    env.intensity = 0.;
    rig.app.environment = Some(env);
    let palette = [
        1., 1., 1., 3., 0., 0., 0., 0., 0., 1., 0., 64., 1028., 1., 0., 0.,
    ];
    rig.renderer
        .physical_maps(&rig.device, 0, [None; 9], &volume(1., [1.; 3]))?;
    let mut draw = |blur| -> Result<[u8; 3]> {
        let mut view = camera();
        view.extend([16777218., 1., -1., blur, 1., 0.]);
        Ok(rig.draw(&view, &palette, 64)?[32])
    };
    assert_eq!(draw(0.)?, [255, 0, 0]);
    let broad = draw(1.)?;
    // The cosine integral of the red cap is 1 - 0.9², encoded to sRGB.
    assert!(
        (103..=135).contains(&broad[0]) && broad[2] > 216,
        "{broad:?}"
    );
    assert_eq!(draw(0.)?, [255, 0, 0]);
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn transparent_faces_are_adjacent_in_sorted_color_and_respect_depth() -> Result<()> {
    let mut rig = Rig::new()?;
    // Upload a red front FIRST. A single draw either loses the blue rear
    // (depth writes on) or incorrectly puts blue over red (writes off).
    let mesh = Mesh {
        vertices: [(1., 0x0000ff), (0.5, 0xff0000)]
            .into_iter()
            .flat_map(|(z, tint)| {
                [[-2., -2.], [2., -2.], [-2., 2.], [2., 2.]].map(|[x, y]| Vertex {
                    position: [x, y, z],
                    normal: [4., 0., tint as f32],
                    uv: [0., 0.],
                })
            })
            .collect(),
        indices: vec![0, 1, 2, 2, 1, 3, 4, 6, 5, 6, 7, 5],
        material: Default::default(),
        transform: Mat4::IDENTITY,
    };
    // Green foreground uploaded first, sorted last, covers the middle only.
    rig.plane(2, 0.25, 2., [0., 0., 1.])?;
    rig.renderer.upload(&rig.device, &rig.queue, 1, &mesh)?;
    for mode in [tide3d::RenderMode::Direct, tide3d::RenderMode::GpuDriven] {
        rig.app.set_render_mode(mode);
        for (samples, handedness) in [(1., 1.), (4., -1.), (4., 1.)] {
            rig.place(1, Mat4::from_scale(Vec3::new(handedness, 1., 1.)))?;
            for depth_write in [true, false] {
                let blend = (32 | (127 << 8) | if depth_write { 0 } else { 64 }) as f32;
                let mut palette = vec![0.; 8];
                palette.extend([1., 1., 1., blend + 16., 0., 1., 0., 0.]);
                palette.extend([0., 1., 0., blend, 0., 1., 0., 0.]);
                for split in [true, false] {
                    let mut view = camera();
                    if split {
                        view.extend([16_777_242., 1., handedness, 0., 0., 0.]);
                    }
                    view.extend([-5., samples, 2., 0., 1., 3., 1., 0., 0., 4., -2.]);
                    let row = rig.draw(&view, &palette, 64)?;
                    let expected = if split {
                        [128, 0, 64]
                    } else if depth_write {
                        [128, 0, 0]
                    } else {
                        [64, 0, 128]
                    };
                    for (index, pixel) in [
                        (16, expected),
                        (32, [expected[0] / 2, 128, expected[2] / 2]),
                    ] {
                        assert!(
                            row[index]
                                .iter()
                                .zip(pixel)
                                .all(|(x, y)| x.abs_diff(y) <= 1),
                            "at {index} got {:?} expected {pixel:?}, split={split}, depth_write={depth_write}, winding={handedness}, samples={samples}",
                            row[index]
                        );
                    }
                }
            }
        }
    }
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn transparent_sub_ulp_sort_order_reaches_the_blend_pass() -> Result<()> {
    let mut rig = Rig::new()?;
    // Coincident geometry. Opaque coverage with blending and no depth write
    // makes the final color exactly that of the last item in the sorted list.
    rig.plane(2, 2., 0., [0., 0., 1.])?;
    rig.plane(1, 2., 0., [0., 0., 1.])?;
    let palette = [
        0., 0., 0., 0., 0., 0., 0., 0., 1., 0., 0., 96., 0., 0., 0., 0., 0., 0., 1., 96., 0., 0.,
        0., 0.,
    ];
    let mut draw = |depth, group, order| -> Result<[u8; 3]> {
        let mut view = camera();
        view.extend([16777232., 1., 1., depth, group, order]);
        view.extend([16777232., 2., 1., 0., 0., 0.]);
        view.extend([1., 1., 1., 1., 2., 1., 1., 2., -2.]);
        Ok(rig.draw(&view, &palette, 64)?[32])
    };
    let delta = 1.0e-9;
    assert_eq!(draw(0., 0., 0.)?, [0, 0, 255]); // id
    assert_eq!(draw(-delta, 0., 0.)?, [255, 0, 0]); // depth
    assert_eq!(draw(delta, 0., delta)?, [255, 0, 0]); // renderOrder
    assert_eq!(draw(-delta, -delta, delta)?, [0, 0, 255]); // group
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn node_output_only_can_move_between_plain_draws_and_retire() -> Result<()> {
    let mut rig = Rig::new()?;
    for id in 0..2 {
        rig.plane(id, 0.8, 0., [0., 0., 1.])?;
        rig.place(id, Mat4::from_translation(Vec3::X * (2. * id as f32 - 1.)))?;
    }
    let palette = [
        1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 1., 0., 0.,
    ];
    let plain = rig.draw(&camera(), &palette, 64)?;
    assert_eq!([plain[16], plain[48]], [[255, 0, 0], [0, 0, 255]]);
    assert_eq!(rig.renderer.frame_graph().raster_pipeline_creations, 1);
    for (slot, active, other) in [(0., 16, 48), (1., 48, 16)] {
        // Identical draw state. Only one slot runs an output program,
        // with no pre-light instructions or geometry upload.
        let mut view = camera();
        view.extend([16_777_238., slot, 0., 2., 0., 0.]);
        view.extend([0., 0., 1., 0., 1., 0.]); // green
        view.extend([49., 0., 3., 0., 0., 0.]); // outputNode
        if slot == 0. {
            // A valid program in the palette need not have an active draw.
            rig.renderer.sync(&rig.device, &rig.queue, 0, &[])?;
            let inactive = rig.draw(&view, &palette, 64)?;
            assert_eq!(inactive[other], plain[other]);
            assert_eq!(rig.renderer.frame_graph().raster_pipeline_creations, 0);
            rig.place(0, Mat4::from_translation(-Vec3::X))?;
        }
        let row = rig.draw(&view, &palette, 64)?;
        let graph = rig.renderer.frame_graph();
        assert_eq!(graph.raster_pipeline_creations, usize::from(slot == 0.));
        assert_eq!(graph.raster_pipeline_count, 2);
        assert_eq!(row[active], [0, 255, 0]);
        assert_eq!(row[other], plain[other]);
    }
    assert_eq!(rig.draw(&camera(), &palette, 64)?, plain);
    assert_eq!(rig.renderer.frame_graph().raster_pipeline_creations, 0);
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn node_masks_and_shared_output_execute_on_opposite_faces() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 0.85, 0., [0., 0., 1.])?;
    rig.plane(1, 0.85, 0., [0., 0., 1.])?;
    rig.place(0, Mat4::from_translation(-Vec3::X))?;
    rig.place(
        1,
        Mat4::from_translation(Vec3::X) * Mat4::from_scale(Vec3::new(-1., 1., 1.)),
    )?;
    let palette = [
        1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 1., 0., 0.,
    ];
    // Left plane faces the camera, right plane is flipped. Mask out the
    // negative local X half of each plane before the output program runs.
    let mut view = camera();
    view.extend([16_777_238., 0., 5., 7., 0., 0.]);
    view.extend([35., 0., 0., 0., 0., 0.]); // positionLocal
    view.extend([7., 0., 0., 0., 0., 0.]); // .x
    view.extend([0.; 6]);
    view.extend([37., 1., 2., 0., 0., 0.]); // greaterThan
    view.extend([44., 3., 1., 0., 0., 0.]); // maskNode
    view.extend([48., 0., 0., 0., 0., 0.]); // output
    let uniform = view.len() + 1;
    view.extend([0.; 6]);
    view.extend([57., 0., 1., 0., 0., 0.]); // saturation
    view.extend([50., 0., 0., 0., 0., 0.]); // frontFacing
    view.extend([0., 0., 1., 0., 1., 0.]); // green
    view.extend([53., 3., 2., 4., 0., 0.]); // select
    view.extend([49., 5., 3., 0., 0., 0.]); // outputNode
    view.extend([16_777_238., 1., 0., 0., 0., 1.]); // alias slot 0
    for mode in [tide3d::RenderMode::Direct, tide3d::RenderMode::GpuDriven] {
        rig.app.set_render_mode(mode);
        for amount in [0., 1.] {
            view[uniform..uniform + 4].fill(amount);
            let row = rig.draw(&view, &palette, 64)?;
            assert_eq!(row[8], [0; 3]);
            assert_eq!(row[56], [0; 3]);
            assert_eq!(row[40], [0, 255, 0]);
            if amount == 0. {
                assert!(
                    row[24].iter().all(|v| v.abs_diff(127) <= 1),
                    "{:?}",
                    row[24]
                );
            } else {
                assert_eq!(row[24], [255, 0, 0]);
            }
        }
    }
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn node_receiver_offsets_change_only_shadow_lookup() -> Result<()> {
    let mut rig = Rig::new()?;
    rig.plane(0, 2., 0., [0., 0., 1.])?;
    rig.plane(1, 0.16, 1., [0., 0., 1.])?;
    let palette = [
        1., 1., 1., 9., 0., 1., 0., 0., 0., 1., 0., 4., 0., 1., 0., 0.,
    ];
    let mut view = camera();
    view.extend([16711680., 12., -1., 0., 2., 0.]);
    let lit = rig.draw(&view, &palette, 64)?;
    view.extend([
        16777216., 1., 6., 256., -0.001, 0., 1., 2., 0.1, 20., 0., 0.,
    ]);
    let shadow = rig.draw(&view, &palette, 64)?;
    assert_eq!(lit[16], shadow[16]);
    assert!(shadow[48][0] < 4 && lit[48][0] > 100);
    // Only the receiver samples a displaced world-space point. The original
    // light distance, caster silhouette and the geometry are unchanged.
    view.extend([16_777_238., 0., 4., 0., 0., 0.]);
    view.extend([2., 0., 0., 0., 0., 0.]);
    let offset = view.len() + 1;
    view.extend([0., 2., 0., 0., 0., 0.]);
    view.extend([9., 0., 1., 0., 0., 0.]);
    view.extend([47., 2., 3., 0., 0., 0.]);
    let shifted = rig.draw(&view, &palette, 64)?;
    assert!(shifted[16][0] < 4);
    assert_eq!(shifted[48], lit[48]);
    assert_eq!(shifted[32], [0, 255, 0]);
    view[offset] = 0.;
    assert_eq!(rig.draw(&view, &palette, 64)?, shadow);
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn prewarm_uses_real_cache_without_advancing_frame_graph() -> Result<()> {
    let mut rig = Rig::new()?;
    let format = gpu::TextureFormat::Rgba8Unorm;
    rig.plane(0, 2., 0., [0., 0., 1.])?;
    rig.plane(1, 0.16, 1., [0., 0., 1.])?;
    let mut palette = [
        1., 1., 1., 9., 0., 1., 0., 0., 0., 0., 0., 4., 0., 1., 0., 0.,
    ];
    let mut view = camera();
    view.extend([16711680., 12., -1., 0., 2., 0.]);
    view.extend([
        16777216., 1., 6., 128., -0.001, 0., 1., 2., 0.1, 20., 0., 0.,
    ]);
    let (fresh, count) = rig.renderer.prewarm_three(format, &view, &palette)?;
    assert!(fresh >= 2); // At least one color and one caster variant.
    assert_eq!(fresh, count);
    assert_eq!(
        rig.renderer.prewarm_three(format, &view, &palette)?,
        (0, count)
    );
    assert!(
        rig.renderer
            .prewarm_three(format, &view[..4], &palette)
            .is_err()
    );
    assert_eq!(rig.renderer.frame_graph().raster_pipeline_count, 0);
    assert_eq!(rig.renderer.frame_graph().shadow_draws, 0);
    let pixels = rig.draw(&view, &palette, 64)?;
    assert!(pixels.iter().any(|rgb| rgb[0] > 100));
    let graph = rig.renderer.frame_graph();
    assert_eq!(graph.shadow_draws, 6);
    assert_eq!(graph.raster_pipeline_count, count);
    assert_eq!(graph.raster_pipeline_creations, 0);

    // First use of an additive variant after the scene was already presented.
    palette[11] = (32 | 64 | (127 << 8)) as f32;
    palette[12] = 8.;
    let (fresh, total) = rig.renderer.prewarm_three(format, &view, &palette)?;
    assert!(fresh > 0);
    assert_eq!(total, count + fresh);
    assert_eq!(rig.renderer.frame_graph().raster_pipeline_count, count);
    rig.draw(&view, &palette, 64)?;
    assert_eq!(rig.renderer.frame_graph().raster_pipeline_creations, 0);
    rig.renderer.clear(&rig.device);
    assert_eq!(
        rig.renderer.prewarm_three(format, &view, &palette)?,
        (0, total)
    );
    Ok(())
}
