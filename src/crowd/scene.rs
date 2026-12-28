//! Scene-level API. CPU data belongs to the application, GPU objects to each view.
use super::actors::{ActorUploads, Revisions};
use super::{CrowdBatch, Model, Playback, Visibility};
use crate::{App, AppResult, Frame, Instance, NodeId, Object, driven::FrameGraph, wgpu as gpu};
use std::sync::Arc;

pub(crate) struct Group {
    pub(super) radius: Option<f32>,
    pub(super) scene: usize,
    pub(super) node: NodeId,
    model: Arc<Model>,
    path: Option<String>,
    skin: usize,
    pub(super) playback: Vec<Playback>,
    pub(super) placements: Vec<Instance>,
    pub(super) moved: Revisions,
    pub(super) retimed: Revisions,
    pub(super) pending: Vec<(Instance, Playback)>,
}

impl App {
    /// Read a GLB using the same native or browser loader as App::load.
    /// Repeated paths share an animated source in this scene. Select the
    /// first skinned mesh. Use add_crowd for an explicit skin or embedded GLB.
    pub async fn load_crowd(
        &mut self,
        path: &str,
        count: usize,
        make: impl FnMut(usize) -> (Instance, Playback),
    ) -> Result<NodeId, String> {
        let scene = self.scene.revision().0;
        let model = if let Some(source) = self
            .crowds
            .iter()
            .find(|g| g.scene == scene && g.path.as_deref() == Some(path))
        {
            source.model.clone()
        } else {
            Arc::new(
                crate::models::read(path)
                    .await
                    .map_err(|e| format!("{path}: {e}"))?,
            )
        };
        let skin = (0..model.meshes().len())
            .find_map(|i| model.skin_binding(i).map(|b| b.0))
            .ok_or("no animated mesh in GLB")?;
        let node = self.add_crowd(model, skin, count, make)?;
        self.crowds.last_mut().unwrap().path = Some(path.to_owned());
        Ok(node)
    }

    /// Add a GPU-animated group using the selected skin of the first clip.
    /// All actors use vertex lighting, base colors and a shared depth pass.
    /// Set App::animation_time in seconds before drawing. Requires compute.
    pub fn add_crowd(
        &mut self,
        model: impl Into<Arc<Model>>,
        skin: usize,
        count: usize,
        make: impl FnMut(usize) -> (Instance, Playback),
    ) -> Result<NodeId, String> {
        let model = model.into();
        if count == 0
            || count > u32::MAX as usize
            || model.duration() <= 0.
            || model.skeleton(skin).is_none()
        {
            return Err("expected a nonempty crowd and an animated skin".into());
        }
        let (placements, playback): (Vec<_>, Vec<_>) = (0..count).map(make).unzip();
        if !playback.iter().all(|p| p.valid())
            || placements
                .iter()
                .any(|p| !p.matrix.iter().all(|v| v.is_finite()))
        {
            return Err("expected finite crowd placements and clocks".into());
        }
        let node = self.add(Object::group());
        let scene = self.scene.revision().0;
        self.crowds.retain(|g| g.scene == scene);
        self.crowds.push(Group {
            scene,
            node,
            model,
            path: None,
            skin,
            playback,
            placements,
            moved: Revisions::new(count),
            retimed: Revisions::new(count),
            pending: vec![],
            radius: None,
        });
        Ok(node)
    }
}

struct Entry {
    node: NodeId,
    batch: CrowdBatch,
    selection: Option<Visibility>,
    culling: bool,
    visible: bool,
    moved: u64,
    retimed: u64,
}

#[derive(Default)]
pub(crate) struct SceneBatches {
    entries: Vec<Entry>,
    format: Option<gpu::TextureFormat>,
    seconds: f32,
    pub(super) uploads: ActorUploads,
}

