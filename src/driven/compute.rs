use super::{Bounds, Raster, STRIDE, Usage, gpu};

pub(super) const LANES: u32 = 64;
const BLOCKS_PER_SEGMENT: u32 = 256; // Kept in sync with visibility.wgsl.

fn segment_count(blocks: u32, hierarchical: bool) -> u32 {
    // A single workgroup avoids the extra dispatch for short scans.
    if hierarchical && blocks > 2 * BLOCKS_PER_SEGMENT {
        blocks.div_ceil(BLOCKS_PER_SEGMENT)
    } else {
        1
    }
}

pub(super) const COMMAND: u64 = 20; // DrawIndexedIndirectArgs

pub(super) fn available(device: &gpu::Device) -> bool {
    (super::indirect(device) || super::capabilities::masked(device)) && fits(&device.limits(), 1)
}

pub(super) fn fits(l: &gpu::Limits, n: u64) -> bool {
    let cap = l.max_buffer_size.min(l.max_storage_buffer_binding_size);
    n > 0
        && n <= u32::MAX as u64 / 2
        && n <= cap / STRIDE
        && n.div_ceil(LANES as u64) <= l.max_compute_workgroups_per_dimension as u64
        && l.max_compute_invocations_per_workgroup >= LANES
        && l.max_compute_workgroup_size_x >= LANES
        && l.max_compute_workgroup_size_y > 0
        && l.max_compute_workgroup_size_z > 0
        && l.max_compute_workgroup_storage_size >= 528
        && l.max_bind_groups >= 3
        && l.max_bindings_per_bind_group >= 4
        && l.max_storage_buffers_per_shader_stage >= 4
        && l.max_uniform_buffers_per_shader_stage >= 2
        && l.max_buffers_and_acceleration_structures_per_shader_stage >= 6
}

// A single workgroup compacts short streams. Limit the serial work per
// lane, then switch to the parallel block scan for larger batches.
const FUSED_PER_LANE: u32 = 8;

// Two 16-byte vectors with xyz bounds plus u32 count and capacity.
// The third vector contains both mesh index counts and padding.
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct BatchInfo {
    center: [f32; 3],
    count: u32,
    half: [f32; 3],
    capacity: u32,
    index_counts: [u32; 2],
    padding: [u32; 2],
}

// A direct or grouped view can use this renderer without ever dispatching
// per-batch visibility. Short streams need only the compact kernel.
struct Kernel {
    entry: &'static str,
    pipeline: Option<gpu::ComputePipeline>,
}

impl Kernel {
    fn new(entry: &'static str) -> Self {
        Self {
            entry,
            pipeline: None,
        }
    }
}

pub(super) struct Compute {
    source_layout: gpu::BindGroupLayout,
    layout: gpu::BindGroupLayout,
    shader: gpu::ShaderModule,
    pipeline_layout: gpu::PipelineLayout,
    pub(super) pipeline_count: usize,
    stages: [Kernel; 5],
    masked: bool,
    mask_tail: Option<Kernel>,
    planar: Option<Kernel>,
    pub(super) hierarchical: bool,
}

impl Compute {
    pub(super) fn new(device: &gpu::Device, raster: &Raster) -> Self {
        #[cfg(not(target_arch = "wasm32"))]
        let specialize = std::env::var("TIDE_VISIBILITY").as_deref() != Ok("legacy");
        #[cfg(target_arch = "wasm32")]
        let specialize = true;
        Self::configured(device, raster, specialize)
    }

