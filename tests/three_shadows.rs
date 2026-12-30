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
    let mut params = [0.; 108];
    params[3] = 65535.;
    params[95..100].copy_from_slice(&[1., 1., 1., 1., 1.]);
    params[71] = 1.;
    params[79] = 1.;
    params[106..108].copy_from_slice(&[1., 2.]);
    let mut sample = |params: &[f32; 108], rgba: [u8; 4]| -> Result<[u8; 3]> {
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
    params[106..108].copy_from_slice(&[3., 4.]);
    let off = sample(&params, [0, 255, 0, 0])?;
    let green = sample(&params, [0, 255, 0, 255])?;
    assert!(
        green[1] > off[1] + 80 && green[0] == off[0] && green[2] == off[2],
        "{green:?} {off:?}"
    );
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
    let mut params = [0.; 108];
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
    let mut params = [0.; 108];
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

fn volume(ior: f32, absorption: [f32; 3]) -> [f32; 108] {
    let mut params = [0.; 108];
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
fn transmission_reuses_two_targets_for_four_layers_and_resets() -> Result<()> {
    let mut rig = Rig::new()?;
    let mut palette = vec![1., 1., 1., 0., 0., 1., 0., 0.];
    rig.plane(0, 2., 0., [0., 0., 1.])?;
    // Each sheet halves the incoming red channel in linear space. Five
    // overlapping batches use four stages, with two in the most distant one.
    for id in 1..=5 {
        rig.plane(id, 2., id as f32 * 0.2, [0., 0., 1.])?;
        palette.extend([1., 1., 1., 3., 2048., 0., 0., 0.]);
        rig.renderer
            .physical_maps(&rig.device, id, [None; 9], &volume(1., [0.5, 1., 1.]))?;
    }
    for (count, expected) in [
        (5, 71u8),
        (4, 71),
        (3, 99),
        (2, 137),
        (1, 188),
        (0, 255),
        (3, 99),
    ] {
        for id in 1..=5 {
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