impl SceneBatches {
    pub fn prepare(&mut self, app: &mut App, frame: &Frame<'_>, samples: u32) -> AppResult {
        self.uploads = ActorUploads::default();
        let scene = app.scene.revision().0;
        app.crowds.retain(|g| g.scene == scene);
        if self.format != Some(frame.format)
            || self.entries.first().map(|e| e.node) != app.crowds.first().map(|g| g.node)
        {
            self.entries.clear();
            self.format = Some(frame.format);
        }
        if app.crowds.is_empty() || frame.size.0 == 0 || frame.size.1 == 0 {
            return Ok(());
        }
        if !app.animation_time.is_finite() {
            return Err("expected finite animation time".into());
        }
        self.seconds = app.animation_time;
        let camera = app
            .camera
            .view_projection(frame.size.0 as f32 / frame.size.1 as f32);
        // Both lists grow in lockstep within a scene. Device recreation uses
        // a fresh SceneRenderer and rebuilds the GPU resources from App.
        for (index, group) in app.crowds.iter().enumerate() {
            if index == self.entries.len() {
                let batch = CrowdBatch::with_samples(
                    frame.device,
                    &group.model,
                    group.skin,
                    &group.playback,
                    &group.placements,
                    frame.format,
                    samples,
                )?;
                self.entries.push(Entry {
                    node: group.node,
                    batch,
                    selection: None,
                    culling: false,
                    visible: false,
                    moved: group.moved.current(),
                    retimed: group.retimed.current(),
                });
            }
            let entry = &mut self.entries[index];
            entry.visible = app.scene.is_visible(group.node);
            if entry.visible {
                let root = app.scene.world_matrix(group.node);
                if !root.is_finite() {
                    return Err("invalid crowd root".into());
                }
                let moved = group.moved.sync(
                    frame.queue,
                    &entry.batch.instances,
                    &group.placements,
                    &mut entry.moved,
                    &mut self.uploads,
                );
                let retimed = group.retimed.sync(
                    frame.queue,
                    &entry.batch.animation.playback,
                    &group.playback,
                    &mut entry.retimed,
                    &mut self.uploads,
                );
                self.uploads.placement_bytes += moved;
                self.uploads.playback_bytes += retimed;
                entry.batch.set_view_projection(frame.queue, camera)?;
                frame.queue.write_buffer(
                    &entry.batch.view,
                    144,
                    bytemuck::cast_slice(&crate::Fog::pack(app.fog)?),
                );
                entry.culling = false;
                if app.gpu_driven
                    && let Some(radius) = group.radius
                    && (entry.selection.is_some()
                        || Visibility::supported(frame.device, &entry.batch))
                {
                    entry
                        .selection
                        .get_or_insert_with(|| Visibility::new(frame.device, &entry.batch));
                    frame
                        .queue
                        .write_buffer(&entry.batch.view, 72, bytemuck::bytes_of(&radius));
                    entry.culling = true;
                }
                frame.queue.write_buffer(
                    &entry.batch.view,
                    80,
                    bytemuck::cast_slice(&root.to_cols_array()),
                );
            }
        }
        Ok(())
    }

    pub(super) fn commands(&self, node: NodeId) -> Option<&gpu::Buffer> {
        self.entries
            .iter()
            .find(|e| e.node == node && e.visible && e.culling)?
            .selection
            .as_ref()
            .map(|s| &s.commands)
    }

    fn visible(&self) -> impl Iterator<Item = (&CrowdBatch, Option<&Visibility>)> {
        self.entries
            .iter()
            .filter(|e| e.visible)
            .map(|e| (&e.batch, e.selection.as_ref().filter(|_| e.culling)))
    }
    pub fn active(&self) -> bool {
        self.visible().next().is_some()
    }
    pub fn sample(
        &self,
        queue: &gpu::Queue,
        encoder: &mut gpu::CommandEncoder,
        graph: &mut FrameGraph,
    ) {
        for (batch, selection) in self.visible() {
            if let Some(v) = selection {
                v.compact(encoder, batch.animation().stats().actors);
            }
            batch
                .animation()
                .sample_selected(queue, encoder, self.seconds, selection)
                .expect("validated animation time");
            graph.crowd_actors += batch.animation().stats().actors as usize;
            graph.crowd_draws += 1;
        }
    }
    pub fn draw(&self, pass: &mut gpu::RenderPass<'_>) {
        for (batch, selection) in self.visible() {
            batch.draw_selected(pass, selection);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_bad_clocks_before_changing_the_scene() {
        let mut app = App::new();
        let model = Model::from_glb(include_bytes!("../../examples/data/reef.glb")).unwrap();
        let before = app.scene.revision();
        assert!(
            app.add_crowd(model, 0, 2, |_| (
                Instance::new(0),
                Playback {
                    offset: f32::NAN,
                    speed: 1.
                }
            ))
            .is_err()
        );
        assert_eq!(before, app.scene.revision());
        assert!(app.crowds.is_empty());
    }
}