    fn configured(device: &gpu::Device, raster: &Raster, specialize: bool) -> Self {
        let source_layout = raster.source_layout.as_ref().unwrap().clone();
        let layout = device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
            label: Some("LOD work buffers"),
            entries: &std::array::from_fn::<_, 4, _>(|i| gpu::BindGroupLayoutEntry {
                binding: i as u32,
                visibility: gpu::ShaderStages::COMPUTE,
                ty: gpu::BindingType::Buffer {
                    ty: if i == 0 {
                        gpu::BufferBindingType::Uniform
                    } else {
                        gpu::BufferBindingType::Storage { read_only: false }
                    },
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }),
        });
        let pipeline_layout = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
            label: Some("LOD layout"),
            bind_group_layouts: &[
                Some(&raster.view_layout),
                Some(&source_layout),
                Some(&layout),
            ],
            ..Default::default()
        });
        let fuse_tail = specialize && raster.masked;
        let stages = [
            if fuse_tail {
                "compact_masked"
            } else {
                "compact"
            },
            "classify",
            "offsets",
            "segment_offsets",
            if fuse_tail {
                "scatter_masked"
            } else {
                "scatter"
            },
        ]
        .map(Kernel::new);
        Self {
            source_layout,
            layout,
            shader: raster.shader.clone(),
            pipeline_layout,
            pipeline_count: 0,
            stages,
            masked: raster.masked,
            mask_tail: (raster.masked && !specialize).then(|| Kernel::new("mask_tail")),
            planar: specialize.then(|| Kernel::new("classify_planar")),
            // Opt in after profiling. On M4 the extra dispatch raised P95 in
            // most million-instance views even when it improved the median.
            hierarchical: false,
        }
    }

    pub(super) fn encode(
        &mut self,
        device: &gpu::Device,
        pass: &mut gpu::ComputePass<'_>,
        lists: &Lists,
        count: u32,
        planar: bool,
        graph: &mut super::FrameGraph,
    ) {
        pass.set_bind_group(1, &lists.source_group, &[]);
        pass.set_bind_group(2, &lists.group, &[]);
        let groups = count.div_ceil(LANES);
        let [compact, classify, offsets, segment_offsets, scatter] = &mut self.stages;
        let mut dispatches = 0;
        let mut dispatch = |kernel: &mut Kernel, n| {
            let pipeline = kernel.pipeline.get_or_insert_with(|| {
                let entry = kernel.entry;
                self.pipeline_count += 1;
                graph.instance_pipeline_creations += 1;
                device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
                    label: Some(entry),
                    layout: Some(&self.pipeline_layout),
                    module: &self.shader,
                    entry_point: Some(entry),
                    compilation_options: crate::mask_options(matches!(
                        entry,
                        "classify" | "classify_planar"
                    )),
                    cache: None,
                })
            });
            pass.set_pipeline(pipeline);
            pass.dispatch_workgroups(n, 1, 1);
            dispatches += 1;
        };
        if groups <= FUSED_PER_LANE {
            dispatch(compact, 1);
        } else {
            let segments = segment_count(groups, self.hierarchical);
            if let Some(plane) = self.planar.as_mut().filter(|_| planar) {
                dispatch(plane, groups);
                graph.planar_classified += count as usize;
            } else {
                dispatch(classify, groups);
            }
            dispatch(offsets, segments);
            if segments > 1 {
                dispatch(segment_offsets, 1);
            }
            dispatch(scatter, groups);
        }
        if let Some(tail) = &mut self.mask_tail {
            dispatch(tail, groups);
        }
        graph.instance_dispatches += dispatches;
    }
}

pub(super) struct Lists {
    pub(super) source_group: gpu::BindGroup,
    group: gpu::BindGroup,
    info: gpu::Buffer,
    ids: gpu::Buffer,
    args: gpu::Buffer,
    capacity: u32,
}

