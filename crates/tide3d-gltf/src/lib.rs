//! GPU-independent GLB 2.0 assets. Load from memory, sample in place, then
//! hand the resulting triangle lists to a renderer on any host.
#![forbid(unsafe_code)]

mod decode;
mod pose;
mod primitive;

use decode::Decoder;
pub use pose::{Channel, PoseNode, Skeleton};
use pose::{Hierarchy, Skin, Track};
pub use primitive::BindVertex;
use primitive::Part;
use tide3d_core::{Mat4, Mesh};

/// An owned instance of the default scene (or the first scene) and first clip.
/// Images are shared across primitives. No file handles or global caches survive
/// loading, and independent models can sample the same clip at different times.
pub struct Model {
    nodes: Hierarchy,
    skins: Vec<Skin>,
    parts: Vec<Part>,
    meshes: Vec<Mesh>,
    tracks: Vec<Track>,
    duration: f32,
}

impl Model {
    /// Decode a GLB with one embedded BIN chunk. The supported subset is opaque
    /// triangles, PNG or JPEG base color, four joint influences and LINEAR/STEP TRS.
    /// The initial pose is the first animation evaluated at zero seconds.
    pub fn from_glb(bytes: &[u8]) -> Result<Self, String> {
        let (doc, bin) = decode::parse(bytes)?;
        let mut decoder = Decoder::new(bin, doc.images().len());
        let nodes = Hierarchy::new(&doc)?;
        let skins = doc
            .skins()
            .map(|skin| Skin::read(skin, &mut decoder))
            .collect::<Result<Vec<_>, _>>()?;
        let tracks = Track::first_clip(&doc, &mut decoder)?;
        let duration = tracks.iter().map(Track::end).fold(0., f32::max);

        let mut parts = Vec::new();
        let mut meshes = Vec::new();
        for node in doc.nodes().filter(|n| nodes.active(n.index())) {
            let Some(mesh) = node.mesh() else { continue };
            let skin = node.skin().map(|s| s.index());
            if let Some(index) = skin {
                skins[index].check_scene(&nodes)?;
            }
            for primitive in mesh.primitives() {
                let (part, mesh) = Part::read(
                    &mut decoder,
                    node.index(),
                    skin.map(|i| &skins[i]),
                    primitive,
                )
                .map_err(|e| format!("node {} mesh {}: {e}", node.index(), mesh.index()))?;
                parts.push(part);
                meshes.push(mesh);
            }
        }
        if meshes.is_empty() {
            return Err("scene has no triangle primitives".into());
        }
        let mut model = Self {
            nodes,
            skins,
            parts,
            meshes,
            tracks,
            duration,
        };
        model.sample(0.)?;
        Ok(model)
    }

    /// One mesh per instantiated primitive. Rigid meshes keep their world
    /// transform. Skinned meshes contain world-space vertices and identity.
    pub fn meshes(&self) -> &[Mesh] {
        &self.meshes
    }

    /// Take the current pose and release the source tracks and CPU skinning data.
    pub fn into_meshes(self) -> Vec<Mesh> {
        self.meshes
    }

    /// End time in seconds. Static assets return zero.
    pub fn duration(&self) -> f32 {
        self.duration
    }

    /// Seek to an absolute time in seconds, clamped to the clip. Nothing loops
    /// implicitly. Successful samples reuse the pose, palette and vertex buffers.
    pub fn sample(&mut self, seconds: f32) -> Result<(), String> {
        self.sample_pose(seconds)?;
        for (part, mesh) in self.parts.iter().zip(&mut self.meshes) {
            part.deform(mesh, &self.skins)?;
        }
        Ok(())
    }

    /// Joint palette index and immutable rest vertices for a skinned primitive.
    /// Rigid and out-of-range mesh indices return None.
    pub fn skin_binding(&self, mesh: usize) -> Option<(usize, &[BindVertex])> {
        match self.parts.get(mesh)? {
            Part::Rigid(_) => None,
            Part::Deformed { skin, bind } => Some((*skin, bind)),
        }
    }

    /// Borrow the first clip and the parent-first hierarchy needed by one skin.
    /// Animated channels expose the original keys independent of the current pose.
    pub fn skeleton(&self, index: usize) -> Option<Skeleton<'_>> {
        let skin = self.skins.get(index)?;
        Some(skin.skeleton(&self.nodes, &self.tracks))
    }

    /// Joint world transforms multiplied by inverse bind matrices.
    pub fn palette(&self, index: usize) -> Option<&[Mat4]> {
        self.skins.get(index).map(|s| s.palette.as_slice())
    }

    /// Update joint palettes and rigid transforms without deforming vertices.
    /// For GPU skinning. Skinned CPU vertices stay at the last full sample.
    pub fn sample_pose(&mut self, seconds: f32) -> Result<(), String> {
        if !seconds.is_finite() {
            return Err("animation time must be finite".into());
        }
        let time = seconds.clamp(0., self.duration);
        self.nodes.sample(&self.tracks, time)?;
        for skin in &mut self.skins {
            skin.update(&self.nodes)?;
        }
        for (part, mesh) in self.parts.iter().zip(&mut self.meshes) {
            if let Part::Rigid(node) = part {
                mesh.transform = self.nodes.world(*node);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
#[test]
fn pose_only_updates_the_palette_and_preserves_cpu_geometry() {
    let mut model = Model::from_glb(include_bytes!("../../../examples/data/reef.glb")).unwrap();
    let (skin, bind) = model.skin_binding(0).unwrap();
    assert_eq!(bind.len(), model.meshes()[0].vertices.len());
    let initial = model.palette(skin).unwrap().to_vec();
    let vertices = model.meshes()[0].vertices.clone();
    let time = model.duration() * 0.25;
    model.sample_pose(time).unwrap();
    assert_ne!(model.palette(skin).unwrap(), initial);
    assert_eq!(model.meshes()[0].vertices, vertices);
    model.sample(time).unwrap();
    assert_ne!(model.meshes()[0].vertices, vertices);
    assert!(model.sample_pose(f32::NAN).is_err());
}
