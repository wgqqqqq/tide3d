//! A persistent table for scenes split across many independent single-mesh
//! batches. Keep its cache separate from the per-batch scans and ID lists.
use super::{
    Batch, CullView, Raster, Usage,
    compute::{self, COMMAND, LANES},
    gpu,
    occlusion::HiZ,
};
use gpu::util::DeviceExt;
use std::ops::Range;

const MIN_BATCHES: usize = 16;

#[repr(C)]
#[derive(Clone, Copy, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
struct Single {
    model: [f32; 16],
    center: [f32; 3],
    indices: u32,
    extent: [f32; 3],
    // The first row also records the active length for the partial workgroup.
    count: u32,
}

fn eligible(
    limits: &gpu::Limits,
    sizes: impl Iterator<Item = (usize, usize)>,
    minimum: usize,
) -> Option<usize> {
    let mut count = 0;
    for (instances, meshes) in sizes {
        match (instances, meshes) {
            (0, _) => continue,
            (1, 1) => count += 1,
            _ => return None,
        }
    }
    let cap = limits
        .max_buffer_size
        .min(limits.max_storage_buffer_binding_size);
    (count >= minimum
        && count as u64 <= cap / size_of::<Single>() as u64
        && compute::fits(limits, count as u64))
    .then_some(count)
}

// Only inspect the table after edits. The common camera-only path never
// copies, compares or writes a row. Shrinking always updates the count in row 0.
fn update(
    rows: &mut Vec<Single>,
    count: usize,
    source: impl Iterator<Item = Single>,
) -> Range<usize> {
    let mut span = count..count;
    for (i, mut row) in source.enumerate() {
        if i == 0 {
            row.count = count as u32;
        }
        if rows.get(i) == Some(&row) {
            continue;
        }
        if i == rows.len() {
            rows.push(row);
        } else {
            rows[i] = row;
        }
        span.start = span.start.min(i);
        span.end = i + 1;
    }
    rows.truncate(count);
    span
}

#[derive(Default)]
pub(super) struct Grouped {
    pub enabled: bool,
    pub occlusion: bool,
    pub clustered: bool,
    pub dirty: bool,
    pub active: bool,
    pub uploaded: usize,
    pub visible_for: Option<CullView>,
    rows: Vec<Single>,
    commands: Option<Commands>,
}

impl Grouped {
    pub fn prepare(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        raster: &Raster,
        batches: &[Batch],
    ) {
        if !self.enabled && !self.occlusion && !self.clustered {
            return;
        }
        if self.dirty {
            self.dirty = false;
            // Equal bounds can still hide different geometry. Rebuild depth
            // on geometry replacement even if every grouped row matches.
            if let Some(commands) = &mut self.commands {
                commands.select = true;
                if commands.hiz.is_some() {
                    self.visible_for = None;
                }
            }
            let sizes = batches.iter().map(|b| (b.previous.len(), b.meshes.len()));
            let Some(count) = eligible(
                &device.limits(),
                sizes,
                if self.clustered { 1 } else { MIN_BATCHES },
            ) else {
                self.rows.clear();
                self.visible_for = None;
                return;
            };
            let source = batches
                .iter()
                .filter(|b| !b.previous.is_empty())
                .map(|b| Single {
                    model: b.previous[0].matrix,
                    center: b.bounds.center,
                    indices: b.meshes[0].count,
                    extent: b.bounds.half,
                    count: 0,
                });
            let mut span = update(&mut self.rows, count, source);
            if self.commands.as_ref().is_none_or(|c| c.capacity < count) {
                let rounded = count.next_power_of_two();
                let limits = device.limits();
                let cap = limits
                    .max_buffer_size
                    .min(limits.max_storage_buffer_binding_size);
                let capacity = if rounded as u64 <= cap / size_of::<Single>() as u64 {
                    rounded
                } else {
                    count
                };
                self.commands = Some(Commands::new(device, raster, capacity));
                span = 0..count;
            }
            if !span.is_empty() {
                let offset = (span.start * size_of::<Single>()) as u64;
                let payload = bytemuck::cast_slice(&self.rows[span]);
                queue.write_buffer(&self.commands.as_ref().unwrap().table, offset, payload);
                self.uploaded = payload.len();
                self.visible_for = None;
            }
        }
        self.active = !self.rows.is_empty();
    }

    pub fn prepare_depth(
        &mut self,
        device: &gpu::Device,
        raster: &Raster,
        batches: &[Batch],
        size: (u32, u32),
    ) -> bool {
        let commands = self.commands.as_mut().unwrap();
        if commands
            .hiz
            .as_ref()
            .is_none_or(|depth| !depth.matches(raster))
        {
            commands.hiz = Some(HiZ::new(device, raster, &commands.layout, size));
            commands.select = true;
        }
        let depth = commands.hiz.as_mut().unwrap();
        if commands.select {
            depth.select(batches);
            commands.select = false;
        }
        depth.has_casters()
    }

    pub fn depth(&self) -> &HiZ {
        self.commands.as_ref().unwrap().hiz.as_ref().unwrap()
    }

    pub fn encode(
        &mut self,
        encoder: &mut gpu::CommandEncoder,
        raster: &Raster,
        view: Option<CullView>,
        occlusion: bool,
    ) -> usize {
        let commands = self.commands.as_ref().unwrap();
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("Grouped visibility"),
            timestamp_writes: None,
        });
        if occlusion {
            pass.set_pipeline(&self.depth().visibility);
            pass.set_bind_group(2, &self.depth().sampled, &[]);
        } else {
            pass.set_pipeline(&commands.pipeline);
        }
        pass.set_bind_group(0, &raster.view_group, &[]);
        pass.set_bind_group(1, &commands.group, &[]);
        pass.dispatch_workgroups((self.rows.len() as u32).div_ceil(LANES), 1, 1);
        self.visible_for = view;
        self.rows.len()
    }

    pub fn current(&self) -> Option<&Commands> {
        self.commands.as_ref().filter(|_| self.active)
    }
}

