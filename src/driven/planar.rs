//! Compact transforms for upright instances. A resident storage buffer feeds
//! the same vertex, culling and shadow paths as ordinary CPU-authored batches.
use super::{DrivenRenderer, Instance, Key, OnceLock, STRIDE, SyncStats, Usage, compute, gpu};

mod parallel;

mod autonomous;

type Pose = [f32; 4];

// Packed into the high bits of the existing count/slot uniform, see planar.wgsl.
const FULL: u32 = 0;
const AXIS: u32 = 1;
const SPARSE: u32 = 2;
const COLOR: u32 = 3;
const SEED: u32 = 4;
const PREDICT: u32 = 5;
const CORRECT: u32 = 6;

enum Update<'a> {
    Full(&'a [Pose]),
    Delta(&'a [Pose]),
    Owned(&'a mut Vec<Pose>),
    FullOwned(&'a mut Vec<Pose>),
    Motion(&'a mut Vec<Pose>),
    Parallel(&'a mut Vec<Pose>),
}

// Flatten whole packets for a vectorizable reduction. For the hot edit
// path the compiler can inline the same check on a single four-word row.
#[inline]
fn valid(raw: &[u32]) -> bool {
    raw.iter()
        .fold(true, |ok, v| ok & (v & 0x7f80_0000 != 0x7f80_0000))
}

const INVALID: &str = "Non-finite planar pose";

/// One packet, one queue write and one dispatch, regardless of edit count.
/// Both the ordinary 16-byte stream and its updates share GPU storage.
/// Sampling only decides whether to try the sparse pass, never what to skip.
fn encode_edits(previous: &[Pose], next: &[Pose], packet: &mut Vec<u32>) -> Result<u32, String> {
    let n = next.len();
    debug_assert_eq!(n, previous.len());
    let before = bytemuck::cast_slice::<Pose, [u32; 4]>(previous);
    let after = bytemuck::cast_slice::<Pose, [u32; 4]>(next);
    let likely_sparse = [0, n / 3, n / 2, n - 1]
        .into_iter()
        .filter(|&i| before[i] == after[i])
        .count()
        >= 3;
    if likely_sparse {
        packet.clear();
        for (i, (old, new)) in before.iter().zip(after).enumerate() {
            if old != new {
                if !valid(new) {
                    return Err(INVALID.into());
                }
                packet.push(i as u32);
                packet.extend_from_slice(new);
                if packet.len() > n {
                    break;
                }
            }
        }
        if packet.len() <= n {
            return Ok(SPARSE);
        }
    }
    // Each token carries an X or Z bitwise edit. Direction changes, two
    // changed axes and large XORs escape to a raw record at a word offset.
    // Stop before a packet would match the cost of an ordinary pose upload.
    packet.resize(n, 0);
    for (i, (old, new)) in before.iter().zip(after).enumerate() {
        if !valid(new) {
            return Err(INVALID.into());
        }
        let x = old[0] ^ new[0];
        let z = old[1] ^ new[1];
        let direction = (old[2] ^ new[2]) | (old[3] ^ new[3]);
        let token = if ((x == 0) | (z == 0)) & ((x | z) < (1 << 30)) & (direction == 0) {
            x | z | (u32::from(z != 0) << 30)
        } else {
            if packet.len() + 4 >= 4 * n {
                if !valid(after[i + 1..].as_flattened()) {
                    return Err(INVALID.into());
                }
                return Ok(FULL);
            }
            let offset = packet.len() as u32;
            packet.extend_from_slice(new);
            offset | 0x8000_0000
        };
        packet[i] = token;
    }
    Ok(AXIS)
}

// Predict the next X/Z bit patterns from two consecutive samples. Integer
// extrapolation wraps on both processors, including across exponent and sign
// changes. No floating point equality, tolerance or accumulated prediction error.
// One header per three poses: 20-bit raw-record offset, three nibbles
// containing biased X/Z residuals (-1..=1). X code 3 escapes to a full pose.
fn encode_motion(
    history: &[Pose],
    previous: &[Pose],
    next: &[Pose],
    packet: &mut Vec<u32>,
) -> Result<u32, String> {
    let n = next.len();
    let before = bytemuck::cast_slice::<Pose, [u32; 4]>(history);
    let last = bytemuck::cast_slice::<Pose, [u32; 4]>(previous);
    let now = bytemuck::cast_slice::<Pose, [u32; 4]>(next);
    debug_assert_eq!(last.len(), n);
    debug_assert_eq!(before.len(), n);
    let headers = n.div_ceil(3);
    packet.resize(headers, 0);
    let mut errors = 0;
    for (group, ((old, prev), current)) in before
        .chunks(3)
        .zip(last.chunks(3))
        .zip(now.chunks(3))
        .enumerate()
    {
        let offset = (packet.len() - headers) / 4;
        if offset >= 1 << 20 || packet.len() >= 4 * n {
            if !valid(now[group * 3..].as_flattened()) {
                return Err(INVALID.into());
            }
            return Ok(SEED);
        }
        let mut header = (offset as u32) << 12;
        for (lane, ((a, b), c)) in old.iter().zip(prev).zip(current).enumerate() {
            if !valid(c) {
                return Err(INVALID.into());
            }
            let x = c[0].wrapping_add(a[0]).wrapping_sub(b[0].wrapping_mul(2));
            let z = c[1].wrapping_add(a[1]).wrapping_sub(b[1].wrapping_mul(2));
            let turn = (c[2] ^ b[2]) | (c[3] ^ b[3]);
            errors |= x | z | turn;
            let dx = x.wrapping_add(1);
            let dz = z.wrapping_add(1);
            let tag = if (dx <= 2) & (dz <= 2) & (turn == 0) {
                dx | (dz << 2)
            } else {
                packet.extend_from_slice(c);
                3
            };
            header |= tag << (4 * lane);
        }
        packet[group] = header;
    }
    Ok(if errors == 0 {
        PREDICT
    } else if packet.len() >= 4 * n {
        SEED
    } else {
        CORRECT
    })
}

pub(super) struct Stream {
    flow: Option<Box<autonomous::Flow>>,
    poses: gpu::Buffer,
    config: gpu::Buffer,
    group: gpu::BindGroup,
    dirty: bool,
    params: [u32; 2],
    packet: Vec<u32>,
    parallel: parallel::Scratch,
    // Keep a compressed mirror for duplicate detection and opt-in CPU reads.
    records: Vec<Pose>,
    // Recycle the second-last frame with the producer. An empty history
    // disables prediction until a SEED dispatch captures the previous X/Z.
    history: Vec<Pose>,
    expanded: OnceLock<Vec<Instance>>,
    first: Instance,
}

fn unpack([x, z, dx, dz]: Pose, slot: u32) -> Instance {
    Instance {
        matrix: [
            -dz, 0., dx, 0., 0., 1., 0., 0., -dx, 0., -dz, 0., x, 0., z, 1.,
        ],
        color: [255, 255, 255, slot as u8],
    }
}

impl Stream {
    fn bindings(
        device: &gpu::Device,
        pipeline: &gpu::ComputePipeline,
        source: &gpu::Buffer,
        config: &gpu::Buffer,
        motion: bool,
    ) -> (gpu::Buffer, gpu::BindGroup) {
        let poses = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("planar poses"),
            usage: Usage::STORAGE | Usage::COPY_DST,
            // The tail holds previous X/Z. The largest packet occupies 16 B
            // per pose. This binding remains smaller than the instance source.
            size: source.size() / STRIDE * if motion { 24 } else { 16 },
            mapped_at_creation: false,
        });
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("planar instance expansion"),
            layout: &pipeline.get_bind_group_layout(0),
            entries: &std::array::from_fn::<_, 3, _>(|i| gpu::BindGroupEntry {
                binding: i as u32,
                resource: [&poses, source, config][i].as_entire_binding(),
            }),
        });
        (poses, group)
    }

    fn new(
        device: &gpu::Device,
        pipeline: &gpu::ComputePipeline,
        source: &gpu::Buffer,
        motion: bool,
    ) -> Self {
        let config = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("planar count and material"),
            usage: Usage::UNIFORM | Usage::COPY_DST,
            size: 8,
            mapped_at_creation: false,
        });
        let (poses, group) = Self::bindings(device, pipeline, source, &config, motion);
        Self {
            flow: None,
            poses,
            config,
            group,
            dirty: false,
            params: [0; 2],
            packet: Vec::new(),
            parallel: parallel::Scratch::default(),
            records: Vec::new(),
            history: Vec::new(),
            expanded: OnceLock::new(),
            first: unpack([0.; 4], 0),
        }
    }

    fn slot(&self) -> u32 {
        self.params[1] & 255
    }

    pub(super) fn len(&self) -> usize {
        self.flow
            .as_deref()
            .map_or(self.records.len(), autonomous::Flow::len)
    }

    pub(super) fn first(&self) -> &Instance {
        &self.first
    }

    pub(super) fn snapshot(&self) -> &[Instance] {
        self.expanded.get_or_init(|| {
            if let Some(flow) = &self.flow {
                return (0..flow.len()).map(|i| flow.instance(i)).collect();
            }
            self.records
                .iter()
                .map(|p| unpack(*p, self.slot()))
                .collect()
        })
    }

    pub(super) fn pending(&self) -> bool {
        self.dirty
    }
}

