//! Independent fixed-step motion for decorative, non-interacting instances.
//! The CPU keeps the immutable seeds plus a clock, never a mutable pose array.
use super::{
    DrivenRenderer, Instance, Key, OnceLock, STRIDE, Stream, SyncStats, Usage, gpu, unpack,
};

const SCALE: f64 = 1024.;
type Seed = [u32; 6];

pub(super) struct Flow {
    seeds: Vec<Seed>,
    config: [u32; 8],
    tick: u32,
}

fn coordinate(value: f32) -> Result<i32, String> {
    if !(-16384. ..=16384.).contains(&value) {
        return Err("Flow coordinates must be finite and within +/-16384".into());
    }
    Ok((value as f64 * SCALE).round() as i32)
}

fn velocity(value: f64, span: i32) -> u32 {
    // Dividing a large velocity first can discard the entire wrapped step.
    // Reduce the exact scaled numerator by whole laps, retaining its sign
    // so half-unit steps round away from zero in both directions.
    let remainder = (value * SCALE) % (60. * f64::from(span));
    ((remainder / 60.).round() as i32).rem_euclid(span) as u32
}

impl Flow {
    fn new(rows: &[[f32; 4]], bounds: [f32; 4], slot: u32) -> Result<Self, String> {
        let [x, z, right, top] = bounds;
        let (x, z) = (coordinate(x)?, coordinate(z)?);
        let (width, depth) = (coordinate(right)? - x, coordinate(top)? - z);
        if width <= 0 || depth <= 0 {
            return Err("Flow bounds must have positive extent at 1/1024 resolution".into());
        }
        let mut seeds = Vec::with_capacity(rows.len());
        for &[px, pz, vx, vz] in rows {
            let (vx, vz) = (vx as f64, vz as f64);
            let speed = vx.hypot(vz);
            if !speed.is_finite() {
                return Err("Non-finite flow velocity".into());
            }
            let [dx, dz] = if speed == 0. {
                [0., -1.]
            } else {
                [(vx / speed) as f32, (vz / speed) as f32]
            };
            seeds.push([
                (coordinate(px)? - x).rem_euclid(width) as u32,
                (coordinate(pz)? - z).rem_euclid(depth) as u32,
                velocity(vx, width),
                velocity(vz, depth),
                dx.to_bits(),
                dz.to_bits(),
            ]);
        }
        let config = [
            rows.len() as u32,
            (slot << 24) | 0x00ff_ffff,
            0,
            1,
            x as u32,
            z as u32,
            width as u32,
            depth as u32,
        ];
        Ok(Self {
            seeds,
            config,
            tick: 0,
        })
    }

    pub(super) fn len(&self) -> usize {
        self.seeds.len()
    }

    // Evaluate only the first instance for draw ordering and grouped
    // visibility, or a full snapshot on explicit request.
    pub(super) fn instance(&self, i: usize) -> Instance {
        let seed = self.seeds[i];
        let axis = |a: usize| {
            let travel = self.tick as u64 * seed[2 + a] as u64 + seed[a] as u64;
            let value = self.config[4 + a] as i32 + (travel % self.config[6 + a] as u64) as i32;
            value as f32 / SCALE as f32
        };
        unpack(
            [
                axis(0),
                axis(1),
                f32::from_bits(seed[4]),
                f32::from_bits(seed[5]),
            ],
            self.config[1] >> 24,
        )
    }
}

