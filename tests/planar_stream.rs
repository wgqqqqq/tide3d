//! cargo test --release --locked -p tide3d --test planar_stream -- --ignored --test-threads=1 --nocapture
#![cfg(not(target_arch = "wasm32"))]

use std::{error::Error, time::Instant};
use tide3d::{
    App, BatchRenderer, Frame, Instance, Mat4, Material, Mesh, RenderMode, StandardMaterial, Vec3,
    Vertex,
    driven::{RenderPath, Stage},
    wgpu as gpu,
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;
type Pose = [f32; 4];

struct Rig {
    device: gpu::Device,
    queue: gpu::Queue,
    target: gpu::Texture,
    view: gpu::TextureView,
    app: App,
}

impl Rig {
    fn new() -> Result<Self> {
        let adapter =
            pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
        eprintln!(
            "{} ({:?})",
            adapter.get_info().name,
            adapter.get_info().backend
        );
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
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
        let mut app = App::new();
        for rgb in [0xfc8e11, 0x20e8ad] {
            app.add_material(StandardMaterial::new().color(rgb));
        }
        Ok(Self {
            device,
            queue,
            target,
            view,
            app,
        })
    }

    fn renderer(&self) -> Result<BatchRenderer> {
        let mut r = BatchRenderer::new(&self.device);
        let mesh = Mesh {
            vertices: [[-0.025, -0.025, 0.], [0.025, -0.025, 0.], [0., 0.025, 0.]]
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
        r.upload(&self.device, &self.queue, 1, &mesh)?;
        assert!(r.supports_planar(&self.device, 100_000));
        assert!(!r.supports_planar(&self.device, usize::MAX));
        Ok(r)
    }

    fn draw(&self, r: &mut BatchRenderer, encoder: &mut gpu::CommandEncoder) -> Result<()> {
        r.render(
            Frame {
                device: &self.device,
                queue: &self.queue,
                target: &self.view,
                encoder,
                format: self.target.format(),
                size: (64, 64),
            },
            &self.app,
            Mat4::IDENTITY,
            Vec3::Z,
        )?;
        Ok(())
    }

    fn check(
        &self,
        r: &mut BatchRenderer,
        visible: Option<u32>,
        expand: u32,
        cull: u32,
    ) -> Result<Vec<u8>> {
        let encoder = self.device.create_command_encoder(&Default::default());
        self.check_encoded(r, encoder, visible, expand, cull)
    }

    fn check_encoded(
        &self,
        r: &mut BatchRenderer,
        mut encoder: gpu::CommandEncoder,
        visible: Option<u32>,
        expand: u32,
        cull: u32,
    ) -> Result<Vec<u8>> {
        self.draw(r, &mut encoder)?;
        let graph = r.frame_graph();
        assert_eq!(graph.planar_dispatches, expand);
        assert_eq!(graph.stages().first() == Some(&Stage::Planar), expand > 0);
        assert_eq!(graph.visibility_dispatches(), cull);
        assert_eq!(
            graph.path,
            if visible.is_some() {
                RenderPath::Instanced
            } else {
                RenderPath::Direct
            }
        );
        self.read_frame(r, encoder, visible)
    }

    fn read_frame(
        &self,
        r: &BatchRenderer,
        mut encoder: gpu::CommandEncoder,
        visible: Option<u32>,
    ) -> Result<Vec<u8>> {
        let dst = self.device.create_buffer(&gpu::BufferDescriptor {
            label: None,
            size: 256 * 65,
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        assert_eq!(r.copy_draw_counts(&mut encoder, &dst), visible.is_some());
        encoder.copy_texture_to_buffer(
            self.target.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &dst,
                layout: gpu::TexelCopyBufferLayout {
                    offset: 256,
                    bytes_per_row: Some(256),
                    rows_per_image: Some(64),
                },
            },
            self.target.size(),
        );
        self.queue.submit([encoder.finish()]);
        let (tx, rx) = std::sync::mpsc::channel();
        dst.slice(..)
            .map_async(gpu::MapMode::Read, move |s| tx.send(s).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let data = dst.slice(..).get_mapped_range()?;
        if let Some(n) = visible {
            let counts = bytemuck::cast_slice::<u8, u32>(&data[..8]);
            assert_eq!(counts, [n, 0]);
            eprintln!("n={} visible={}", r.stats().instances, counts[0]);
        }
        Ok(data[256..].to_vec())
    }
}

fn sample(i: usize, n: usize, shift: f32) -> Pose {
    let x = (i % 29) as f32 / 16. - 0.875 + shift;
    let (dx, dz) = if i.is_multiple_of(2) {
        (0., -1.)
    } else {
        (0.6, -0.8)
    };
    [if i < n / 4 { x } else { x + 4. }, 0.4, dx, dz]
}

fn model([x, z, dx, dz]: Pose, slot: u8) -> Instance {
    Instance {
        matrix: [
            -dz, 0., dx, 0., 0., 1., 0., 0., -dx, 0., -dz, 0., x, 0., z, 1.,
        ],
        color: [255, 255, 255, slot],
    }
}

#[test]
#[ignore = "requires a wgpu adapter with compute and indexed indirect draws"]
fn planar_edits_match_dense_draws() -> Result<()> {
    let mut rig = Rig::new()?;
    let mut r = rig.renderer()?;
    let (d, q) = (&rig.device, &rig.queue);
    for n in [10_000, 100_000, 101, 10_001] {
        let poses: Vec<_> = (0..n).map(|i| sample(i, n, 0.)).collect();
        let visible = Some((n / 4) as u32);
        let dispatches = if n == 101 { 1 } else { 3 };
        let mut expected: Vec<_> = poses.iter().copied().map(|p| model(p, 0)).collect();
        rig.app.set_render_mode(RenderMode::Direct);
        r.sync(d, q, 1, &expected)?;
        let reference = rig.check(&mut r, None, 0, 0)?;
        assert!(
            reference
                .as_chunks::<4>()
                .0
                .iter()
                .any(|p| *p != reference[..4])
        );
        assert_eq!(r.sync_planar(d, q, 1, &poses, 0)?.bytes, n * 16);
        assert_eq!(r.sync_planar(d, q, 1, &poses, 0)?.bytes, 0);
        assert_eq!(r.resident_instances(1).unwrap(), expected);
        assert!(reference == rig.check(&mut r, None, 1, 0)?);
        rig.app.set_render_mode(RenderMode::GpuDriven);
        assert!(reference == rig.check(&mut r, visible, 0, dispatches)?);
        assert_eq!(r.sync_planar(d, q, 1, &poses, 0)?.bytes, 0);
        assert!(reference == rig.check(&mut r, visible, 0, 0)?);
        // The material slot is a uniform. Its edit keeps the visibility cache.
        assert_eq!(r.sync_planar(d, q, 1, &poses, 1)?.bytes, 0);
        let tinted = rig.check(&mut r, visible, 1, 0)?;
        assert!(reference != tinted);
        // Reject the last transform transactionally, including its slot.
        let mut edited = poses.clone();
        edited[n - 1][2] = f32::NAN;
        assert!(r.sync_planar(d, q, 1, &edited, 0).is_err());
        assert!(r.sync_planar(d, q, 1, &poses, 255).is_err());
        assert!(tinted == rig.check(&mut r, visible, 0, 0)?);
        edited[n - 1] = [0.96, 0.42, 0., -1.];
        assert_eq!(r.sync_planar(d, q, 1, &edited, 0)?.bytes, n * 16);
        let moved = rig.check(&mut r, Some((n / 4 + 1) as u32), 1, dispatches)?;
        assert!(reference != moved);
        // Pending expansion is cancelled on a same-count dense overwrite.
        r.sync_planar(d, q, 1, &poses, 1)?;
        assert_eq!(r.sync_dense(d, q, 1, &mut expected)?.bytes, n * 68);
        assert!(expected.is_empty());
        assert!(reference == rig.check(&mut r, visible, 0, dispatches)?);
    }
    r.sync_planar(d, q, 1, &[[0., 0.4, 0., -1.]], 0)?;
    r.sync_planar(d, q, 1, &[], 0)?;
    assert_eq!(r.stats().instances, 0);
    rig.app.set_render_mode(RenderMode::Direct);
    rig.check(&mut r, None, 0, 0)?;
    r.sync_planar(d, q, 1, &[[0., 0.4, 0., -1.]], 0)?;
    r.remove(1);
    rig.check(&mut r, None, 0, 0)?;
    Ok(())
}

#[test]
#[ignore = "real GPU timing with one frame in flight"]
fn bench_planar_vs_dense() -> Result<()> {
    let mut rig = Rig::new()?;
    let (d, q) = (&rig.device, &rig.queue);
    let mut dense = rig.renderer()?;
    let mut planar = rig.renderer()?;
    let mut delta = rig.renderer()?;
    for count in [10_000, 100_000] {
        let mut poses: Vec<_> = (0..count).map(|i| sample(i, count, 0.)).collect();
        let mut rows: Vec<Instance> = Vec::with_capacity(count);
        let mut staging = Vec::with_capacity(count);
        for mode in [RenderMode::Direct, RenderMode::GpuDriven] {
            rig.app.set_render_mode(mode);
            let mut samples: [[Vec<f64>; 2]; 3] = Default::default();
            for i in 0usize..72 {
                let offset = if i.is_multiple_of(2) { 0.01 } else { -0.01 };
                for pose in &mut poses {
                    pose[0] += offset;
                }
                for index in [i % 3, (i + 1) % 3, (i + 2) % 3] {
                    if index == 0 {
                        rows.clear();
                        rows.extend(poses.iter().copied().map(|p| model(p, 0)));
                    } else if index == 2 {
                        staging.clear();
                        staging.extend_from_slice(&poses);
                    }
                    let mut encoder = d.create_command_encoder(&Default::default());
                    let start = Instant::now();
                    let (r, stats) = if index == 0 {
                        let s = dense.sync_dense(d, q, 1, &mut rows)?;
                        (&mut dense, s)
                    } else if index == 1 {
                        let s = planar.sync_planar(d, q, 1, &poses, 0)?;
                        (&mut planar, s)
                    } else {
                        let s = delta.sync_planar_delta_owned(d, q, 1, &mut staging, 0)?;
                        (&mut delta, s)
                    };
                    let sync_us = start.elapsed().as_secs_f64() * 1e6;
                    rig.draw(r, &mut encoder)?;
                    q.submit([encoder.finish()]);
                    d.poll(gpu::PollType::wait_indefinitely())?;
                    let total_us = start.elapsed().as_secs_f64() * 1e6;
                    assert_eq!(r.frame_graph().planar_dispatches, u32::from(index != 0));
                    if i >= 8 {
                        assert_eq!(stats.bytes, count * [68, 16, 4][index]);
                        samples[index][0].push(sync_us);
                        samples[index][1].push(total_us);
                    }
                }
            }
            for (name, [mut sync, mut total]) in
                ["dense", "planar", "delta"].into_iter().zip(samples)
            {
                sync.sort_unstable_by(f64::total_cmp);
                total.sort_unstable_by(f64::total_cmp);
                eprintln!(
                    "{count} {mode:?} {name} sync_us p50={:.2} p95={:.2} completed_us p50={:.2} p95={:.2}",
                    sync[31], sync[60], total[31], total[60]
                );
            }
        }
    }
    Ok(())
}

#[test]
#[ignore = "requires compute and indexed indirect draws"]
fn planar_prediction_updates_visibility_without_payloads() -> Result<()> {
    let mut rig = Rig::new()?;
    let (d, q) = (&rig.device, &rig.queue);
    for mode in [RenderMode::Direct, RenderMode::GpuDriven] {
        rig.app.set_render_mode(mode);
        let mut r = rig.renderer()?;
        let mut reference = rig.renderer()?;
        let mut poses = Vec::new();
        let mut dense = Vec::new();
        for n in [10_000usize, 100_000, 513, 512, 10_003] {
            let culled = mode == RenderMode::GpuDriven;
            let dispatches = if !culled {
                0
            } else if n <= 512 {
                1
            } else {
                3
            };
            // Cross the right clip plane between steps 2 and 3 without
            // changing the exponent of the X bit pattern at any point.
            let mut previous = None;
            for step in 0..5 {
                let x = 1.0 + (step + 23) as f32 / 1024.;
                let mut rows = vec![[x, 0.4, 0., -1.]; n];
                // One marker moves two actual screen pixels on every step.
                rows[0][0] = 0.515625 + step as f32 / 16.;
                dense.clear();
                dense.extend(rows.iter().copied().map(|pose| model(pose, 0)));
                poses.clone_from(&rows);
                let stats = r.sync_planar_motion_owned(d, q, 1, &mut poses, 0)?;
                assert_eq!(stats.bytes, if step < 2 { 16 * n } else { 0 });
                let visible = culled.then_some(if step <= 2 { n as u32 } else { 1 });
                let image = rig.check(&mut r, visible, 1, dispatches)?;
                assert_eq!(r.sync_planar_motion_owned(d, q, 1, &mut rows, 0)?.bytes, 0);
                assert!(image == rig.check(&mut r, visible, 0, 0)?);
                assert!(previous.as_ref() != Some(&image));
                reference.sync_dense(d, q, 1, &mut dense)?;
                assert!(image == rig.check(&mut reference, visible, 0, dispatches)?);
                previous = Some(image);
            }
        }
    }
    Ok(())
}

#[test]
#[ignore = "requires compute and indexed indirect draws"]
fn planar_visibility_follows_the_final_transform() -> Result<()> {
    // A partial update may overwrite the upload packet with only one axis
    // per record. Classification must read the expanded GPU transform.
    let mut rig = Rig::new()?;
    rig.app.set_render_mode(RenderMode::GpuDriven);
    let mut r = rig.renderer()?;
    let (d, q) = (&rig.device, &rig.queue);
    let specialized = std::env::var("TIDE_VISIBILITY").as_deref() != Ok("legacy");
    for n in [10_000, 100_000, 513, 512, 10_003] {
        let mut poses: Vec<_> = (0..n).map(|i| sample(i, n, 0.)).collect();
        let dispatches = if n <= 512 { 1 } else { 3 };
        let classified = if specialized && n > 512 { n } else { 0 };
        for (x, extra) in [(2., 0), (1.025, 1), (1.026, 0)] {
            // Last slot exactly touches the right clip plane in step two.
            poses[n - 1] = [x, 0.5, 0., -1.];
            r.sync_planar_delta(d, q, 1, &poses, 0)?;
            let visible = Some((n / 4 + extra) as u32);
            let image = rig.check(&mut r, visible, 1, dispatches)?;
            assert_eq!(r.frame_graph().planar_classified, classified);
            assert!(image == rig.check(&mut r, visible, 0, 0)?);
            assert_eq!(r.frame_graph().planar_classified, 0);
        }
        // A dense overwrite with a non-planar Y translation must discard
        // the specialization even when the instance count stays fixed.
        let mut dense: Vec<_> = poses.into_iter().map(|p| model(p, 0)).collect();
        for i in &mut dense {
            i.matrix[13] = 4.;
        }
        r.sync_dense(d, q, 1, &mut dense)?;
        rig.check(&mut r, Some(0), 0, dispatches)?;
        assert_eq!(r.frame_graph().planar_classified, 0);
    }
    Ok(())
}

#[test]
#[ignore = "requires a wgpu adapter"]
fn camera_uniform_tracks_pass_contents() -> Result<()> {
    let mut rig = Rig::new()?;
    let mut r = rig.renderer()?;
    let (d, q) = (&rig.device, &rig.queue);
    let mut draw = |settings: &App, clip, eye| -> Result<usize> {
        let mut encoder = d.create_command_encoder(&Default::default());
        r.render(
            Frame {
                device: d,
                queue: q,
                target: &rig.view,
                encoder: &mut encoder,
                format: rig.target.format(),
                size: (64, 64),
            },
            settings,
            clip,
            eye,
        )?;
        q.submit([encoder.finish()]);
        Ok(r.frame_graph().view_bytes)
    };
    let normal = Mat4::IDENTITY;
    let shifted = Mat4::from_translation(Vec3::new(0.1, 0., 0.));
    let full = draw(&rig.app, normal, Vec3::Z)?;
    // Includes shadow layers, clipping, dynamic lights, coverage, TSL and sky parameters.
    assert_eq!(full, 6224 + 128 * 16 + 7 * 16);
    assert_eq!(draw(&rig.app, normal, Vec3::Z)?, 0);
    // Alternate passes on the same renderer. Only the first 96 bytes change.
    assert_eq!(draw(&rig.app, shifted, Vec3::Z)?, 96);
    assert_eq!(draw(&rig.app, shifted, Vec3::Y)?, 96);
    assert_eq!(draw(&rig.app, normal, Vec3::Z)?, 96);
    rig.app.fog = Some(tide3d::Fog::new(0x5093ac, 1., 10.));
    assert_eq!(draw(&rig.app, normal, Vec3::Z)?, 32);
    assert_eq!(draw(&rig.app, normal, Vec3::Z)?, 0);
    rig.app.fog = None;
    assert_eq!(draw(&rig.app, normal, Vec3::Z)?, 32);
    // Plain lighting has its own uniform, projected shadows change the view.
    rig.app.lighting.sun.intensity = 2.;
    assert_eq!(draw(&rig.app, normal, Vec3::Z)?, 0);
    rig.app.shadows = true;
    rig.app.lighting.sun.direction = Vec3::X;
    assert!((16..=64).contains(&draw(&rig.app, normal, Vec3::Z)?));
    rig.app.lighting.sun.direction = Vec3::Z;
    assert!((16..=64).contains(&draw(&rig.app, normal, Vec3::Z)?));
    assert_eq!(draw(&rig.app, normal, Vec3::Z)?, 0);
    rig.app.shadows = false;
    assert!((16..=64).contains(&draw(&rig.app, normal, Vec3::Z)?));
    d.poll(gpu::PollType::wait_indefinitely())?;
    Ok(())
}

#[path = "planar_stream/autonomous.rs"]
mod autonomous;

#[path = "planar_stream/resident.rs"]
mod resident;

#[test]
#[ignore = "requires a wgpu adapter"]
fn renderer_counts_real_writes_and_retires_resources() -> Result<()> {
    let mut rig = Rig::new()?;
    let mut r = rig.renderer()?;
    let (d, q) = (&rig.device, &rig.queue);
    let draw = |rig: &Rig, r: &mut BatchRenderer| -> Result<tide3d::driven::FrameGraph> {
        let mut encoder = d.create_command_encoder(&Default::default());
        rig.draw(r, &mut encoder)?;
        q.submit([encoder.finish()]);
        Ok(r.frame_graph())
    };
    let first = rig.app.add_material(StandardMaterial::new());
    for _ in 0..250 {
        rig.app.add_material(StandardMaterial::new());
    }
    let last = rig.app.add_material(StandardMaterial::new());
    let instance = model([0., 0., 0., -1.], 0);
    r.sync(d, q, 1, &[instance])?;
    r.sync(d, q, 1, &[instance])?;
    let g = draw(&rig, &mut r)?;
    assert_eq!((g.instance_bytes, g.instance_writes), (68, 1));
    assert_eq!((g.geometry_bytes, g.geometry_writes), (108, 2));
    assert_eq!((g.lighting_bytes, g.lighting_writes), (254 * 48, 1));
    assert_eq!((g.view_bytes, g.view_writes), (8384, 1));
    rig.app.material(first).metallic = 0.5;
    rig.app.material(last).metallic = 0.3;
    rig.app.shadows = true;
    let g = draw(&rig, &mut r)?;
    assert_eq!((g.geometry_bytes, g.instance_bytes), (0, 0));
    assert_eq!((g.lighting_bytes, g.lighting_writes), (96, 2));
    assert_eq!((g.shadow_bytes, g.shadow_writes), (64, 1));
    let g = draw(&rig, &mut r)?;
    assert_eq!(
        (g.view_writes, g.lighting_writes, g.shadow_writes),
        (0, 0, 0)
    );
    rig.app.material(first).metallic = 1.;
    rig.app.material(last).metallic = f32::NAN;
    assert!(draw(&rig, &mut r).is_err());
    rig.app.material(last).metallic = 0.3;
    rig.app.material(first).metallic = 0.5;
    let g = draw(&rig, &mut r)?;
    assert_eq!(g.lighting_bytes, 0);
    r.clear(d);
    assert_eq!(r.residency().geometry_bytes, 0);
    let g = draw(&rig, &mut r)?;
    assert_eq!((g.view_bytes, g.view_writes), (8384, 1));
    assert_eq!((g.shadow_bytes, g.shadow_writes), (64, 1));
    d.poll(gpu::PollType::wait_indefinitely())?;
    Ok(())
}
