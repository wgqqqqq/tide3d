//! Load a GLB once per key. Every use is an independently transformable root
//! backed by the same textures and geometry, including indirect visibility.
use crate::{
    App, Instance, Mat4, MaterialId, Mesh, NodeId, Object, Scene, StandardMaterial,
    driven::{DrivenRenderer, Key, SyncStats},
    lighting::MAX_MATERIALS,
    virtual_geometry::{GeometryBudget, Proxy},
    wgpu,
};
use std::sync::atomic::{AtomicUsize, Ordering};

const MAX_BYTES: usize = 128 * 1024 * 1024;
static NEXT_ASSET: AtomicUsize = AtomicUsize::new(1);
type Decoded = Result<tide3d_gltf::Model, String>;

fn decode(bytes: &[u8]) -> Decoded {
    tide3d_gltf::Model::from_glb(bytes)
}

/// Counts of loaded GLBs and their placements in the current scene.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ModelStats {
    pub assets: usize,
    pub primitives: usize,
    pub placements: usize,
    pub cache_hits: usize,
}

pub(crate) struct Asset {
    pub(crate) proxies: Option<Vec<Option<Proxy>>>,
    pub(crate) id: usize,
    key: String,
    pub(crate) meshes: Vec<Mesh>,
    pub(crate) materials: Vec<MaterialId>,
    pub(crate) roots: Vec<NodeId>,
}

#[derive(Default)]
pub(crate) struct Models {
    scene: Option<usize>,
    assets: Vec<Asset>,
    hits: usize,
    pub(crate) budget: GeometryBudget,
    transforms: Vec<Instance>,
    copies: std::collections::HashMap<NodeId, Vec<Instance>>,
    pub(crate) revision: u64,
    instances: Vec<Instance>,
}

impl Asset {
    pub(crate) fn fallback(&self, index: usize) -> &Mesh {
        self.proxies
            .as_ref()
            .and_then(|v| v[index].as_ref())
            .map_or(&self.meshes[index], |p| &p.mesh)
    }
}
impl Models {
    pub(crate) fn mesh(&self, asset: usize, primitive: usize) -> &Mesh {
        let a = self
            .assets
            .iter()
            .find(|a| a.id == asset)
            .expect("live model");
        if let Some(index) = primitive.checked_sub(a.meshes.len()) {
            a.fallback(index)
        } else {
            &a.meshes[primitive]
        }
    }
    pub(crate) fn live(&self, scene_id: usize) -> impl Iterator<Item = &Asset> {
        self.assets
            .iter()
            .filter(move |a| self.scene == Some(scene_id) && !a.roots.is_empty())
    }
    fn attach(&mut self, scene: &mut Scene, index: usize) -> NodeId {
        let id = scene.revision().0;
        if self.scene != Some(id) {
            self.copies.clear();
            for a in &mut self.assets {
                a.roots.clear();
            }
            self.scene = Some(id);
        }
        let asset = &mut self.assets[index];
        let root = scene.add(Object::group().named(&asset.key));
        asset.roots.push(root);
        root
    }
    fn cached(&mut self, scene: &mut Scene, key: &str) -> Option<NodeId> {
        let index = self.assets.iter().position(|a| a.key == key)?;
        self.hits += 1;
        Some(self.attach(scene, index))
    }
    pub(crate) fn sync(
        &mut self,
        scene: &mut Scene,
        renderer: &mut DrivenRenderer,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
    ) -> Result<SyncStats, String> {
        let mut stats = SyncStats::default();
        let current = self.scene == Some(scene.revision().0);
        renderer.retain_models(|id| {
            current
                && self
                    .assets
                    .iter()
                    .any(|a| a.id == id && !a.roots.is_empty())
        });
        if !current {
            return Ok(stats);
        }
        for asset in self
            .assets
            .iter()
            .filter(|a| a.proxies.is_none() && !a.roots.is_empty())
        {
            self.transforms.clear();
            for &root in &asset.roots {
                if scene.is_visible(root) {
                    let world = scene.world_matrix(root);
                    if let Some(copies) = self.copies.get(&root) {
                        if world == Mat4::IDENTITY {
                            self.transforms.extend_from_slice(copies);
                        } else {
                            self.transforms.extend(copies.iter().map(|i| Instance {
                                matrix: (world * Mat4::from_cols_array(&i.matrix)).to_cols_array(),
                                ..*i
                            }));
                        }
                    } else {
                        self.transforms.push(Instance {
                            matrix: world.to_cols_array(),
                            color: [255; 4],
                        });
                    }
                }
            }
            for (primitive, mesh) in asset.meshes.iter().enumerate() {
                let key = Key::Model {
                    asset: asset.id,
                    primitive,
                };
                if !renderer.has_key(key) {
                    if self.transforms.is_empty() {
                        continue;
                    }
                    // Imported assets only have one detail level.
                    renderer.upload_key(device, queue, key, mesh, mesh)?;
                }
                self.instances.clear();
                self.instances.extend(self.transforms.iter().map(|root| {
                    let mut row = *root;
                    if row.color[3] == 255 {
                        row.color[3] = asset.materials[primitive].0;
                    }
                    if mesh.transform != Mat4::IDENTITY {
                        row.matrix =
                            (Mat4::from_cols_array(&root.matrix) * mesh.transform).to_cols_array();
                    }
                    row
                }));
                stats.add(renderer.sync_key(device, queue, key, &self.instances, None)?);
            }
        }
        Ok(stats)
    }
}

