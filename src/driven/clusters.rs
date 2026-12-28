//! A shared local-space meshlet stream. Keep one indirect command per material
//! batch so the normal color pass retains its bindings and primitive order.
use super::{Batch, Key, Raster, Usage, gpu, grouped::Commands, occlusion::HiZ};
use crate::{App, GeometryCache, meshlets::Meshlet};
use gpu::util::DeviceExt;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Cluster {
    bounds: Meshlet,
    row: u32,
    pad: [u32; 3],
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Span {
    begin: u32,
    end: u32,
    offset: u32,
    capacity: u32,
}

pub(super) struct Pass {
    pipeline: gpu::ComputePipeline,
    group: gpu::BindGroup,
}

impl Pass {
    pub(super) fn new(
        device: &gpu::Device,
        raster: &Raster,
        entry: &str,
        bindings: &[(u32, &gpu::Buffer)],
        depth: Option<&gpu::BindGroupLayout>,
    ) -> Self {
        let entries: Vec<_> = bindings
            .iter()
            .map(|&(binding, _)| gpu::BindGroupLayoutEntry {
                binding,
                visibility: gpu::ShaderStages::COMPUTE,
                count: None,
                ty: gpu::BindingType::Buffer {
                    ty: gpu::BufferBindingType::Storage {
                        read_only: !matches!(binding, 2 | 4 | 7),
                    },
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
            })
            .collect();
        let layout = device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
            label: Some(entry),
            entries: &entries,
        });
        let entries: Vec<_> = bindings
            .iter()
            .map(|&(binding, buffer)| gpu::BindGroupEntry {
                binding,
                resource: buffer.as_entire_binding(),
            })
            .collect();
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some(entry),
            layout: &layout,
            entries: &entries,
        });
        let groups = [Some(&raster.view_layout), Some(&layout), depth];
        let layout = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
            label: Some(entry),
            bind_group_layouts: &groups[..2 + usize::from(depth.is_some())],
            ..Default::default()
        });
        let pipeline = device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
            label: Some(entry),
            layout: Some(&layout),
            module: &raster.shader,
            entry_point: Some(entry),
            compilation_options: Default::default(),
            cache: None,
        });
        Self { pipeline, group }
    }

    pub(super) fn bind(&self, pass: &mut gpu::ComputePass<'_>, raster: &Raster) {
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &raster.view_group, &[]);
        pass.set_bind_group(1, &self.group, &[]);
    }
}

struct Kernels {
    test: Pass,
    rank: Pass,
    pack: Pass,
    depth: bool,
    table: gpu::Buffer,
}

pub(super) struct Streams {
    spans: Vec<Span>,
    count: u32,
    grid: (u32, u32),
    clusters: gpu::Buffer,
    parents: gpu::Buffer,
    pub parent_count: u32,
    ranges: gpu::Buffer,
    ranks: gpu::Buffer,
    source: gpu::Buffer,
    compacted: gpu::Buffer,
    kernels: Option<Kernels>,
}

#[derive(Default)]
pub(super) struct Cache {
    layout: Vec<Key>,
    pub streams: Option<Streams>,
}

impl Cache {
    // Scene keys refer to immutable source geometry. A transform edit updates
    // the grouped table only. A layout edit changes global index offsets.
    pub fn prepare(
        &mut self,
        device: &gpu::Device,
        batches: &[Batch],
        app: &App,
        geometry: &mut GeometryCache,
        driven: bool,
    ) -> bool {
        let active = || batches.iter().filter(|b| !b.previous.is_empty());
        if !driven
            || !app.meshlets
            || !active().all(|b| b.previous.len() == 1 && b.meshes.len() == 1)
        {
            let changed = self.streams.is_some();
            *self = Self::default();
            return changed;
        }
        if self.layout.iter().copied().eq(active().map(|b| b.key)) {
            return false;
        }
        self.layout = active().map(|b| b.key).collect();
        self.streams = None;
        if !self.layout.is_empty() {
            self.streams = Streams::build(device, &self.layout, app, geometry);
        }
        true
    }
}

