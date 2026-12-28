//! Resident geometry is shared by the CPU fallback, the sun pass and the
//! camera's single indexed indirect draw. Only complete page ranges are visible.
use super::{Raster, STRIDE, Usage, clusters::Pass, gpu};
use crate::{
    Frame, Instance, Terrain, Vec3,
    assets::AssetStream,
    paging::{Detail, PageBudget, PageKey, PagePool},
    terrain::{self, COARSE_INDICES, FINE_INDICES, PAGE, Source, TerrainStats},
};
use gpu::util::DeviceExt;
use std::{collections::HashMap, sync::Arc};

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Tile {
    center: [f32; 3],
    coarse: u32,
    extent: [f32; 3],
    fine: u32,
    threshold: f32,
    padding: [u32; 3],
}
const VERTICES: u32 = (PAGE / size_of::<crate::Vertex>()) as u32;
struct Selection {
    pass: Pass,
    terrain: gpu::RenderPipeline,
    format: gpu::TextureFormat,
    table: gpu::Buffer,
    command: gpu::Buffer,
    visible: gpu::Buffer,
    transforms: gpu::BindGroup,
}
impl Selection {
    fn new(
        frame: &Frame<'_>,
        raster: &Raster,
        indices: &gpu::Buffer,
        transforms: &gpu::Buffer,
        cells: usize,
    ) -> Option<Self> {
        let device = frame.device;
        let lim = device.limits();
        let capacity = (cells * FINE_INDICES * 4) as u64;
        if raster.masked
            || capacity > lim.max_storage_buffer_binding_size.min(lim.max_buffer_size)
            || transforms.size() > lim.max_storage_buffer_binding_size
            || cells > lim.max_compute_workgroups_per_dimension as usize
            || lim.max_bindings_per_bind_group < 8
        {
            return None;
        }
        let layout = raster.source_layout.as_ref()?;
        let alloc = |label, size, usage| {
            device.create_buffer(&gpu::BufferDescriptor {
                label: Some(label),
                size,
                usage: Usage::STORAGE | usage,
                mapped_at_creation: false,
            })
        };
        let table = alloc(
            "Terrain bounds and page addresses",
            (cells * size_of::<Tile>()) as u64,
            Usage::COPY_DST,
        );
        let visible = alloc("Visible terrain indices", capacity, Usage::INDEX);
        let command = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("Terrain command and counters"),
            contents: bytemuck::cast_slice(&[0u32, 1, 0, 0, 0, 0, 0, 0]),
            usage: Usage::STORAGE | Usage::INDIRECT | Usage::COPY_DST | Usage::COPY_SRC,
        });
        let pass = Pass::new(
            device,
            raster,
            "select_terrain",
            &[(1, &table), (2, &command), (6, indices), (7, &visible)],
            None,
        );
        let terrain = raster.terrain_pipeline(device, frame.format);
        let transforms = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("Terrain cell transforms"),
            layout,
            entries: &[gpu::BindGroupEntry {
                binding: 0,
                resource: transforms.as_entire_binding(),
            }],
        });
        Some(Self {
            pass,
            terrain,
            format: frame.format,
            table,
            command,
            visible,
            transforms,
        })
    }
}

pub(super) struct Surface {
    source: Source,
    size: f32,
    limit: usize,
    capacity: usize,
    cells: usize,
    window: Option<[f64; 3]>,
    stream: AssetStream<Vec<u8>, PageKey>,
    bounds: HashMap<PageKey, [f32; 2]>,
    pool: PagePool,
    indices: gpu::Buffer,
    transforms: gpu::Buffer,
    color: gpu::BindGroup,
    select: Option<Selection>,
    records: Vec<Tile>,
    settings: Option<(u32, f32)>,
    pub stats: TerrainStats,
}