impl DrivenRenderer {
    pub(crate) fn sync_planar_flow(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        rows: &[[f32; 4]],
        bounds: [f32; 4],
        slot: u32,
    ) -> Result<SyncStats, String> {
        let n = rows.len();
        if n == 0 || !self.supports_planar(device, n) {
            return Err("Flow requires a non-empty batch within device compute limits".into());
        }
        if slot >= crate::lighting::MAX_MATERIALS as u32 {
            return Err("Invalid planar material slot".into());
        }
        let batch = self
            .batches
            .iter_mut()
            .find(|b| b.key == Key::External(id))
            .ok_or("upload this geometry before syncing instances")?;
        let flow = Flow::new(rows, bounds, slot)?;
        let resized = n != batch.count();
        let allocate = batch.needs_allocation(n as u64 * STRIDE, true);
        if allocate {
            batch.allocate(device, n, true);
        }
        let data = batch.data.as_ref().unwrap();
        if batch.output.take().is_some() || resized {
            self.workload.take();
        }
        if resized && let Some(lists) = &data.lists {
            lists.configure(queue, batch.bounds, n as u32, batch.index_counts());
        }
        let pipeline = self.flow_pipeline.get_or_insert_with(|| {
            let module = device.create_shader_module(gpu::include_wgsl!("autonomous.wgsl"));
            device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
                label: Some("autonomous planar motion"),
                module: &module,
                layout: None,
                entry_point: Some("flow"),
                compilation_options: Default::default(),
                cache: None,
            })
        });
        let buffer = |label, usage, bytes: &[u8]| {
            let buffer = device.create_buffer(&gpu::BufferDescriptor {
                label: Some(label),
                usage: usage | Usage::COPY_DST,
                size: bytes.len() as u64,
                mapped_at_creation: false,
            });
            queue.write_buffer(&buffer, 0, bytes);
            buffer
        };
        let poses = buffer(
            "flow seeds",
            Usage::STORAGE,
            bytemuck::cast_slice(&flow.seeds),
        );
        let config = buffer(
            "flow clock",
            Usage::UNIFORM,
            bytemuck::cast_slice(&flow.config),
        );
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("autonomous planar motion"),
            layout: &pipeline.get_bind_group_layout(0),
            entries: &std::array::from_fn::<_, 3, _>(|i| gpu::BindGroupEntry {
                binding: i as u32,
                resource: [&poses, &data.source, &config][i].as_entire_binding(),
            }),
        });
        batch.planar = Some(Box::new(Stream {
            poses,
            config,
            group,
            dirty: true,
            params: [n as u32, slot],
            packet: Vec::new(),
            parallel: Default::default(),
            records: Vec::new(),
            history: Vec::new(),
            expanded: OnceLock::new(),
            first: flow.instance(0),
            flow: Some(Box::new(flow)),
        }));
        batch.previous.clear();
        batch.visible_for = None;
        self.grouped.dirty |= resized || n == 1;
        let stats = SyncStats {
            bytes: size_of::<Seed>() * n,
            writes: 1,
            allocations: usize::from(allocate),
            scanned: n,
            sparse: 0,
        };
        self.uploads.instances.add(stats);
        Ok(stats)
    }

    pub(crate) fn step_planar_flow(
        &mut self,
        queue: &gpu::Queue,
        id: u32,
        steps: u32,
        seek: bool,
    ) -> Result<SyncStats, String> {
        let batch = self
            .batches
            .iter_mut()
            .find(|b| b.key == Key::External(id))
            .ok_or("Unknown flow batch")?;
        let stream = batch
            .planar
            .as_deref_mut()
            .ok_or("Expected an autonomous flow")?;
        let flow = stream
            .flow
            .as_deref_mut()
            .ok_or("Expected an autonomous flow")?;
        let tick = if seek {
            steps
        } else {
            flow.tick.checked_add(steps).ok_or("Flow clock overflow")?
        };
        if tick == flow.tick {
            return Ok(SyncStats::default());
        }
        // Absolute clocks from script hosts normally move forward by one.
        // Reuse the same uniform as advance(1), including across repeated
        // seeks. A backward seek must start from the immutable seeds.
        let reset = tick < flow.tick || (stream.dirty && flow.config[3] != 0);
        let delta = if reset {
            tick
        } else {
            let pending = if stream.dirty { flow.config[2] } else { 0 };
            pending + (tick - flow.tick)
        };
        let clock = [delta, u32::from(reset)];
        if flow.config[2..4] != clock {
            queue.write_buffer(&stream.config, 8, bytemuck::cast_slice(&clock));
            flow.config[2..4].copy_from_slice(&clock);
        }
        flow.tick = tick;
        stream.dirty = true;
        stream.expanded.take();
        // Transparent draws use the first instance's depth at any batch size.
        stream.first = flow.instance(0);
        if flow.len() == 1 {
            self.grouped.dirty = true;
        }
        batch.visible_for = None;
        Ok(SyncStats::default())
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[path = "autonomous_check.rs"]
mod tests;