impl DrivenRenderer {
    pub(crate) fn supports_planar(&self, device: &gpu::Device, count: usize) -> bool {
        // Use the same conservative capability gate as instance culling,
        // including the masked path on Simulator. Direct still consumes
        // the expanded vertex stream even when GPU visibility is disabled.
        self.compute.is_some() && compute::fits(&device.limits(), count.max(1) as u64)
    }

    // A motion batch can advance with no payload. Query before encoding
    // the draw, which consumes the pending prediction exactly once.
    pub(crate) fn planar_prediction_pending(&self, id: u32) -> bool {
        self.batches
            .iter()
            .find(|batch| batch.key == Key::External(id))
            .and_then(|batch| batch.planar.as_deref())
            .is_some_and(|s| s.dirty && s.params[1] >> 8 == PREDICT)
    }

    pub(crate) fn sync_planar(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        poses: &[Pose],
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.sync_planar_inner(device, queue, id, Update::Full(poses), slot)
    }

    pub(crate) fn sync_planar_delta(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        poses: &[Pose],
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.sync_planar_inner(device, queue, id, Update::Delta(poses), slot)
    }

    pub(crate) fn sync_planar_delta_owned(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        poses: &mut Vec<Pose>,
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.sync_planar_inner(device, queue, id, Update::Owned(poses), slot)
    }

