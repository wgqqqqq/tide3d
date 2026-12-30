//! A single Direct opaque command list per renderer. Uniforms, vertices,
//! indices and instance bytes can change in place: the commands reference GPU
//! resources, not their contents. Compare handles and ranges in draw order,
//! never user IDs, frame numbers or a hash alone.
use super::{DEPTH, DrawState, PipelineConfig, Pipelines, Raster, gpu};
use crate::driven::{Allocation, Batch, DrivenRenderer, FrameGraph};

const MIN_DRAWS: usize = 8;
const MAX_DRAWS: usize = 2048;

struct Draw {
    vertices: gpu::Buffer,
    indices: gpu::Buffer,
    instances: gpu::Buffer,
    maps: gpu::BindGroup,
    state: DrawState,
    indices_len: u32,
    count: u32,
}

impl Draw {
    fn new((batch, allocation, state): (&Batch, &Allocation, DrawState)) -> Self {
        let mesh = &batch.meshes[0];
        Self {
            vertices: mesh.vertices.clone(),
            indices: mesh.indices.clone(),
            instances: allocation.source.clone(),
            maps: batch.maps().clone(),
            state,
            indices_len: mesh.count,
            count: batch.count() as u32,
        }
    }

    fn matches(&self, (batch, allocation, state): (&Batch, &Allocation, DrawState)) -> bool {
        let mesh = &batch.meshes[0];
        self.state == state
            && self.count == batch.count() as u32
            && self.indices_len == mesh.count
            && self.vertices == mesh.vertices
            && self.indices == mesh.indices
            && self.instances == allocation.source
            && &self.maps == batch.maps()
    }
}

struct List {
    config: PipelineConfig,
    view: gpu::BindGroup,
    draws: Vec<Draw>,
    bundle: Option<gpu::RenderBundle>,
}

impl List {
    fn record(
        &self,
        device: &gpu::Device,
        raster: &Raster,
        pipelines: &mut Pipelines,
    ) -> gpu::RenderBundle {
        // The encoder borrows its pipelines until finish. Retain only one
        // reference per consecutive run, outside the mutable pipeline cache.
        let mut previous = None;
        let runs: Vec<_> = self
            .draws
            .iter()
            .enumerate()
            .filter_map(|(i, draw)| {
                if previous == Some(draw.state) {
                    return None;
                }
                previous = Some(draw.state);
                Some((i, pipelines.color(raster, draw.state, false).clone()))
            })
            .collect();
        let mut runs = runs.iter().peekable();
        let mut encoder =
            device.create_render_bundle_encoder(&gpu::RenderBundleEncoderDescriptor {
                label: Some("Tide3D Direct opaque draws"),
                color_formats: &[Some(self.config.format)],
                depth_stencil: Some(gpu::RenderBundleDepthStencil {
                    format: DEPTH,
                    depth_read_only: false,
                    stencil_read_only: true,
                }),
                sample_count: self.config.samples,
                multiview: None,
            });
        encoder.set_bind_group(0, &self.view, &[]);
        for (i, draw) in self.draws.iter().enumerate() {
            if let Some((_, pipeline)) = runs.next_if(|(first, _)| *first == i) {
                encoder.set_pipeline(pipeline);
            }
            encoder.set_bind_group(2, &draw.maps, &[]);
            encoder.set_vertex_buffer(1, draw.instances.slice(..));
            encoder.set_vertex_buffer(0, draw.vertices.slice(..));
            encoder.set_index_buffer(draw.indices.slice(..), gpu::IndexFormat::Uint32);
            encoder.draw_indexed(0..draw.indices_len, 0, 0..draw.count);
        }
        encoder.finish(&Default::default())
    }
}

pub(in crate::driven) struct Commands {
    enabled: bool,
    last: Option<List>,
}

impl Commands {
    pub(in crate::driven) fn new() -> Self {
        #[cfg(not(target_arch = "wasm32"))]
        // Replaying a bundle can cost more than encoding the draws inline.
        // Keep it opt-in until a backend can demonstrate an end-to-end gain.
        let enabled = std::env::var("TIDE_RENDER_BUNDLES").as_deref() == Ok("1");
        #[cfg(target_arch = "wasm32")]
        let enabled = false;
        Self {
            enabled,
            last: None,
        }
    }