pub(super) struct Commands {
    capacity: usize,
    select: bool,
    hiz: Option<HiZ>,
    layout: gpu::BindGroupLayout,
    pub(super) table: gpu::Buffer,
    pub(super) args: gpu::Buffer,
    zero: gpu::Buffer,
    group: gpu::BindGroup,
    pipeline: gpu::ComputePipeline,
}

impl Commands {
    fn new(device: &gpu::Device, raster: &Raster, capacity: usize) -> Self {
        let buffer = |label, stride, usage| {
            device.create_buffer(&gpu::BufferDescriptor {
                label: Some(label),
                size: capacity as u64 * stride,
                usage: Usage::STORAGE | usage,
                mapped_at_creation: false,
            })
        };
        let table = buffer(
            "Grouped bounds",
            size_of::<Single>() as u64,
            Usage::COPY_DST,
        );
        let args = buffer(
            "Grouped commands",
            COMMAND,
            Usage::INDIRECT | Usage::COPY_SRC,
        );
        let zero = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("Instance zero"),
            contents: &[0; 4],
            usage: Usage::VERTEX,
        });
        let binding = |binding, read_only| gpu::BindGroupLayoutEntry {
            binding,
            visibility: gpu::ShaderStages::COMPUTE,
            ty: gpu::BindingType::Buffer {
                ty: gpu::BufferBindingType::Storage { read_only },
                has_dynamic_offset: false,
                min_binding_size: None,
            },
            count: None,
        };
        let layout = device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
            label: Some("Grouped visibility"),
            entries: &[binding(1, true), binding(2, false)],
        });
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("Grouped visibility"),
            layout: &layout,
            entries: &[
                gpu::BindGroupEntry {
                    binding: 1,
                    resource: table.as_entire_binding(),
                },
                gpu::BindGroupEntry {
                    binding: 2,
                    resource: args.as_entire_binding(),
                },
            ],
        });
        let pipeline_layout = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
            label: Some("Grouped visibility"),
            bind_group_layouts: &[Some(&raster.view_layout), Some(&layout)],
            ..Default::default()
        });
        let pipeline = device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
            label: Some("Grouped visibility"),
            layout: Some(&pipeline_layout),
            module: &raster.shader,
            entry_point: Some("grouped"),
            compilation_options: Default::default(),
            cache: None,
        });
        Self {
            capacity,
            select: true,
            hiz: None,
            layout,
            table,
            args,
            zero,
            group,
            pipeline,
        }
    }

    pub fn bind(&self, pass: &mut gpu::RenderPass<'_>) {
        pass.set_vertex_buffer(1, self.zero.slice(..));
    }

    pub fn draw(&self, pass: &mut gpu::RenderPass<'_>, index: usize) {
        pass.draw_indexed_indirect(&self.args, index as u64 * COMMAND);
    }

    pub fn copy_indices(&self, encoder: &mut gpu::CommandEncoder, dst: &gpu::Buffer, count: usize) {
        for i in 0..count as u64 {
            encoder.copy_buffer_to_buffer(&self.args, i * COMMAND, dst, i * 4, 4);
        }
    }

    pub fn copy_counts(&self, encoder: &mut gpu::CommandEncoder, dst: &gpu::Buffer, count: usize) {
        // instance_count and first_index (always zero) are adjacent. They
        // already match the diagnostic format [high_count, low_count].
        for i in 0..count as u64 {
            encoder.copy_buffer_to_buffer(&self.args, i * COMMAND + 4, dst, i * 8, 8);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn require_a_full_set_of_single_mesh_batches_within_limits() {
        fn eligible(
            limits: &gpu::Limits,
            sizes: impl Iterator<Item = (usize, usize)>,
        ) -> Option<usize> {
            super::eligible(limits, sizes, MIN_BATCHES)
        }
        assert_eq!(size_of::<Single>(), 96);
        let singles = |n| std::iter::repeat_n((1, 1), n);
        let mut limits = gpu::Limits::downlevel_defaults();
        assert_eq!(eligible(&limits, singles(15)), None);
        assert_eq!(eligible(&limits, singles(16).chain([(0, 2)])), Some(16));
        assert_eq!(eligible(&limits, singles(16).chain([(1, 2)])), None);
        assert_eq!(eligible(&limits, singles(16).chain([(2, 1)])), None);
        limits.max_compute_workgroups_per_dimension = 1;
        assert_eq!(eligible(&limits, singles(65)), None);
        limits.max_storage_buffer_binding_size = 16 * 96 - 1;
        assert_eq!(eligible(&limits, singles(16)), None);
    }
    #[test]
    fn edits_and_shrinks_preserve_only_valid_rows() {
        use bytemuck::Zeroable;
        let mut rows = Vec::new();
        let mut src = [Single::zeroed(); 17];
        assert_eq!(update(&mut rows, 17, src.into_iter()), 0..17);
        assert!(update(&mut rows, 17, src.into_iter()).is_empty());
        src[8].model[12] = 5.;
        assert_eq!(update(&mut rows, 17, src.into_iter()), 8..9);
        assert_eq!(update(&mut rows, 16, src.into_iter().take(16)), 0..1);
        assert_eq!(rows[0].count, 16);
        src[12].indices = 9;
        assert_eq!(update(&mut rows, 16, src.into_iter().take(16)), 12..13);
    }
}