    pub(crate) fn sync_planar_full_owned(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        poses: &mut Vec<Pose>,
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.sync_planar_inner(device, queue, id, Update::FullOwned(poses), slot)
    }

    pub(crate) fn sync_planar_motion_owned(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        poses: &mut Vec<Pose>,
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.sync_planar_inner(device, queue, id, Update::Motion(poses), slot)
    }

    pub(crate) fn sync_planar_parallel_owned(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        poses: &mut Vec<Pose>,
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.sync_planar_inner(device, queue, id, Update::Parallel(poses), slot)
    }

    fn sync_planar_inner(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        update: Update<'_>,
        slot: u32,
    ) -> Result<SyncStats, String> {
        let poses: &[Pose] = match &update {
            Update::Full(p) | Update::Delta(p) => p,
            Update::Owned(p) | Update::FullOwned(p) | Update::Motion(p) | Update::Parallel(p) => p,
        };
        if slot >= crate::lighting::MAX_MATERIALS as u32 {
            return Err("Invalid planar material slot".into());
        }
        if poses.is_empty() {
            return self.sync_key(device, queue, Key::External(id), &[], None);
        }
        if !self.supports_planar(device, poses.len()) {
            return Err("Planar stream exceeds device compute limits".into());
        }
        let batch = self
            .batches
            .iter_mut()
            .find(|b| b.key == Key::External(id))
            .ok_or("upload this geometry before syncing instances")?;
        let bytes = bytemuck::cast_slice::<Pose, u8>(poses);
        let moved = batch
            .planar
            .as_ref()
            .is_none_or(|s| bytemuck::cast_slice::<Pose, u8>(&s.records) != bytes);
        let n = poses.len();
        let resized = n != batch.count();
        // Autonomous streams have a different layout and no CPU pose mirror.
        // A producer taking ownership starts with a self-contained full upload.
        let allocate = batch.needs_allocation(n as u64 * STRIDE, true)
            || batch.planar.as_ref().is_some_and(|s| s.flow.is_some());
        // Validate before changing any GPU state or taking ownership. Only
        // scratch words can be changed on failure. Edits apply to the last
        // expanded source, never to a still pending packet.
        let mode = match batch.planar.as_deref_mut() {
            Some(s) if !moved && (!s.dirty || s.params[1] >> 8 == COLOR) => COLOR,
            Some(s)
                if moved
                    && !matches!(update, Update::Full(_) | Update::FullOwned(_))
                    && !s.dirty
                    && !allocate
                    && !resized
                    && s.slot() == slot
                    && n <= (i32::MAX as usize) / 4 =>
            {
                if matches!(update, Update::Motion(_)) {
                    if s.history.is_empty() {
                        if !valid(bytemuck::cast_slice(poses)) {
                            return Err(INVALID.into());
                        }
                        SEED
                    } else {
                        encode_motion(&s.history, &s.records, poses, &mut s.packet)?
                    }
                } else if matches!(update, Update::Parallel(_)) {
                    parallel::encode(&s.records, poses, &mut s.packet, &mut s.parallel)?
                } else {
                    encode_edits(&s.records, poses, &mut s.packet)?
                }
            }
            _ => {
                if moved && !valid(bytemuck::cast_slice(poses)) {
                    return Err(INVALID.into());
                }
                FULL
            }
        };
        if allocate {
            batch.allocate(device, poses.len(), true);
            batch.planar = None;
        }
        let data = batch.data.as_ref().unwrap();
        if batch.output.take().is_some() || resized {
            self.workload.take();
        }
        if resized && let Some(lists) = &data.lists {
            lists.configure(
                queue,
                batch.bounds,
                poses.len() as u32,
                batch.index_counts(),
            );
        }
        let stream = batch.planar.get_or_insert_with(|| {
            let pipeline = self.planar_pipeline.get_or_insert_with(|| {
                let module = device.create_shader_module(gpu::include_wgsl!("planar.wgsl"));
                device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
                    label: Some("expand planar poses"),
                    module: &module,
                    layout: None,
                    entry_point: Some("expand"),
                    compilation_options: Default::default(),
                    cache: None,
                })
            });
            Box::new(Stream::new(
                device,
                pipeline,
                &data.source,
                matches!(update, Update::Motion(_)),
            ))
        });
        // Allocate the history tail only for streams that use prediction.
        // SEED depends solely on the expanded instances, so replacing the
        // packet allocation here needs neither a copy nor a second warmup.
        if mode == SEED && stream.poses.size() < 24 * n as u64 {
            (stream.poses, stream.group) = Stream::bindings(
                device,
                self.planar_pipeline.as_ref().unwrap(),
                &data.source,
                &stream.config,
                true,
            );
        }
        let mut stats = SyncStats {
            scanned: n,
            allocations: usize::from(allocate),
            ..Default::default()
        };
        if moved || stream.slot() != slot {
            let reuse_full = !moved && stream.dirty && stream.params[1] >> 8 == FULL;
            let mut count = poses.len();
            let payload = match mode {
                SPARSE => {
                    count = stream.packet.len() / 5;
                    bytemuck::cast_slice(&stream.packet)
                }
                AXIS | CORRECT | parallel::PACKED => bytemuck::cast_slice(&stream.packet),
                COLOR | PREDICT => &[][..],
                _ if reuse_full => &[][..],
                _ => bytes,
            };
            let params = [count as u32, slot | (mode << 8)];
            if stream.params != params {
                queue.write_buffer(&stream.config, 0, bytemuck::cast_slice(&params));
                stream.params = params;
            }
            if !payload.is_empty() {
                stats.write(queue, &stream.poses, 0, payload);
            }
            // A second pending update becomes a self-contained FULL packet.
            // Invalidate history even on a pending material-only replacement.
            if matches!(mode, SEED | CORRECT | PREDICT) {
                std::mem::swap(&mut stream.records, &mut stream.history);
            } else if mode != COLOR {
                stream.history.clear();
            }
            stream.dirty = true;
        }
        if moved {
            batch.visible_for = None;
            self.grouped.dirty |= resized || n == 1;
        }
        if stream.dirty {
            stream.first = unpack(poses[0], slot);
            stream.expanded.take();
        }
        match update {
            Update::Owned(staging)
            | Update::FullOwned(staging)
            | Update::Motion(staging)
            | Update::Parallel(staging)
                if moved =>
            {
                // Return the previous rows intact. Producers with stable
                // counts can refill their existing disjoint slices in place.
                std::mem::swap(staging, &mut stream.records);
            }
            Update::Full(rows) | Update::Delta(rows) if moved => {
                stream.records.clear();
                stream.records.extend_from_slice(rows);
            }
            _ => {}
        }
        batch.previous.clear();
        self.uploads.instances.add(stats);
        Ok(stats)
    }

    pub(super) fn expand_planar(&mut self, encoder: &mut gpu::CommandEncoder) {
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("planar instance streams"),
            ..Default::default()
        });
        let mut previous_flow = None;
        for stream in self
            .batches
            .iter_mut()
            .filter_map(|b| b.planar.as_mut())
            .filter(|s| s.dirty)
        {
            let flow = stream.flow.is_some();
            if previous_flow != Some(flow) {
                let pipeline = if flow {
                    &self.flow_pipeline
                } else {
                    &self.planar_pipeline
                };
                pass.set_pipeline(pipeline.as_ref().unwrap());
                previous_flow = Some(flow);
            }
            pass.set_bind_group(0, &stream.group, &[]);
            pass.dispatch_workgroups(stream.params[0].div_ceil(64), 1, 1);
            self.graph.planar_dispatches += 1;
            stream.dirty = false;
        }
    }
}

