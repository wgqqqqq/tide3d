//! Compact transforms for upright instances. A resident storage buffer feeds
//! the same vertex, culling and shadow paths as ordinary CPU-authored batches.
use super::{DrivenRenderer, Instance, Key, OnceLock, STRIDE, SyncStats, Usage, compute, gpu};

type Pose = [f32; 4];

// Packed into the high bits of the existing count/slot uniform, see planar.wgsl.
const FULL: u32 = 0;
const AXIS: u32 = 1;
const SPARSE: u32 = 2;
const COLOR: u32 = 3;

enum Update<'a> {
    Full(&'a [Pose]),
    Delta(&'a [Pose]),
    Owned(&'a mut Vec<Pose>),
}

fn valid(raw: &[u32; 4]) -> bool {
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
                if !after[i + 1..].iter().all(valid) {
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

pub(super) struct Stream {
    poses: gpu::Buffer,
    config: gpu::Buffer,
    group: gpu::BindGroup,
    dirty: bool,
    params: [u32; 2],
    packet: Vec<u32>,
    // Keep a compressed mirror for duplicate detection and opt-in CPU reads.
    records: Vec<Pose>,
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
    fn new(device: &gpu::Device, pipeline: &gpu::ComputePipeline, source: &gpu::Buffer) -> Self {
        let poses = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("planar poses"),
            usage: Usage::STORAGE | Usage::COPY_DST,
            size: source.size() / STRIDE * size_of::<Pose>() as u64,
            mapped_at_creation: false,
        });
        let config = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("planar count and material"),
            usage: Usage::UNIFORM | Usage::COPY_DST,
            size: 8,
            mapped_at_creation: false,
        });
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("planar instance expansion"),
            layout: &pipeline.get_bind_group_layout(0),
            entries: &std::array::from_fn::<_, 3, _>(|i| gpu::BindGroupEntry {
                binding: i as u32,
                resource: [&poses, source, &config][i].as_entire_binding(),
            }),
        });
        Self {
            poses,
            config,
            group,
            dirty: false,
            params: [0; 2],
            packet: Vec::new(),
            records: Vec::new(),
            expanded: OnceLock::new(),
            first: unpack([0.; 4], 0),
        }
    }

    fn slot(&self) -> u32 {
        self.params[1] & 255
    }

    pub(super) fn len(&self) -> usize {
        self.records.len()
    }

    pub(super) fn first(&self) -> &Instance {
        &self.first
    }

    pub(super) fn snapshot(&self) -> &[Instance] {
        self.expanded.get_or_init(|| {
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
            Update::Owned(p) => p,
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
        let allocate = batch.needs_allocation(n as u64 * STRIDE, true);
        // Validate before changing any GPU state or taking ownership. Only
        // scratch words can be changed on failure. Edits apply to the last
        // expanded source, never to a still pending packet.
        let mode = match batch.planar.as_deref_mut() {
            Some(s) if !moved && (!s.dirty || s.params[1] >> 8 == COLOR) => COLOR,
            Some(s)
                if moved
                    && !matches!(update, Update::Full(_))
                    && !s.dirty
                    && !allocate
                    && !resized
                    && s.slot() == slot
                    && n <= (i32::MAX as usize) / 4 =>
            {
                encode_edits(&s.records, poses, &mut s.packet)?
            }
            _ => {
                if moved && !bytemuck::cast_slice(poses).iter().all(valid) {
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
        if resized {
            self.workload.take();
            if let Some(lists) = &data.lists {
                lists.configure(
                    queue,
                    batch.bounds,
                    poses.len() as u32,
                    batch.index_counts(),
                );
            }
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
            Box::new(Stream::new(device, pipeline, &data.source))
        });
        let mut uploaded = 0;
        if moved || stream.slot() != slot {
            let reuse_full = !moved && stream.dirty && stream.params[1] >> 8 == FULL;
            let mut count = poses.len();
            let payload = match mode {
                SPARSE => {
                    count = stream.packet.len() / 5;
                    bytemuck::cast_slice(&stream.packet)
                }
                AXIS => bytemuck::cast_slice(&stream.packet),
                COLOR => &[][..],
                _ if reuse_full => &[][..],
                _ => bytes,
            };
            let params = [count as u32, slot | (mode << 8)];
            if stream.params != params {
                queue.write_buffer(&stream.config, 0, bytemuck::cast_slice(&params));
                stream.params = params;
            }
            if !payload.is_empty() {
                queue.write_buffer(&stream.poses, 0, payload);
                uploaded = payload.len();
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
            Update::Owned(staging) if moved => {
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
        Ok(SyncStats {
            bytes: uploaded,
            scanned: n,
            sparse: 0,
        })
    }

    pub(super) fn expand_planar(&mut self, encoder: &mut gpu::CommandEncoder) {
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("planar instance streams"),
            ..Default::default()
        });
        pass.set_pipeline(self.planar_pipeline.as_ref().unwrap());
        for stream in self
            .batches
            .iter_mut()
            .filter_map(|b| b.planar.as_mut())
            .filter(|s| s.dirty)
        {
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
    Ok(())
}
