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
    layout: Vec<(Key, u64)>,
    pub streams: Option<Streams>,
}

impl Cache {
    // Scene keys refer to immutable source geometry. A transform edit updates
    // the grouped table only. A layout or external geometry revision edit changes global index offsets.
    pub fn prepare(
        &mut self,
        device: &gpu::Device,
        batches: &[Batch],
        app: &App,
        geometry: &mut GeometryCache,
        driven: bool,
    ) -> bool {
        let active = || batches.iter().filter(|b| b.count() > 0);
        if !driven || !app.meshlets || !active().all(|b| b.count() == 1 && b.meshes.len() == 1) {
            let changed = self.streams.is_some();
            *self = Self::default();
            return changed;
        }
        if self
            .layout
            .iter()
            .copied()
            .eq(active().map(|b| (b.key, b.revision)))
        {
            return false;
        }
        self.layout = active().map(|b| (b.key, b.revision)).collect();
        self.streams = None;
        if !self.layout.is_empty() {
            self.streams = Streams::build(device, batches, &self.layout, app, geometry);
        }
        true
    }
}

impl Streams {
    fn build(
        device: &gpu::Device,
        batches: &[Batch],
        layout: &[(Key, u64)],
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
        for (row, &(key, _)) in layout.iter().enumerate() {
            let (parts, src_indices): (Vec<Meshlet>, &[u32]) = match key {
                Key::Shape(shape) => {
                    let mesh = geometry.get(shape).0;
                    (Meshlet::ordered(mesh).ok()?, mesh.indices.as_slice())
                }
                Key::External(_) => {
                    let batch = batches.iter().find(|b| b.key == key)?;
                    let ext = batch.meshlet_source.as_ref()?;
                    (ext.clusters.clone(), ext.indices.as_slice())
                }
                #[cfg(feature = "models")]
                Key::Model { asset, primitive } => {
                    let mesh = _app.models.mesh(asset, primitive);
                    (Meshlet::ordered(mesh).ok()?, mesh.indices.as_slice())
                }
            };
            let len = indices.len().checked_add(src_indices.len())?;
            if len as u64 > bytes / 4 || len > u32::MAX as usize {
                return None;
            }
            let offset = indices.len() as u32;
            let begin = clusters.len() as u32;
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
                capacity: src_indices.len() as u32,
            });
            indices.extend_from_slice(src_indices);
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

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use crate::{Instance, Mat4, Material, Mesh, RenderMode, Vertex, driven::DrivenRenderer};

    fn make_grid_mesh(cols: u32, rows: u32) -> Mesh {
        let mut vertices = Vec::new();
        let mut indices = Vec::new();
        for z in 0..=rows {
            for x in 0..=cols {
                vertices.push(Vertex {
                    position: [x as f32 * 0.1, 0.0, z as f32 * 0.1],
                    normal: [0.0, 1.0, 0.0],
                    uv: [x as f32 / cols as f32, z as f32 / rows as f32],
                });
            }
        }
        let stride = cols + 1;
        for z in 0..rows {
            for x in 0..cols {
                let a = z * stride + x;
                let b = a + 1;
                let c = a + stride;
                let d = c + 1;
                indices.extend_from_slice(&[a, c, b, b, c, d]);
            }
        }
        Mesh {
            vertices,
            indices,
            material: Material::default(),
            transform: Mat4::IDENTITY,
        }
    }

    #[test]
    fn external_high_poly_mesh_builds_gpu_meshlet_clusters_and_invalidates_on_replace()
    -> Result<(), Box<dyn std::error::Error>> {
        let Ok(adapter) =
            pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))
        else {
            return Ok(());
        };
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
        if !crate::driven::indirect(&device) {
            return Ok(());
        }

        let mut renderer = DrivenRenderer::new(&device);
        let mesh_a = make_grid_mesh(20, 20); // 800 triangles -> >= 13 meshlets
        let mesh_b = make_grid_mesh(24, 24); // 1,152 triangles -> >= 18 meshlets
        let mesh_c = make_grid_mesh(30, 30); // 1,800 triangles -> >= 29 meshlets

        renderer.upload_key(&device, &queue, Key::External(1), &mesh_a, &mesh_a)?;
        renderer.upload_key(&device, &queue, Key::External(2), &mesh_b, &mesh_b)?;
        let inst = [Instance::new(0xffffff)];
        renderer.sync_key(&device, &queue, Key::External(1), &inst, None)?;
        renderer.sync_key(&device, &queue, Key::External(2), &inst, None)?;

        let mut app = App::new();
        app.set_render_mode(RenderMode::GpuDriven);
        app.meshlets = true;
        let mut geom_cache = GeometryCache::default();
        let mut cache = Cache::default();

        assert!(cache.prepare(&device, &renderer.batches, &app, &mut geom_cache, true));
        let count_initial = cache
            .streams
            .as_ref()
            .expect("external meshlets stream")
            .count();
        assert!(
            count_initial >= 20,
            "expected >= 20 meshlets for 800+1152 external tris, got {count_initial}"
        );
        // Unchanged layout reuses the stream with zero rebuild.
        assert!(!cache.prepare(&device, &renderer.batches, &app, &mut geom_cache, true));

        // Replacing Key::External(1) with a higher-detail mesh bumps revision and rebuilds.
        renderer.upload_key(&device, &queue, Key::External(1), &mesh_c, &mesh_c)?;
        renderer.sync_key(&device, &queue, Key::External(1), &inst, None)?;
        assert!(cache.prepare(&device, &renderer.batches, &app, &mut geom_cache, true));
        let count_replaced = cache
            .streams
            .as_ref()
            .expect("rebuilt external meshlets")
            .count();
        assert!(
            count_replaced > count_initial,
            "expected rebuilt cluster count ({count_replaced}) > initial ({count_initial})"
        );

        // Removing Key::External(1) drops its batch cleanly.
        renderer.remove_external(1);
        assert_eq!(renderer.external_residency().batches, 1);
        assert!(cache.prepare(&device, &renderer.batches, &app, &mut geom_cache, true));
        let count_after_remove = cache.streams.as_ref().expect("remaining meshlets").count();
        assert!(count_after_remove < count_initial);
        Ok(())
    }
}