impl Streams {
    fn build(
        device: &gpu::Device,
        layout: &[Key],
        _app: &App,
        geometry: &mut GeometryCache,
    ) -> Option<Self> {
        let limits = device.limits();
        let max = limits.max_compute_workgroups_per_dimension;
        let bytes = limits
            .max_storage_buffer_binding_size
            .min(limits.max_buffer_size);
        if limits.max_bindings_per_bind_group < 8
            || layout.len() > max as usize
            || layout.len() as u64 > bytes / size_of::<Span>() as u64
        {
            return None;
        }
        let mut clusters = Vec::new();
        let mut parents = Vec::new();
        let mut spans = Vec::new();
        let mut indices = Vec::new();
        for (row, &key) in layout.iter().enumerate() {
            let mesh = match key {
                Key::Shape(shape) => geometry.get(shape).0,
                // Imported vertex streams need not retain a CPU mesh.
                Key::External(_) => return None,
                #[cfg(feature = "models")]
                Key::Model { asset, primitive } => _app.models.mesh(asset, primitive),
            };
            let len = indices.len().checked_add(mesh.indices.len())?;
            if len as u64 > bytes / 4 || len > u32::MAX as usize {
                return None;
            }
            let offset = indices.len() as u32;
            let begin = clusters.len() as u32;
            let parts = Meshlet::ordered(mesh).ok()?;
            let total = clusters.len().checked_add(parts.len())?;
            if total as u64 > bytes / size_of::<Cluster>() as u64 || total > u32::MAX as usize {
                return None;
            }
            // Keep every parent within one primitive, so transforms,
            // admission and material order remain independent.
            if parts.is_empty() {
                return None;
            }
            for (group, leaves) in parts.chunks(64).enumerate() {
                let mut bounds = leaves[0];
                for leaf in &leaves[1..] {
                    for i in 0..3 {
                        bounds.min[i] = bounds.min[i].min(leaf.min[i]);
                        bounds.max[i] = bounds.max[i].max(leaf.max[i]);
                    }
                }
                bounds.first_index = begin + group as u32 * 64;
                bounds.index_count = leaves.len() as u32;
                parents.push(Cluster {
                    bounds,
                    row: row as u32,
                    pad: [0; 3],
                });
            }
            for mut bounds in parts {
                bounds.first_index += offset;
                clusters.push(Cluster {
                    bounds,
                    row: row as u32,
                    pad: [0; 3],
                });
            }
            spans.push(Span {
                begin,
                end: clusters.len() as u32,
                offset,
                capacity: mesh.indices.len() as u32,
            });
            indices.extend_from_slice(&mesh.indices);
        }
        let count = clusters.len() as u32;
        let y = count.div_ceil(max);
        let x = count.div_ceil(y);
        if y > max || x.checked_mul(y).is_none() || parents.len() > max as usize {
            return None;
        }
        let upload = |label, contents| {
            device.create_buffer_init(&gpu::util::BufferInitDescriptor {
                label: Some(label),
                contents,
                usage: Usage::STORAGE,
            })
        };
        let scratch = |label, size, extra| {
            device.create_buffer(&gpu::BufferDescriptor {
                label: Some(label),
                size,
                usage: Usage::STORAGE | extra,
                mapped_at_creation: false,
            })
        };
        Some(Self {
            clusters: upload("Ordered meshlet bounds", bytemuck::cast_slice(&clusters)),
            parent_count: parents.len() as u32,
            parents: upload("Meshlet parent bounds", bytemuck::cast_slice(&parents)),
            ranges: upload("Primitive spans", bytemuck::cast_slice(&spans)),
            ranks: scratch("Meshlet ranks", u64::from(count) * 4, Usage::empty()),
            source: upload("Source indices", bytemuck::cast_slice(&indices)),
            compacted: scratch("Visible indices", indices.len() as u64 * 4, Usage::INDEX),
            spans,
            count,
            grid: (x, y),
            kernels: None,
        })
    }

    pub fn count(&self) -> u32 {
        self.count
    }

    pub fn encode(
        &mut self,
        device: &gpu::Device,
        encoder: &mut gpu::CommandEncoder,
        raster: &Raster,
        commands: &Commands,
        depth: Option<&HiZ>,
    ) {
        // The indirect command buffer and its table grow together.
        if self
            .kernels
            .as_ref()
            .is_none_or(|k| k.depth != depth.is_some() || k.table != commands.table)
        {
            let mark = if depth.is_some() {
                "test_clusters_hiz"
            } else {
                "test_clusters"
            };
            let layout = depth.map(|d| d.visibility.get_bind_group_layout(2));
            self.kernels = Some(Kernels {
                depth: depth.is_some(),
                table: commands.table.clone(),
                test: Pass::new(
                    device,
                    raster,
                    mark,
                    &[
                        (1, &commands.table),
                        (3, &self.clusters),
                        (4, &self.ranks),
                        (5, &self.parents),
                    ],
                    layout.as_ref(),
                ),
                rank: Pass::new(
                    device,
                    raster,
                    "rank_clusters",
                    &[(2, &commands.args), (4, &self.ranks), (5, &self.ranges)],
                    None,
                ),
                pack: Pass::new(
                    device,
                    raster,
                    "pack_clusters",
                    &[
                        (3, &self.clusters),
                        (4, &self.ranks),
                        (6, &self.source),
                        (7, &self.compacted),
                    ],
                    None,
                ),
            });
        }
        let k = self.kernels.as_ref().unwrap();
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("Ordered meshlet visibility"),
            timestamp_writes: None,
        });
        k.test.bind(&mut pass, raster);
        if let Some(depth) = depth {
            pass.set_bind_group(2, &depth.sampled, &[]);
        }
        pass.dispatch_workgroups(self.parent_count, 1, 1);
        k.rank.bind(&mut pass, raster);
        pass.dispatch_workgroups(self.spans.len() as u32, 1, 1);
        k.pack.bind(&mut pass, raster);
        pass.dispatch_workgroups(self.grid.0, self.grid.1, 1);
    }

    pub fn bind(&self, pass: &mut gpu::RenderPass<'_>, index: usize) {
        let span = self.spans[index];
        let start = u64::from(span.offset) * 4;
        pass.set_index_buffer(
            self.compacted
                .slice(start..start + u64::from(span.capacity) * 4),
            gpu::IndexFormat::Uint32,
        );
    }
}
