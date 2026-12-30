//! Only record pass timestamps in the timed loop. Resolve all written pairs
//! and map one buffer after the final drain and the host's end timestamp.
use tide3d::{driven::with_color_timestamps, wgpu as gpu};

const PAIRS: u32 = gpu::QUERY_SET_MAX_QUERIES / 2;
const PAIR_BYTES: u64 = 2 * gpu::QUERY_SIZE as u64;

pub(super) struct Timestamps {
    sets: Vec<gpu::QuerySet>,
    // Frame indices which contain exactly one matching pass. Even a rejected
    // multi-pass frame may already have written a pair on an in-flight encoder.
    sampled: Vec<usize>,
}

impl Timestamps {
    pub fn new(device: &gpu::Device, frames: u32) -> Self {
        let sets = (0..frames.div_ceil(PAIRS))
            .map(|page| {
                device.create_query_set(&gpu::QuerySetDescriptor {
                    label: Some("Primary indexed color pass"),
                    ty: gpu::QueryType::Timestamp,
                    count: 2 * (frames - page * PAIRS).min(PAIRS),
                })
            })
            .collect();
        Self {
            sets,
            sampled: Vec::with_capacity(frames as usize),
        }
    }

    pub fn draw<T>(
        &mut self,
        frame: u32,
        target: &gpu::TextureView,
        draw: impl FnOnce() -> T,
    ) -> T {
        let pair = frame;
        let set = &self.sets[(pair / PAIRS) as usize];
        let (result, valid) = with_color_timestamps(target, set, 2 * (pair % PAIRS), draw);
        if valid {
            self.sampled.push(frame as usize);
        }
        result
    }

    pub fn read(
        self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        times: &mut [Option<f64>],
    ) -> Result<(), Box<dyn std::error::Error>> {
        if self.sampled.is_empty() {
            return Ok(());
        }
        let size = times.len() as u64 * PAIR_BYTES;
        let buffer = |usage| {
            device.create_buffer(&gpu::BufferDescriptor {
                label: Some("Color pass timestamps"),
                size,
                usage,
                mapped_at_creation: false,
            })
        };
        use gpu::BufferUsages as Usage;
        let resolved = buffer(Usage::QUERY_RESOLVE | Usage::COPY_SRC);
        let staging = buffer(Usage::COPY_DST | Usage::MAP_READ);
        let mut encoder = device.create_command_encoder(&Default::default());
        let mut offset = 0;
        for (set, chunk) in self.sets.iter().zip(times.chunks(PAIRS as usize)) {
            encoder.resolve_query_set(set, 0..2 * chunk.len() as u32, &resolved, offset);
            offset += PAIR_BYTES * chunk.len() as u64;
        }
        encoder.copy_buffer_to_buffer(&resolved, 0, &staging, 0, size);
        queue.submit([encoder.finish()]);
        let slice = staging.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(gpu::MapMode::Read, move |result| {
            let _ = tx.send(result);
        });
        device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let period = queue.get_timestamp_period();
        let data = slice.get_mapped_range()?;
        let pairs = data.as_chunks::<16>().0;
        for frame in self.sampled {
            let pair = &pairs[frame];
            let begin = u64::from_ne_bytes(pair[..8].try_into()?);
            let end = u64::from_ne_bytes(pair[8..].try_into()?);
            times[frame] = elapsed_ms(begin, end, period);
        }
        drop(data);
        staging.unmap();
        Ok(())
    }
}

fn elapsed_ms(begin: u64, end: u64, period_ns: f32) -> Option<f64> {
    // Missing samples, counter errors and resets are not zero-cost draws.
    (begin != 0 && end > begin && end != u64::MAX && period_ns.is_finite() && period_ns > 0.)
        .then(|| (end - begin) as f64 * f64::from(period_ns) / 1_000_000.)
}

#[test]
fn timestamps_subtract_before_scaling_and_reject_invalid_samples() {
    let start = 1 << 60;
    assert_eq!(elapsed_ms(start, start + 500_001, 2.), Some(1.000002));
    assert_eq!(elapsed_ms(0, 10, 1.), None);
    assert_eq!(elapsed_ms(10, 10, 1.), None);
    assert_eq!(elapsed_ms(10, 9, 1.), None);
    assert_eq!(elapsed_ms(10, u64::MAX, 1.), None);
    assert_eq!(elapsed_ms(10, 12, f32::NAN), None);
    assert_eq!(elapsed_ms(10, 12, 0.), None);
}

#[test]
#[ignore = "requires a wgpu adapter with timestamp queries"]
fn one_readback_keeps_samples_aligned_across_unmeasured_views()
-> Result<(), Box<dyn std::error::Error>> {
    use tide3d::{Frame, Geometry, Instance, PerspectiveCamera, Vec3, driven::DrivenRenderer};
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&gpu::DeviceDescriptor {
        required_features: gpu::Features::TIMESTAMP_QUERY,
        ..Default::default()
    }))?;
    let texture = device.create_texture(&gpu::TextureDescriptor {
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
        usage: gpu::TextureUsages::RENDER_ATTACHMENT,
        view_formats: &[],
    });
    let view = texture.create_view(&Default::default());
    let other = texture.create_view(&Default::default());
    let camera = PerspectiveCamera {
        eye: Vec3::Z * 3.,
        target: Vec3::ZERO,
        fov_y: 1.,
        near: 0.01,
        far: 10.,
    };
    let mut renderer = DrivenRenderer::new(&device);
    let shape = Geometry::Box;
    renderer.upload(&device, &queue, shape, &shape.mesh(), &shape.lod())?;
    renderer.sync(&device, &queue, shape, &[Instance::new(0xffffff)])?;
    let mut samples = Timestamps::new(&device, 5);
    for (frame, views) in [
        vec![&view],
        vec![&other],
        vec![],
        vec![&view, &view],
        vec![&other, &view],
    ]
    .into_iter()
    .enumerate()
    {
        samples.draw(frame as u32, &view, || {
            for target in views {
                let mut encoder = device.create_command_encoder(&Default::default());
                renderer.draw(
                    Frame {
                        device: &device,
                        queue: &queue,
                        target,
                        size: (64, 64),
                        encoder: &mut encoder,
                        format: texture.format(),
                    },
                    &camera,
                );
                queue.submit([encoder.finish()]);
            }
        });
        // Match the agent's one outstanding frame. Metal may deliver invalid
        // timestamp pairs when overlapping these tiny multi-view submissions.
        // Resolve and map all valid samples together after the loop.
        device.poll(gpu::PollType::wait_indefinitely())?;
    }
    assert_eq!(samples.sampled, [0, 4]);
    let mut times = [None; 5];
    samples.read(&device, &queue, &mut times)?;
    assert_eq!(
        times.map(|ms| ms.is_some_and(|t| t > 0.)),
        [true, false, false, false, true]
    );
    Ok(())
}