impl Surface {
    fn new(frame: &Frame<'_>, raster: &mut Raster, t: &Terrain) -> Result<Self, String> {
        let view = t.view();
        let capacity = view.pages().len();
        let cells = view.cells().len();
        let device = frame.device;
        let pool = PagePool::new(
            device,
            PageBudget {
                page_bytes: PAGE,
                gpu_bytes: (capacity + 1) * PAGE,
                upload_bytes: t.upload_bytes,
            },
        )?;
        let indices = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("Terrain root and meshlet templates"),
            contents: bytemuck::cast_slice(&terrain::indices()),
            usage: Usage::INDEX
                | if raster.source_layout.is_some() {
                    Usage::STORAGE
                } else {
                    Usage::empty()
                },
        });
        let transforms = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("Terrain transform per slot"),
            size: (capacity + 1) as u64 * STRIDE,
            usage: Usage::VERTEX
                | Usage::COPY_DST
                | if raster.source_layout.is_some() {
                    Usage::STORAGE
                } else {
                    Usage::empty()
                },
            mapped_at_creation: false,
        });
        let select = Selection::new(frame, raster, &indices, &transforms, cells);
        let color = raster.texture(device, frame.queue, None, false)?;
        Ok(Self {
            source: t.height.clone(),
            size: view.cell_size(),
            limit: t.upload_bytes,
            capacity,
            cells,
            window: None,
            stream: AssetStream::new(capacity * PAGE, Vec::len),
            bounds: HashMap::new(),
            pool,
            indices,
            transforms,
            color,
            select,
            records: Vec::with_capacity(cells),
            settings: None,
            stats: TerrainStats::default(),
        })
    }

    pub fn prepare(
        state: &mut Option<Self>,
        frame: &Frame<'_>,
        raster: &mut Raster,
        t: Option<&Terrain>,
        driven: bool,
    ) -> Result<(), String> {
        let Some(t) = t else {
            *state = None;
            return Ok(());
        };
        if !t.lod_pixels.is_finite() || t.lod_pixels < 0. {
            return Err("Expected a finite non-negative terrain LOD threshold".into());
        }
        let view = t.view();
        if state.as_ref().is_none_or(|s| {
            !Arc::ptr_eq(&s.source, &t.height)
                || s.size != view.cell_size()
                || s.limit != t.upload_bytes
                || s.cells != view.cells().len()
                || s.capacity != view.pages().len()
        }) {
            *state = Some(Self::new(frame, raster, t)?);
        }
        let s = state.as_mut().unwrap();
        if let Some(sel) = &mut s.select
            && sel.format != frame.format
        {
            sel.terrain = raster.terrain_pipeline(frame.device, frame.format);
            sel.format = frame.format;
        }
        let origin = view.absolute(Vec3::ZERO);
        let changed = s.window != Some(origin);
        if changed {
            s.stream.plan(view.pages().iter().map(|&k| (k, PAGE)))?;
            s.bounds.retain(|key, _| s.stream.get(key).is_some());
            s.window = Some(origin);
        }
        // Bound generation too. A single page may take several transfer frames.
        let mut made = 0;
        while made < s.limit
            && let Some(job) = s.stream.next_job()
        {
            let key = *job.key();
            let (bytes, bounds) = match t.generate(key) {
                Ok(v) => v,
                Err(e) => {
                    *state = None;
                    return Err(e);
                }
            };
            made += bytes.len();
            s.bounds.insert(key, bounds);
            job.complete(Ok(bytes));
        }
        // A complete immutable window has no pending requests. Avoid probing
        // every resident key again on camera motion inside the same cell.
        let upload = if !changed && s.stats.resident == s.capacity {
            crate::paging::PageFrame {
                resident: s.capacity,
                ..Default::default()
            }
        } else {
            s.pool.upload(frame.queue, view, &s.stream)
        };
        if changed || upload.published > 0 || s.settings != Some((t.color, t.lod_pixels)) {
            s.rebuild(frame.queue, t);
            s.settings = Some((t.color, t.lod_pixels));
        }
        let indirect = driven && s.select.is_some() && !s.records.is_empty();
        s.stats = TerrainStats {
            cells: s.records.len(),
            refined: s.records.iter().filter(|r| r.fine != u32::MAX).count(),
            resident: upload.resident,
            uploaded_bytes: upload.uploaded_bytes,
            evicted: upload.evicted,
            pool_bytes: s.pool.allocated_bytes(),
            draws: if indirect { 1 } else { s.records.len() },
            indirect,
        };
        Ok(())
    }

    fn rebuild(&mut self, queue: &gpu::Queue, t: &Terrain) {
        self.records.clear();
        let mut models = vec![Instance::new(t.color); self.capacity + 1];
        let vertex = |k| {
            self.pool
                .range(k)
                .map(|r| (r.start / size_of::<crate::Vertex>() as u64) as u32)
        };
        for &cell in t.view.cells() {
            let root = PageKey {
                cell,
                detail: Detail::Coarse,
            };
            let Some(coarse) = vertex(root) else { continue };
            let child = PageKey {
                cell,
                detail: Detail::Fine,
            };
            let mut y = self.bounds[&root];
            let pos = t.view.cell_origin(cell);
            let m = Instance::new(t.color).at(pos.x, pos.y, pos.z);
            models[(coarse / VERTICES) as usize] = m;
            let fine = vertex(child).unwrap_or(u32::MAX);
            if fine != u32::MAX {
                let b = self.bounds[&child];
                y = [y[0].min(b[0]), y[1].max(b[1])];
                models[(fine / VERTICES) as usize] = m;
            }
            let half = self.size * 0.5;
            let center = pos + Vec3::new(half, y[0] * 0.5 + y[1] * 0.5, half);
            let extent = Vec3::new(half, y[1] * 0.5 - y[0] * 0.5, half);
            self.records.push(Tile {
                center: center.to_array(),
                extent: extent.to_array(),
                coarse,
                fine,
                threshold: t.lod_pixels,
                padding: [0; 3],
            });
        }
        if !self.records.is_empty() {
            queue.write_buffer(&self.transforms, 0, bytemuck::cast_slice(&models));
            if let Some(sel) = &self.select {
                queue.write_buffer(&sel.table, 0, bytemuck::cast_slice(&self.records));
            }
        }
    }
    pub fn encode(&self, encoder: &mut gpu::CommandEncoder, raster: &Raster) {
        let s = self.select.as_ref().unwrap();
        encoder.clear_buffer(&s.command, 0, Some(4));
        encoder.clear_buffer(&s.command, 20, Some(12));
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("Terrain root and child visibility"),
            timestamp_writes: None,
        });
        s.pass.bind(&mut pass, raster);
        pass.dispatch_workgroups(self.records.len() as u32, 1, 1);
    }
    pub fn copy(&self, encoder: &mut gpu::CommandEncoder, dst: &gpu::Buffer) -> bool {
        if !self.stats.indirect || dst.size() < 32 || !dst.usage().contains(Usage::COPY_DST) {
            return false;
        }
        encoder.copy_buffer_to_buffer(&self.select.as_ref().unwrap().command, 0, dst, 0, 32);
        true
    }
    pub fn draw(&self, pass: &mut gpu::RenderPass<'_>, raster: &Raster) {
        if self.records.is_empty() {
            return;
        }
        pass.set_bind_group(0, &raster.view_group, &[]);
        pass.set_bind_group(2, &self.color, &[]);
        if self.stats.indirect {
            let s = self.select.as_ref().unwrap();
            pass.set_pipeline(&s.terrain);
            pass.set_bind_group(1, &s.transforms, &[]);
            pass.set_vertex_buffer(0, self.pool.buffer().slice(..));
            pass.set_index_buffer(s.visible.slice(..), gpu::IndexFormat::Uint32);
            pass.draw_indexed_indirect(&s.command, 0);
        } else {
            pass.set_pipeline(raster.direct());
            self.draw_resident(pass);
        }
    }
    // Shadows and the portable fallback use the highest complete level.
    pub fn draw_resident(&self, pass: &mut gpu::RenderPass<'_>) {
        pass.set_vertex_buffer(0, self.pool.buffer().slice(..));
        pass.set_index_buffer(self.indices.slice(..), gpu::IndexFormat::Uint32);
        for r in &self.records {
            let split = COARSE_INDICES as u32;
            let (range, base) = if r.fine == u32::MAX {
                (0..split, r.coarse)
            } else {
                (split..split + FINE_INDICES as u32, r.fine)
            };
            pass.set_vertex_buffer(
                1,
                self.transforms.slice(u64::from(base / VERTICES) * STRIDE..),
            );
            pass.draw_indexed(range, base as i32, 0..1);
        }
    }
}