#[cfg(test)]
#[test]
fn packet_cost_and_finite_checks() {
    let prev = [[1., 2., 0., 1.]; 100];
    let mut next = prev;
    let mut packed = Vec::new();
    next[1][0] = -0.;
    assert_eq!(encode_edits(&prev, &next, &mut packed), Ok(SPARSE));
    assert_eq!(packed.len(), 5);
    next[1][2] = f32::NEG_INFINITY;
    assert!(encode_edits(&prev, &next, &mut packed).is_err());
    next.fill([1., 3., 0., 1.]);
    assert_eq!(encode_edits(&prev, &next, &mut packed), Ok(AXIS));
    assert_eq!(packed.len(), 100);
    assert!(
        packed
            .iter()
            .all(|word| word == &(1 << 30 | 2f32.to_bits() ^ 3f32.to_bits()))
    );
    next[1][2] = f32::NAN;
    assert!(encode_edits(&prev, &next, &mut packed).is_err());
    next.fill([2., 3., 0., 1.]);
    assert_eq!(encode_edits(&prev, &next, &mut packed), Ok(FULL));
    // The last record still needs validation after the threshold fallback.
    next[99][0] = f32::INFINITY;
    assert!(encode_edits(&prev, &next, &mut packed).is_err());
}

#[cfg(test)]
#[test]
fn motion_corrects_residuals_and_reseeds() {
    let base = [[4., -4., 0., 1.]; 10];
    let last = [[4.25, -4.25, 0., 1.]; 10];
    let mut next = [[4.5, -4.5, 0., 1.]; 10];
    let mut packet = Vec::new();
    assert_eq!(encode_motion(&base, &last, &next, &mut packet), Ok(PREDICT));
    next[0][0] = f32::from_bits(4.5f32.to_bits() - 1);
    next[0][1] = f32::from_bits((-4.5f32).to_bits() + 1);
    next[1][0] = -0.;
    next[2][2] = -0.;
    assert_eq!(encode_motion(&base, &last, &next, &mut packet), Ok(CORRECT));
    assert_eq!(packet[0], 0x338);
    assert_eq!(packet[1], 0x2555);
    assert_eq!(packet.len(), 4 + 2 * 4);
    next.fill([0., 0., 1., 0.]);
    assert_eq!(encode_motion(&base, &last, &next, &mut packet), Ok(SEED));
    next[9][3] = f32::NAN;
    assert!(encode_motion(&base, &last, &next, &mut packet).is_err());
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
#[ignore = "requires compute and storage buffers"]
fn exact_gpu_records() -> Result<(), Box<dyn std::error::Error>> {
    use crate::{Mat4, Material, Mesh, Vertex};
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let mesh = Mesh {
        vertices: [[0., 0., 0.], [0., 1., 0.], [1., 0., 0.]]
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
    let mut renderer = DrivenRenderer::new(&device);
    renderer.upload_key(&device, &queue, Key::External(1), &mesh, &mesh)?;
    let mut poses: Vec<Pose> = (0..100_003)
        .map(|i| {
            let [dx, dz] = [[0., -1.], [1., 0.], [0.6, -0.8], [-0.6, 0.8]][i % 4];
            [i as f32 * 0.25, -(i as f32), dx, dz]
        })
        .collect();
    // Only the test allocation requests COPY_SRC. The production vertex
    // stream stays GPU-local and incurs no readback traffic.
    let buffer = |usage| {
        device.create_buffer(&gpu::BufferDescriptor {
            label: None,
            size: poses.len() as u64 * STRIDE,
            mapped_at_creation: false,
            usage,
        })
    };
    let source = buffer(Usage::VERTEX | Usage::STORAGE | Usage::COPY_SRC | Usage::COPY_DST);
    renderer.batches[0].data = Some(super::Allocation {
        source: source.clone(),
        lists: None,
    });
    let readback = buffer(Usage::MAP_READ | Usage::COPY_DST);
    let check = |renderer: &mut DrivenRenderer,
                 poses: &[Pose],
                 slot: u32|
     -> Result<(), Box<dyn std::error::Error>> {
        let mut encoder = device.create_command_encoder(&Default::default());
        renderer.expand_planar(&mut encoder);
        encoder.copy_buffer_to_buffer(&source, 0, &readback, 0, source.size());
        queue.submit([encoder.finish()]);
        let (tx, rx) = std::sync::mpsc::channel();
        readback
            .slice(..)
            .map_async(gpu::MapMode::Read, move |s| tx.send(s).unwrap());
        device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let data = readback.slice(..).get_mapped_range()?;
        let instances = bytemuck::cast_slice::<u8, Instance>(&data);
        assert_eq!(instances.len(), poses.len());
        for (i, (&pose, row)) in poses.iter().zip(instances).enumerate() {
            assert_eq!(
                bytemuck::bytes_of(&unpack(pose, slot)),
                bytemuck::bytes_of(row),
                "GPU record {i}"
            );
        }
        drop(data);
        readback.unmap();
        Ok(())
    };
    let n = poses.len();
    renderer.sync_planar(&device, &queue, 1, &poses, 173)?;
    check(&mut renderer, &poses, 173)?;
    let edit = |r: &mut DrivenRenderer, poses: &[Pose], slot| {
        r.sync_planar_delta(&device, &queue, 1, poses, slot)
            .map(|s| s.bytes)
    };

    // The first eight records stay put. Alternate X/Z edits and exercise
    // escapes for changing signs, turns, diagonal movement and negative zero.
    for (i, pose) in poses.iter_mut().enumerate().skip(8) {
        pose[i % 2] += 0.125;
    }
    poses[1][0] = -0.25;
    poses[2][2] = 0.5;
    poses[3][0] += 1.;
    poses[3][1] += 1.;
    poses[4][2] = -0.0;
    assert_eq!(edit(&mut renderer, &poses, 173)?, 4 * n + 4 * 16);
    assert_eq!(edit(&mut renderer, &poses, 173)?, 0);
    check(&mut renderer, &poses, 173)?;
    assert_eq!(edit(&mut renderer, &poses, 7)?, 0);
    check(&mut renderer, &poses, 7)?;

    poses[n - 1] = [3., 4., -1., -0.];
    assert_eq!(edit(&mut renderer, &poses, 7)?, 20);
    check(&mut renderer, &poses, 7)?;
    poses[0][0] = 28.;
    assert_eq!(edit(&mut renderer, &poses, 7)?, 20);
    // A second edit before expansion must also carry the first edit.
    poses[1][1] = -11.;
    assert_eq!(edit(&mut renderer, &poses, 7)?, 16 * n);
    check(&mut renderer, &poses, 7)?;

    for p in &mut poses {
        p[0] += 1.;
        p[1] += 1.;
    }
    assert_eq!(edit(&mut renderer, &poses, 7)?, 16 * n);
    check(&mut renderer, &poses, 7)?;
    poses[17][2] = 0.;
    poses[17][3] = -1.;
    assert_eq!(edit(&mut renderer, &poses, 7)?, 20);
    assert_eq!(edit(&mut renderer, &poses, 8)?, 16 * n);
    check(&mut renderer, &poses, 8)?;

    let mut staging = poses.clone();
    staging[n - 1][0] = f32::INFINITY;
    assert!(
        renderer
            .sync_planar_delta_owned(&device, &queue, 1, &mut staging, 7)
            .is_err()
    );
    assert_eq!(staging[n - 1][0], f32::INFINITY);
    assert!(!renderer.batches[0].planar.as_ref().unwrap().dirty);
    staging[n - 1][0] = 10.;
    poses[n - 1] = staging[n - 1];
    let allocation = staging.as_ptr();
    assert_eq!(
        renderer
            .sync_planar_delta_owned(&device, &queue, 1, &mut staging, 8)?
            .bytes,
        20
    );
    assert_eq!(staging.len(), n);
    assert_eq!(
        renderer.batches[0]
            .planar
            .as_ref()
            .unwrap()
            .records
            .as_ptr(),
        allocation
    );
    check(&mut renderer, &poses, 8)?;
    for pose in &mut poses {
        pose[1] += 0.1;
    }
    staging.copy_from_slice(&poses);
    renderer.sync_planar_delta_owned(&device, &queue, 1, &mut staging, 8)?;
    assert_eq!(staging.as_ptr(), allocation);
    check(&mut renderer, &poses, 8)?;

    // A cold motion stream needs two samples. The next two GPU dispatches
    // must advance without any pose upload, including after a frozen draw.
    renderer.batches[0].planar = None;
    let motion = |r: &mut DrivenRenderer, poses: &[Pose], slot| {
        r.sync_planar_motion_owned(&device, &queue, 1, &mut poses.to_vec(), slot)
            .map(|s| s.bytes)
    };
    for step in 0..4 {
        poses.fill([4. + step as f32 * 0.25, -4. - step as f32 * 0.25, 0., 1.]);
        assert_eq!(
            motion(&mut renderer, &poses, 8)?,
            if step < 2 { 16 * n } else { 0 }
        );
        assert!(renderer.batches[0].planar.as_ref().unwrap().pending());
        assert_eq!(renderer.planar_prediction_pending(1), step >= 2);
        assert!(!renderer.planar_prediction_pending(2));
        check(&mut renderer, &poses, 8)?;
        assert_eq!(motion(&mut renderer, &poses, 8)?, 0);
        assert!(!renderer.batches[0].planar.as_ref().unwrap().pending());
        assert!(!renderer.planar_prediction_pending(1));
        check(&mut renderer, &poses, 8)?;
    }
    // Exercise all nine small corrections, adjacent escapes, sign changes,
    // the trailing partial group and recovery from a rejected update.
    for (i, pose) in poses.iter_mut().enumerate() {
        pose[0] = f32::from_bits(5f32.to_bits() - 1 + (i % 3) as u32);
        pose[1] = f32::from_bits((-5f32).to_bits() - 1 + (i / 3 % 3) as u32);
    }
    poses[0][0] = -0.;
    poses[1][1] = 11.;
    poses[2][2] = -0.;
    poses[n - 1] = [1., 2., 0., f32::INFINITY];
    assert!(motion(&mut renderer, &poses, 8).is_err());
    poses[n - 1][3] = -1.;
    assert_eq!(
        motion(&mut renderer, &poses, 8)?,
        n.div_ceil(3) * 4 + 4 * 16
    );
    check(&mut renderer, &poses, 8)?;

    // The final sync wins even if a correction is pending at a slot switch.
    poses[5][0] = -11.;
    motion(&mut renderer, &poses, 8)?;
    assert_eq!(motion(&mut renderer, &poses, 9)?, n * 16);
    check(&mut renderer, &poses, 9)?;
    for full in [false, true] {
        poses[0][1] -= 1.;
        if full {
            assert_eq!(
                renderer
                    .sync_planar_full_owned(&device, &queue, 1, &mut poses.clone(), 9)?
                    .bytes,
                n * 16
            );
        } else {
            assert_eq!(edit(&mut renderer, &poses, 9)?, 20);
        }
        check(&mut renderer, &poses, 9)?;
        poses[1][1] += 1.;
        assert_eq!(motion(&mut renderer, &poses, 9)?, 16 * n);
        check(&mut renderer, &poses, 9)?;
        poses[1][1] += 1.;
        assert_eq!(motion(&mut renderer, &poses, 9)?, 0);
        check(&mut renderer, &poses, 9)?;
    }
    Ok(())
}
