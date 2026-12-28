//! Per-view fine-page residency for arbitrary indexed meshes. Coarse geometry
//! is pinned, partial uploads stay private, and a completed page swaps in
//! before visibility classification and shadow rendering on the same frame.
use crate::{
    App, Frame, Instance, Mat4, Mesh, SceneRenderer, Vec3,
    driven::{DrivenRenderer, Key, SyncStats},
    meshlets::{Meshlet, frustum_planes},
    wgpu as gpu,
};
use std::collections::{HashMap, HashSet};
pub(crate) mod simplify;

/// Fine geometry only. Staged and ready pages both count toward resident_bytes.
/// Texture, coarse geometry and visibility scratch storage are separate.
#[derive(Clone, Copy, Debug)]
pub struct GeometryBudget {
    pub resident_bytes: usize,
    pub upload_bytes: usize,
    /// Projected primitive diameter in physical pixels.
    pub refine_pixels: f32,
}
impl Default for GeometryBudget {
    fn default() -> Self {
        Self {
            resident_bytes: 64 << 20,
            upload_bytes: 2 << 20,
            refine_pixels: 128.,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GeometryStats {
    pub primitives: usize,
    pub reducible: usize,
    pub requested: usize,
    /// Requests excluded by allocation limits. Transfers can span more frames.
    pub deferred: usize,
    pub fine: usize,
    /// Ready pages released on this frame.
    pub evicted: usize,
    /// Partial transfers released on this frame.
    pub discarded: usize,
    pub pinned_bytes: usize,
    pub resident_bytes: usize,
    /// Payload already written to incomplete pages.
    pub staged_bytes: usize,
    pub uploaded_bytes: usize,
    /// Source triangle counts for one copy of each primitive, before visibility.
    pub source_triangles: usize,
    pub coarse_triangles: usize,
    pub selected_triangles: usize,
}
impl App {
    /// Set the per-view limits used by [App::virtualize].
    pub fn geometry_budget(&mut self, budget: GeometryBudget) -> Result<(), String> {
        if budget.upload_bytes == 0
            || !budget.upload_bytes.is_multiple_of(4)
            || !budget.refine_pixels.is_finite()
            || budget.refine_pixels < 0.
        {
            return Err(
                "Expected positive 4-byte aligned uploads and a finite non-negative threshold"
                    .into(),
            );
        }
        self.models.budget = budget;
        Ok(())
    }
}
impl SceneRenderer {
    pub fn geometry_stats(&self) -> GeometryStats {
        self.pages.stats
    }
}

pub(crate) struct Proxy {
    pub mesh: Mesh,
    bounds: Meshlet,
}
impl Proxy {
    fn demand(&self, m: Mat4, (w, h): (u32, u32)) -> f32 {
        if !self.bounds.visible(&frustum_planes(m)) {
            return 0.;
        }
        let min = Vec3::from(self.bounds.min);
        let max = Vec3::from(self.bounds.max);
        let center = (min * 0.5 + max * 0.5).extend(1.);
        let half = max * 0.5 - min * 0.5;
        let p = m * center;
        let extent = m.x_axis.abs() * half.x + m.y_axis.abs() * half.y + m.z_axis.abs() * half.z;
        let near = p.w - extent.w;
        if near <= 1.0e-6 {
            return f32::INFINITY;
        }
        let d = extent + (p / p.w).abs() * extent.w;
        (d.x * w as f32).max(d.y * h as f32) / near
    }
}

fn bytes(mesh: &Mesh) -> usize {
    size_of_val(mesh.vertices.as_slice()) + size_of_val(mesh.indices.as_slice())
}
pub(crate) struct Buffers {
    pub vertices: gpu::Buffer,
    pub indices: gpu::Buffer,
}
struct Upload {
    gpu: Buffers,
    written: usize,
    total: usize,
}
impl Upload {
    fn new(device: &gpu::Device, mesh: &Mesh) -> Self {
        let allocate = |label, size, usage| {
            device.create_buffer(&gpu::BufferDescriptor {
                label: Some(label),
                size,
                usage: usage | gpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            })
        };
        let vertices = allocate(
            "Fine vertices",
            size_of_val(mesh.vertices.as_slice()) as u64,
            gpu::BufferUsages::VERTEX,
        );
        let indices = allocate(
            "Fine indices",
            size_of_val(mesh.indices.as_slice()) as u64,
            gpu::BufferUsages::INDEX,
        );
        Self {
            gpu: Buffers { vertices, indices },
            written: 0,
            total: bytes(mesh),
        }
    }
    fn ready(&self) -> bool {
        self.written == self.total
    }
    fn push(&mut self, queue: &gpu::Queue, mesh: &Mesh, limit: usize) -> usize {
        let mut cursor = 0;
        let old = self.written;
        let end = self.total.min(old.saturating_add(limit));
        for (buffer, data) in [
            (
                &self.gpu.vertices,
                bytemuck::cast_slice::<_, u8>(&mesh.vertices),
            ),
            (&self.gpu.indices, bytemuck::cast_slice(&mesh.indices)),
        ] {
            let last = end.min(cursor + data.len());
            if last > self.written {
                queue.write_buffer(
                    buffer,
                    (self.written - cursor) as u64,
                    &data[self.written - cursor..last - cursor],
                );
                self.written = last;
            }
            cursor += data.len();
        }
        self.written - old
    }
}
type Id = (usize, usize);
struct Page {
    base: Buffers,
    base_key: Key,
    fine_key: Key,
    detail: Option<Upload>,
}
impl Page {
    fn active(&self) -> bool {
        self.detail.as_ref().is_some_and(Upload::ready)
    }
    fn current(&self) -> Key {
        if self.active() {
            self.fine_key
        } else {
            self.base_key
        }
    }
}

#[derive(Default)]
pub(crate) struct PageCache {
    slots: HashMap<Id, Page>,
    stats: GeometryStats,
    revision: Option<(usize, usize, u64)>,
    placements: HashMap<usize, Vec<Mat4>>,
    instances: Vec<Instance>,
}
struct Request<'a> {
    id: Id,
    mesh: &'a Mesh,
    score: f32,
    coarse_len: usize,
}

impl PageCache {
    pub(crate) fn prepare(
        &mut self,
        app: &mut App,
        renderer: &mut DrivenRenderer,
        frame: &Frame<'_>,
    ) -> Result<SyncStats, String> {
        let mut sync = SyncStats::default();
        let mut stats = GeometryStats::default();
        let (scene, epoch) = app.scene.revision();
        let models = &app.models;
        let cap = models.budget;
        let live = || models.live(scene).filter(|a| a.proxies.is_some());
        let version = live().map(|a| a.id).max().unwrap_or(0);
        let stamp = (scene, version, epoch);
        let previous = self.revision.take();
        let refresh = previous != Some(stamp);
        if previous.map(|(s, v, _)| (s, v)) != Some((scene, version)) {
            renderer.retain_models(|id| models.live(scene).any(|a| a.id == id));
            self.slots.retain(|&(id, _), _| live().any(|a| a.id == id));
            self.placements.clear();
        }
        if version == 0 {
            self.revision = Some(stamp);
            self.stats = stats;
            return Ok(sync);
        }
        let clip = app
            .camera
            .view_projection(frame.size.0 as f32 / frame.size.1.max(1) as f32);
        let max = frame.device.limits().max_buffer_size;
        let mut demand = Vec::new();
        for a in live() {
            // Camera-only changes affect demand, never the instance buffers.
            let transforms = self.placements.entry(a.id).or_default();
            if refresh {
                transforms.clear();
                for &root in &a.roots {
                    if app.scene.is_visible(root) {
                        transforms.push(app.scene.world_matrix(root));
                    }
                }
            }
            for (i, mesh) in a.meshes.iter().enumerate() {
                let id = (a.id, i);
                let base = a.fallback(i);
                let base_key = Key::Model {
                    asset: a.id,
                    primitive: a.meshes.len() + i,
                };
                if let std::collections::hash_map::Entry::Vacant(slot) = self.slots.entry(id) {
                    if transforms.is_empty() {
                        continue;
                    }
                    renderer.upload_key(frame.device, frame.queue, base_key, base, base)?;
                    slot.insert(Page {
                        base: renderer.page_base(
                            base_key,
                            a.proxies.as_ref().unwrap()[i].as_ref().map(|p| p.bounds),
                        ),
                        base_key,
                        fine_key: Key::Model {
                            asset: a.id,
                            primitive: i,
                        },
                        detail: None,
                    });
                }
                let page = &self.slots[&id];
                stats.primitives += 1;
                stats.pinned_bytes += bytes(base);
                stats.source_triangles += mesh.indices.len() / 3;
                stats.coarse_triangles += base.indices.len() / 3;
                if refresh {
                    self.instances.clear();
                    self.instances
                        .extend(transforms.iter().map(|root| Instance {
                            matrix: (*root * mesh.transform).to_cols_array(),
                            color: [255, 255, 255, a.materials[i].0],
                        }));
                    sync.add(renderer.sync_key(
                        frame.device,
                        frame.queue,
                        page.current(),
                        &self.instances,
                        None,
                    )?);
                }
                let Some(proxy) = &a.proxies.as_ref().unwrap()[i] else {
                    continue;
                };
                stats.reducible += 1;
                let score = transforms
                    .iter()
                    .map(|root| proxy.demand(clip * *root * mesh.transform, frame.size))
                    .fold(0., f32::max);
                let threshold = if page.detail.is_some() {
                    cap.refine_pixels * 0.75
                } else {
                    cap.refine_pixels
                };
                if score > 0. && score >= threshold {
                    stats.requested += 1;
                    if size_of_val(mesh.vertices.as_slice()) as u64 <= max
                        && size_of_val(mesh.indices.as_slice()) as u64 <= max
                    {
                        demand.push(Request {
                            id,
                            mesh,
                            score,
                            coarse_len: base.indices.len(),
                        });
                    }
                }
            }
        }
        demand.sort_unstable_by(|a, b| b.score.total_cmp(&a.score).then(a.id.cmp(&b.id)));
        let mut free = cap.resident_bytes;
        demand.retain(|r| {
            if let Some(left) = free.checked_sub(bytes(r.mesh)) {
                free = left;
                true
            } else {
                false
            }
        });
        stats.deferred = stats.requested - demand.len();
        let wanted: HashSet<_> = demand.iter().map(|r| r.id).collect();
        for (id, p) in &mut self.slots {
            if !wanted.contains(id)
                && let Some(old) = p.detail.take()
            {
                if old.ready() {
                    renderer.select_page(p.fine_key, p.base_key, &p.base, frame.queue);
                    stats.evicted += 1;
                } else {
                    stats.discarded += 1;
                }
            }
        }
        for r in demand {
            let p = self.slots.get_mut(&r.id).unwrap();
            let remaining = cap.upload_bytes - stats.uploaded_bytes;
            if remaining == 0 && p.detail.is_none() {
                continue;
            }
            let upload = p
                .detail
                .get_or_insert_with(|| Upload::new(frame.device, r.mesh));
            stats.resident_bytes += upload.total;
            if !upload.ready() {
                stats.uploaded_bytes += upload.push(frame.queue, r.mesh, remaining);
                if upload.ready() {
                    renderer.select_page(p.base_key, p.fine_key, &upload.gpu, frame.queue);
                }
            }
            if upload.ready() {
                stats.fine += 1;
                stats.selected_triangles += (r.mesh.indices.len() - r.coarse_len) / 3;
            } else {
                stats.staged_bytes += upload.written;
            }
        }
        self.revision = Some(stamp);
        stats.selected_triangles += stats.coarse_triangles;
        self.stats = stats;
        Ok(sync)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Geometry, PerspectiveCamera, Scene};

    #[test]
    fn validates_limits_and_indexed_mesh_before_scene_edits() {
        let mut app = App::new();
        let mut invalid = Geometry::Plane.mesh();
        invalid.indices[0] = u32::MAX;
        assert!(app.add_mesh("bad", invalid).is_err());
        assert_eq!(app.model_stats().assets, 0);
        for upload_bytes in [0, 2, 13] {
            assert!(
                app.geometry_budget(GeometryBudget {
                    upload_bytes,
                    ..Default::default()
                })
                .is_err()
            );
        }
        for refine_pixels in [-1., f32::INFINITY, f32::NAN] {
            assert!(
                app.geometry_budget(GeometryBudget {
                    refine_pixels,
                    ..Default::default()
                })
                .is_err()
            );
        }
        app.geometry_budget(GeometryBudget {
            resident_bytes: 0,
            ..Default::default()
        })
        .unwrap();
    }

    #[test]
    fn one_model_two_roots_and_one_hierarchy() {
        let mut app = App::new();
        let root = app.add_mesh("orb", Geometry::Icosahedron.mesh()).unwrap();
        let second = app.load_bytes("orb", &[]).unwrap();
        let material = app.model_material(root, 0);
        app.virtualize(root).unwrap();
        let scene = app.scene.revision().0;
        let id = app.models.live(scene).next().unwrap().id;
        app.virtualize(second).unwrap();
        let asset = app.models.live(scene).next().unwrap();
        assert_eq!(id, asset.id);
        assert_eq!(asset.roots.len(), 2);
        assert!(asset.fallback(0).indices.len() < asset.meshes[0].indices.len());
        assert_eq!(material, app.model_material(second, 0));
        app.scene = Scene::new();
        assert!(app.virtualize(second).is_err());
    }

    #[test]
    fn projected_demand_scales_with_view_and_rejects_offscreen() {
        let proxy = simplify::proxy(&Geometry::Icosahedron.mesh()).unwrap();
        let clip = PerspectiveCamera::new(45., 0.1, 150.)
            .at(0., 0., 4.)
            .view_projection(1.);
        let d = |x, z| {
            proxy.demand(
                clip * Mat4::from_translation(Vec3::new(x, 0., z)),
                (512, 512),
            )
        };
        assert!(d(0., 0.) > d(0., -10.) && d(0., -10.) > 0.);
        assert_eq!(d(0., 0.) * 2., proxy.demand(clip, (1024, 1024)));
        assert_eq!(d(0., 10.), 0.);
        assert_eq!(d(-100., 0.), 0.);
        assert_eq!(d(0., -200.), 0.);
        assert!(d(0., 4.).is_infinite());
        assert!(simplify::proxy(&Geometry::Box.mesh()).is_none());
    }
}