    pub(in crate::driven) fn clear(&mut self) {
        self.last = None;
    }

    pub(in crate::driven) fn bundle(&self) -> Option<(&gpu::RenderBundle, usize)> {
        let last = self.last.as_ref()?;
        Some((last.bundle.as_ref()?, last.draws.len()))
    }

    pub(in crate::driven) fn prepare(
        &mut self,
        device: &gpu::Device,
        raster: &Raster,
        pipelines: &mut Pipelines,
        batches: &[Batch],
        graph: &mut FrameGraph,
    ) {
        if !self.enabled
            || graph.path != super::super::RenderPath::Direct
            || !(MIN_DRAWS..=MAX_DRAWS).contains(&batches.len())
            || raster.active_transmission().is_some()
        {
            self.clear();
            return;
        }
        let config = raster.pipeline.unwrap();
        let view = raster.color_group(false);
        let opaque = || {
            DrivenRenderer::active_batches(batches).filter_map(|(b, a)| {
                let state = raster.state(b.material_slot());
                (!b.transmission && !state.blended()).then_some((b, a, state))
            })
        };
        if let Some(last) = &mut self.last
            && config == last.config
            && view == &last.view
        {
            let mut current = opaque();
            if last
                .draws
                .iter()
                .all(|d| current.next().is_some_and(|row| d.matches(row)))
                && current.next().is_none()
            {
                if last.bundle.is_none() {
                    last.bundle = Some(last.record(device, raster, pipelines));
                    graph.bundle_recorded_draws = last.draws.len();
                } else {
                    graph.bundle_replayed_draws = last.draws.len();
                }
                return;
            }
        }
        // First sighting only. A changing list should never pay for a new
        // bundle every frame. Recycle the scratch allocation, not its handles.
        let mut draws = self.last.take().map_or_else(Vec::new, |list| list.draws);
        draws.clear();
        draws.extend(opaque().map(Draw::new));
        if draws.len() >= MIN_DRAWS {
            self.last = Some(List {
                config,
                view: view.clone(),
                draws,
                bundle: None,
            });
        }
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
#[ignore = "requires an offscreen wgpu adapter"]
fn direct_bundle_tracks_live_bindings() -> Result<(), Box<dyn std::error::Error>> {
    use crate::driven::{HostView, Key};
    use crate::{Frame, Instance, Mat4, Material, Mesh, Vec3, Vertex};

    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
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
    let mut renderer = DrivenRenderer::new(&device);
    renderer.set_gpu_driven(false);
    renderer.commands.enabled = true;
    let mesh = Mesh {
        vertices: [[-0.5, -0.5, 0.2], [0.5, -0.5, 0.2], [0., 0.5, 0.2]]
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
    let instance = Instance {
        matrix: Mat4::IDENTITY.to_cols_array(),
        color: [255, 0, 0, 0],
    };
    let count = 40usize;
    for i in 0..count {
        let key = Key::External(i as u32);
        renderer.upload_key(&device, &queue, key, &mesh, &mesh)?;
        renderer.sync_key(&device, &queue, key, &[instance], None)?;
    }
    let encode = |renderer: &mut DrivenRenderer| {
        let mut encoder = device.create_command_encoder(&Default::default());
        renderer.draw_projected(
            Frame {
                device: &device,
                queue: &queue,
                target: &view,
                format: target.format(),
                size: (64, 64),
                encoder: &mut encoder,
            },
            Mat4::IDENTITY,
            Vec3::Z,
        );
        encoder.finish()
    };
    let draw = |renderer: &mut DrivenRenderer| {
        queue.submit([encode(renderer)]);
        let graph = renderer.frame_graph();
        (graph.bundle_recorded_draws, graph.bundle_replayed_draws)
    };
    let read = || -> Result<Vec<u8>, Box<dyn std::error::Error>> {
        let mut encoder = device.create_command_encoder(&Default::default());
        let buffer = device.create_buffer(&gpu::BufferDescriptor {
            label: None,
            size: 64 * 64 * 4,
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        encoder.copy_texture_to_buffer(
            target.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &buffer,
                layout: gpu::TexelCopyBufferLayout {
                    bytes_per_row: Some(256),
                    ..Default::default()
                },
            },
            target.size(),
        );
        queue.submit([encoder.finish()]);
        let (tx, rx) = std::sync::mpsc::channel();
        buffer
            .slice(..)
            .map_async(gpu::MapMode::Read, move |result| tx.send(result).unwrap());
        device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        Ok(buffer.slice(..).get_mapped_range()?.to_vec())
    };
    assert_eq!(draw(&mut renderer), (0, 0));
    let reference = read()?;
    // Optional non-gating timing probe. The interval includes encoder
    // creation and finish. Submission and completion are outside the timer.
    if std::env::var_os("TIDE_TIME_BUNDLES").is_some() {
        for enabled in [false, true, true, false] {
            renderer.commands.enabled = enabled;
            let mut samples = Vec::new();
            for i in 0..220 {
                let start = std::time::Instant::now();
                let commands = encode(&mut renderer);
                let dt = start.elapsed();
                queue.submit([commands]);
                device.poll(gpu::PollType::wait_indefinitely())?;
                if i >= 20 {
                    assert_eq!(
                        renderer.frame_graph().bundle_replayed_draws,
                        usize::from(enabled) * count
                    );
                    samples.push(dt.as_nanos());
                }
            }
            samples.sort_unstable();
            eprintln!(
                "commands: enabled={enabled}, batches={count}, median={} ns, p95={} ns",
                samples[99], samples[189]
            );
        }
        renderer.commands.enabled = true;
        draw(&mut renderer);
    }
    assert_eq!(draw(&mut renderer), (count, 0));
    assert_eq!(draw(&mut renderer), (0, count));
    assert_eq!(read()?, reference);
    // Same allocation, new pixels. Replay must read the live buffer contents.
    let key = Key::External(0);
    let moved = Instance {
        matrix: Mat4::from_translation(Vec3::X * 0.25).to_cols_array(),
        ..instance
    };
    renderer.sync_key(&device, &queue, key, &[moved], None)?;
    assert_eq!(draw(&mut renderer), (0, count));
    let changed = read()?;
    assert_ne!(changed, reference);
    renderer.commands.enabled = false;
    assert_eq!(draw(&mut renderer), (0, 0));
    assert_eq!(read()?, changed);
    renderer.commands.enabled = true;
    assert_eq!(draw(&mut renderer), (0, 0));
    assert_eq!(draw(&mut renderer), (count, 0));
    // Growth reallocates, shrinking changes just the recorded instance range.
    for input in [vec![moved, instance], vec![instance]] {
        renderer.sync_key(&device, &queue, key, &input, None)?;
        assert_eq!(draw(&mut renderer), (0, 0));
        assert_eq!(draw(&mut renderer), (count, 0));
    }
    renderer.set_host_view(HostView {
        single_sample: true,
        ..Default::default()
    });
    assert_eq!(draw(&mut renderer), (0, 0));
    assert_eq!(draw(&mut renderer), (count, 0));
    let mut host = HostView {
        single_sample: true,
        ..Default::default()
    };
    host.options[0][1] = 32;
    renderer.set_host_view(host);
    let blended = Instance {
        color: [0, 255, 0, 1],
        ..instance
    };
    renderer.sync_key(&device, &queue, key, &[blended], None)?;
    assert_eq!(draw(&mut renderer), (0, 0));
    assert_eq!(draw(&mut renderer), (count - 1, 0));
    let mixed = read()?;
    renderer.commands.enabled = false;
    assert_eq!(draw(&mut renderer), (0, 0));
    assert_eq!(read()?, mixed);
    renderer.commands.enabled = true;
    draw(&mut renderer);
    draw(&mut renderer);
    assert!(renderer.commands.bundle().is_some());
    // Reuse the application ID with new buffer and texture handles.
    renderer.upload_key(&device, &queue, key, &mesh, &mesh)?;
    assert!(renderer.commands.last.is_none());
    renderer.sync_key(&device, &queue, key, &[instance], None)?;
    assert_eq!(draw(&mut renderer), (0, 0));
    assert_eq!(draw(&mut renderer), (count, 0));
    renderer.remove_external(1);
    assert!(renderer.commands.last.is_none());
    draw(&mut renderer);
    renderer.clear_external(&device);
    assert!(renderer.commands.last.is_none());
    Ok(())
}