impl App {
    /// Install an indexed mesh in the model cache. Repeating a key adds a
    /// placement of the original data, just like [Self::load_bytes].
    pub fn add_mesh(&mut self, key: &str, mesh: Mesh) -> Result<NodeId, String> {
        if let Some(root) = self.models.cached(&mut self.scene, key) {
            return Ok(root);
        }
        if mesh.vertices.is_empty()
            || mesh.indices.is_empty()
            || mesh.indices.len() > u32::MAX as usize
            || mesh.vertices.len() > u32::MAX as usize
            || !mesh.indices.len().is_multiple_of(3)
            || mesh
                .indices
                .iter()
                .any(|&v| v as usize >= mesh.vertices.len())
            || !mesh.transform.is_finite()
            || mesh.vertices.iter().any(|v| {
                !v.position
                    .iter()
                    .chain(&v.normal)
                    .chain(&v.uv)
                    .all(|x| x.is_finite())
                    || v.normal == [0.; 3]
            })
        {
            return Err("Expected finite indexed geometry with nonzero normals".into());
        }
        self.install(key, vec![mesh])
    }

    /// Replace one model placement with a batch in the root's local space.
    /// Each primitive retains its base material unless an instance overrides it.
    /// Empty input hides the batch. The storage is reused on subsequent calls.
    pub fn set_mesh_instances(
        &mut self,
        root: NodeId,
        instances: &[Instance],
    ) -> Result<(), String> {
        let models = &mut self.models;
        if models.scene != Some(self.scene.revision().0) {
            return Err("Expected a live model root".into());
        }
        let asset = models
            .assets
            .iter()
            .find(|a| a.roots.contains(&root))
            .ok_or("Expected a live model root")?;
        if asset.proxies.is_some() {
            return Err("Instance batches require a non-paged model".into());
        }
        if instances.iter().any(|i| {
            !Mat4::from_cols_array(&i.matrix).is_finite()
                || (i.color[3] != 255 && i.color[3] as usize >= self.materials.len())
        }) {
            return Err("Expected finite transforms and valid material IDs".into());
        }
        let rows = models.copies.entry(root).or_default();
        rows.clear();
        rows.extend_from_slice(instances);
        models.revision = models.revision.wrapping_add(1);
        Ok(())
    }