impl Lists {
    pub(super) fn new(device: &gpu::Device, compute: &Compute, source: &gpu::Buffer) -> Self {
        let capacity = source.size() / STRIDE;
        let make = |label, size, usage| {
            device.create_buffer(&gpu::BufferDescriptor {
                label: Some(label),
                size,
                usage,
                mapped_at_creation: false,
            })
        };
        let info = make(
            "LOD batch dimensions",
            size_of::<BatchInfo>() as u64,
            Usage::UNIFORM | Usage::COPY_DST,
        );
        let blocks = make(
            "LOD masks and offsets",
            capacity.div_ceil(LANES as u64) * 32,
            Usage::STORAGE,
        );
        let ids = make(
            "visible instance IDs",
            capacity * 8,
            Usage::VERTEX
                | Usage::STORAGE
                | if cfg!(test) {
                    Usage::COPY_SRC
                } else {
                    Usage::empty()
                },
        );
        let args = make(
            "indexed draw commands",
            2 * COMMAND,
            Usage::STORAGE
                | Usage::COPY_SRC
                | if !compute.masked {
                    Usage::INDIRECT
                } else {
                    Usage::empty()
                },
        );
        let source_group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("resident instances"),
            layout: &compute.source_layout,
            entries: &[gpu::BindGroupEntry {
                binding: 0,
                resource: source.as_entire_binding(),
            }],
        });
        let resources = [&info, &blocks, &ids, &args];
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("LOD scratch"),
            layout: &compute.layout,
            entries: &std::array::from_fn::<_, 4, _>(|i| gpu::BindGroupEntry {
                binding: i as u32,
                resource: resources[i].as_entire_binding(),
            }),
        });
        Self {
            source_group,
            group,
            info,
            ids,
            args,
            capacity: capacity as u32,
        }
    }
    pub(super) fn configure(
        &self,
        queue: &gpu::Queue,
        bounds: Bounds,
        count: u32,
        index_counts: [u32; 2],
    ) {
        let info = BatchInfo {
            center: bounds.center,
            count,
            half: bounds.half,
            capacity: self.capacity,
            index_counts,
            padding: [0; 2],
        };
        queue.write_buffer(&self.info, 0, bytemuck::bytes_of(&info));
    }
    pub(super) fn draw(
        &self,
        pass: &mut gpu::RenderPass<'_>,
        level: u64,
        indices: u32,
        count: u32,
    ) {
        let stride = self.capacity as u64 * 4;
        pass.set_vertex_buffer(1, self.ids.slice(level * stride..(level + 1) * stride));
        if self.args.usage().contains(Usage::INDIRECT) {
            pass.draw_indexed_indirect(&self.args, level * COMMAND);
        } else {
            pass.draw_indexed(0..indices, 0, 0..count);
        }
    }
    pub(super) fn copy_counts(
        &self,
        encoder: &mut gpu::CommandEncoder,
        dst: &gpu::Buffer,
        offset: u64,
    ) {
        for i in 0..2 {
            encoder.copy_buffer_to_buffer(&self.args, i * COMMAND + 4, dst, offset + 4 * i, 4);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scan_covers_partial_segments_and_small_batches() {
        let wgsl = include_str!("visibility.wgsl");
        assert!(wgsl.contains(&format!(
            "const BLOCKS_PER_SEGMENT = {BLOCKS_PER_SEGMENT}u;"
        )));
        let segments = |n: u32| segment_count(n.div_ceil(LANES), true);
        assert_eq!(segments(1), 1);
        assert_eq!(segments(32768), 1);
        assert_eq!(segments(32769), 3);
        assert_eq!(segments(65536), 4);
        assert_eq!(segments(65537), 5);
        assert_eq!(segments(1_000_000), 62);
        assert_eq!(segment_count(65535, true), 256);
        assert_eq!(segment_count(65535, false), 1);
    }

    #[test]
    fn storage_and_dispatch_include_partial_groups() {
        assert_eq!(size_of::<BatchInfo>(), 48);
        assert_eq!(STRIDE, 68);
        let mut limits = gpu::Limits::downlevel_defaults();
        limits.max_compute_workgroups_per_dimension = 2;
        assert!(fits(&limits, 128));
        assert!(!fits(&limits, 129));
        limits.max_storage_buffer_binding_size = 68 * 65;
        assert!(fits(&limits, 65));
        assert!(!fits(&limits, 66));
        assert!(!fits(&gpu::Limits::downlevel_webgl2_defaults(), 1));
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod mask_check;
