//! Change detail atomically while keeping the material bind group and draw order.
use super::{Batch, DrivenRenderer, GeometryBuffers, Key};
use crate::virtual_geometry::Buffers;

impl DrivenRenderer {
    pub(crate) fn page_base(
        &mut self,
        key: Key,
        full: Option<crate::meshlets::Meshlet>,
    ) -> Buffers {
        let batch = self.batches.iter_mut().find(|b| b.key == key).unwrap();
        if let Some(full) = full {
            let min = crate::Vec3::from(full.min) * 0.5;
            let max = crate::Vec3::from(full.max) * 0.5;
            batch.bounds = super::Bounds {
                center: (min + max).to_array(),
                half: (max - min).to_array(),
            };
        }
        let mesh = &batch.meshes[0];
        Buffers {
            vertices: mesh.vertices.clone(),
            indices: mesh.indices.clone(),
        }
    }
    pub(crate) fn select_page(
        &mut self,
        old: Key,
        next: Key,
        source: &Buffers,
        queue: &crate::wgpu::Queue,
    ) {
        let batch: &mut Batch = self
            .batches
            .iter_mut()
            .find(|b| b.key == old)
            .expect("live page");
        batch.key = next;
        batch.meshes[0] = GeometryBuffers {
            vertices: source.vertices.clone(),
            indices: source.indices.clone(),
            count: (source.indices.size() / 4) as u32,
        };
        if !batch.previous.is_empty()
            && let Some(lists) = batch.data.as_ref().and_then(|d| d.lists.as_ref())
        {
            lists.configure(
                queue,
                batch.bounds,
                batch.previous.len() as u32,
                [batch.meshes[0].count, 0],
            );
        }
        batch.visible_for = None;
        self.workload.take();
        self.grouped.dirty = true;
        self.grouped.visible_for = None;
    }
}