    /// Prepare a two-level hierarchy for every placement of this model.
    /// Simplification runs synchronously once, so call this during loading.
    pub fn virtualize(&mut self, root: NodeId) -> Result<(), String> {
        let asset = self
            .models
            .assets
            .iter_mut()
            .find(|a| self.models.scene == Some(self.scene.revision().0) && a.roots.contains(&root))
            .ok_or("Expected a live model root")?;
        if asset
            .roots
            .iter()
            .any(|id| self.models.copies.contains_key(id))
        {
            return Err("This model already has instance batches".into());
        }
        if asset.proxies.is_none() {
            // A fresh ID retires full-detail batches built before this opt-in
            // on every view, including views with unchanged scene revisions.
            let id = NEXT_ASSET
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_add(1))
                .map_err(|_| "model IDs exhausted")?;
            asset.proxies = Some(
                asset
                    .meshes
                    .iter()
                    .map(crate::virtual_geometry::simplify::proxy)
                    .collect(),
            );
            asset.id = id;
        }
        Ok(())
    }

    /// Load the initial pose of a GLB. Native paths are relative to the process
    /// directory. The browser resolves URLs relative to the document.
    /// Loading the same key again adds a new node without reading the file.
    pub async fn load(&mut self, path: &str) -> Result<NodeId, String> {
        if let Some(root) = self.models.cached(&mut self.scene, path) {
            return Ok(root);
        }
        let model = read(path).await.map_err(|e| format!("{path}: {e}"))?;
        self.install(path, model.into_meshes())
    }

    /// Load embedded bytes, using the same per-app key space as load().
    /// A key identifies immutable content, so use a new key for new bytes.
    pub fn load_bytes(&mut self, key: &str, bytes: &[u8]) -> Result<NodeId, String> {
        if let Some(root) = self.models.cached(&mut self.scene, key) {
            return Ok(root);
        }
        let model = decode(bytes).map_err(|e| format!("{key}: {e}"))?;
        self.install(key, model.into_meshes())
    }

    fn install(&mut self, key: &str, meshes: Vec<Mesh>) -> Result<NodeId, String> {
        // Reserve all material IDs before mutating the scene or the palette.
        let mut palette = Vec::new();
        let mut materials = Vec::with_capacity(meshes.len());
        for mesh in &meshes {
            let material = StandardMaterial::from(&mesh.material);
            let local = if let Some(i) = palette.iter().position(|m| m == &material) {
                i
            } else {
                if self.materials.len() + palette.len() >= MAX_MATERIALS {
                    return Err(format!(
                        "{key} would exceed the {MAX_MATERIALS} material limit"
                    ));
                }
                palette.push(material);
                palette.len() - 1
            };
            materials.push(MaterialId((self.materials.len() + local) as u8));
        }
        let id = NEXT_ASSET
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_add(1))
            .map_err(|_| "model IDs exhausted")?;
        self.materials.extend(palette);
        let index = self.models.assets.len();
        self.models.assets.push(Asset {
            id,
            key: key.to_owned(),
            meshes,
            materials,
            roots: vec![],
            proxies: None,
        });
        Ok(self.models.attach(&mut self.scene, index))
    }

    /// Access a primitive's shared material through any of its root nodes.
    pub fn model_material(&self, root: NodeId, primitive: usize) -> Option<MaterialId> {
        if self.models.scene != Some(self.scene.revision().0) {
            return None;
        }
        self.models
            .assets
            .iter()
            .find(|a| a.roots.contains(&root))?
            .materials
            .get(primitive)
            .copied()
    }
    pub fn model_stats(&self) -> ModelStats {
        let models = &self.models;
        ModelStats {
            assets: models.assets.len(),
            primitives: models.assets.iter().map(|a| a.meshes.len()).sum(),
            placements: if models.scene == Some(self.scene.revision().0) {
                models.assets.iter().map(|a| a.roots.len()).sum()
            } else {
                0
            },
            cache_hits: models.hits,
        }
    }

    /// Start async setup on the host thread. Call run() or show() at the end
    /// of the future. A browser startup error is reported on the page.
    #[cfg(all(feature = "app", not(any(target_os = "android", target_os = "ios"))))]
    pub fn launch(setup: impl Future<Output = crate::AppResult> + 'static) -> crate::AppResult {
        #[cfg(not(target_arch = "wasm32"))]
        {
            pollster::block_on(setup)
        }
        #[cfg(target_arch = "wasm32")]
        {
            wasm_bindgen_futures::spawn_local(async move {
                if let Err(message) = setup.await {
                    if let Some(doc) = web_sys::window().and_then(|w| w.document()) {
                        if let Some(output) = doc.get_element_by_id("error") {
                            output.set_text_content(Some(&message));
                        }
                        if let Ok(Some(canvas)) = doc.query_selector("canvas") {
                            let _ = canvas.set_attribute("data-error", &message);
                        }
                    }
                    web_sys::console::error_1(&message.into());
                }
            });
            Ok(())
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) async fn read(path: &str) -> Decoded {
    use std::{
        io::Read,
        sync::{Arc, Mutex},
        task::{Poll, Waker},
    };
    fn load(path: &str) -> Decoded {
        let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
        let meta = file.metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.len() > MAX_BYTES as u64 {
            return Err("Expected a regular GLB file of at most 128 MiB".into());
        }
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        file.take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        decode(&bytes)
    }
    // The state and waker share one mutex so completion cannot race registration.
    let path = path.to_owned();
    let shared = Arc::new(Mutex::new((None, None::<Waker>)));
    let worker = shared.clone();
    std::thread::Builder::new()
        .name("tide3d-model".into())
        .spawn(move || {
            let result = std::panic::catch_unwind(|| load(&path))
                .unwrap_or_else(|_| Err("Model decoder panicked".into()));
            let waker = {
                let mut state = worker.lock().unwrap();
                state.0 = Some(result);
                state.1.take()
            };
            if let Some(w) = waker {
                w.wake()
            }
        })
        .map_err(|e| e.to_string())?;
    std::future::poll_fn(|cx| {
        let mut state = shared.lock().unwrap();
        if let Some(result) = state.0.take() {
            return Poll::Ready(result);
        }
        state.1 = Some(cx.waker().clone());
        Poll::Pending
    })
    .await
}

#[cfg(target_arch = "wasm32")]
pub(crate) async fn read(path: &str) -> Decoded {
    use wasm_bindgen::{JsCast, JsValue};
    use wasm_bindgen_futures::JsFuture;
    let error = |e: JsValue| format!("Web request failed ({e:?})");
    let window = web_sys::window().ok_or("Missing browser window")?;
    let response = JsFuture::from(window.fetch_with_str(path))
        .await
        .map_err(error)?
        .dyn_into::<web_sys::Response>()
        .map_err(error)?;
    if !response.ok() {
        return Err(format!("HTTP {}", response.status()));
    }
    if response
        .headers()
        .get("content-length")
        .map_err(error)?
        .and_then(|s| s.parse::<u64>().ok())
        .is_some_and(|n| n > MAX_BYTES as u64)
    {
        return Err("GLB larger than 128 MiB".into());
    }
    let data = JsFuture::from(response.array_buffer().map_err(error)?)
        .await
        .map_err(error)?;
    let bytes = js_sys::Uint8Array::new(&data);
    if bytes.length() as usize > MAX_BYTES {
        return Err("GLB larger than 128 MiB".into());
    }
    decode(&bytes.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    const GLB: &[u8] = include_bytes!("../examples/data/reef.glb");
    #[test]
    fn reuse_and_rollback() {
        let mut app = App::new();
        let before = app.scene.revision();
        assert!(app.load_bytes("fish", b"broken").is_err());
        assert_eq!(app.scene.revision(), before);
        assert_eq!(app.model_stats(), ModelStats::default());
        let a = app.load_bytes("fish", GLB).unwrap();
        let b = app.load_bytes("fish", &[]).unwrap();
        assert_ne!(a, b);
        assert_eq!(app.model_stats().cache_hits, 1);
        assert_eq!(app.model_stats().placements, 2);
        assert!(app.model_material(a, 0).is_some());
        assert_eq!(app.model_material(a, 0), app.model_material(b, 0));
        app.scene = Scene::new();
        assert_eq!(app.model_stats().placements, 0);
        assert!(app.model_material(a, 0).is_none());
        assert!(app.load_bytes("fish", GLB).is_ok());
        assert_eq!(app.model_stats().placements, 1);
    }
    #[test]
    fn capacity_is_transactional() {
        let mut app = App::new();
        for _ in 0..MAX_MATERIALS {
            app.add_material(StandardMaterial::new());
        }
        let before = app.scene.revision();
        assert!(app.load_bytes("full", GLB).is_err());
        assert_eq!(app.scene.revision(), before);
        assert_eq!(app.model_stats(), ModelStats::default());
    }
    #[test]
    fn file_errors_allow_retry() {
        let mut app = App::new();
        assert!(pollster::block_on(app.load("does-not-exist.glb")).is_err());
        let key = concat!(env!("CARGO_MANIFEST_DIR"), "/examples/data/reef.glb");
        let a = pollster::block_on(app.load(key)).unwrap();
        let b = pollster::block_on(app.load(key)).unwrap();
        assert_ne!(a, b);
        assert_eq!(app.model_stats().cache_hits, 1);
    }
}

#[cfg(test)]
#[test]
fn model_batches_are_scoped_to_a_root_and_view_revision() {
    use crate::Geometry;
    let mut app = App::new();
    let a = app.add_mesh("shape", Geometry::Sphere.mesh()).unwrap();
    let b = app.add_mesh("shape", Geometry::Sphere.mesh()).unwrap();
    app.set_mesh_instances(a, &[Instance::new(0xffaa10); 3])
        .unwrap();
    assert_eq!(app.models.revision, 1);
    assert!(app.virtualize(b).is_err());
    assert!(!app.models.copies.contains_key(&b));
    assert!(
        app.set_mesh_instances(a, &[Instance::new(0).at(f32::NAN, 0., 0.)])
            .is_err()
    );
    assert_eq!(app.models.copies[&a].len(), 3);
    app.set_mesh_instances(a, &[]).unwrap();
    assert_eq!(app.models.revision, 2);
    app.scene = Scene::new();
    assert!(app.set_mesh_instances(b, &[]).is_err());
}
