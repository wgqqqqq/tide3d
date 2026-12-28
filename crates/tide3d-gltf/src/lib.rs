//! GPU-independent GLB 2.0 assets. Load from memory, sample in place, then
//! hand the resulting triangle lists to a renderer on any host.
#![forbid(unsafe_code)]

mod decode;
mod pose;
mod primitive;

use decode::Decoder;
pub use decode::decode_embedded_image;
pub use pose::{Channel, PoseNode, Skeleton};
use pose::{Hierarchy, Skin, Track};
pub use primitive::BindVertex;
use primitive::Part;
use tide3d_core::{Mat4, Mesh};

/// An animation in source order. Unnamed clips receive the name "Animation N"
/// with their zero-based index. Duplicate names can be addressed by index.
pub struct AnimationClip {
    pub name: String,
    pub duration: f32,
    tracks: Vec<Track>,
}

/// An owned instance of the default scene (or the first scene) and its clips.
/// Images are shared across primitives. No file handles or global caches survive
/// loading, and independent models can sample the same clip at different times.
pub struct Model {
    nodes: Hierarchy,
    skins: Vec<Skin>,
    parts: Vec<Part>,
    meshes: Vec<Mesh>,
    clips: Vec<AnimationClip>,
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
        let mut clips = Vec::new();
        for animation in doc.animations() {
            let name = animation
                .name()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("Animation {}", animation.index()));
            let tracks = Track::read(animation, &doc, &mut decoder)
                .map_err(|e| format!("animation {name}: {e}"))?;
            let duration = tracks.iter().map(Track::end).fold(0., f32::max);
            clips.push(AnimationClip {
                name,
                duration,
                tracks,
            });
        }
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
            clips,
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

    pub fn clips(&self) -> &[AnimationClip] {
        &self.clips
    }

    pub fn clip_index(&self, name: &str) -> Result<usize, String> {
        let mut found = self
            .clips
            .iter()
            .enumerate()
            .filter(|(_, c)| c.name == name);
        let (index, _) = found
            .next()
            .ok_or_else(|| format!("unknown animation {name}"))?;
        if found.next().is_some() {
            return Err(format!("ambiguous animation {name}"));
        }
        Ok(index)
    }

    /// End time of the first clip in seconds. Static assets return zero.
    pub fn duration(&self) -> f32 {
        self.clips.first().map_or(0., |c| c.duration)
    }

    /// Seek to an absolute time in seconds, clamped to the clip. Nothing loops
    /// implicitly. Successful samples reuse the pose, palette and vertex buffers.
    pub fn sample(&mut self, seconds: f32) -> Result<(), String> {
        self.sample_pose(seconds)?;
        self.deform()
    }

    /// Evaluate a single clip at an absolute, clamped time in seconds.
    pub fn sample_clip(&mut self, index: usize, seconds: f32) -> Result<(), String> {
        self.pose(index, seconds, None)?;
        self.deform()
    }

    /// Blend local translations, scales and rotations before resolving parents.
    /// Weight is the contribution of the second clip, between zero and one.
    pub fn sample_blend(
        &mut self,
        from: (usize, f32),
        to: (usize, f32),
        weight: f32,
    ) -> Result<(), String> {
        if !(0.0..=1.0).contains(&weight) {
            return Err("expected animation weight in 0..=1".into());
        }
        self.pose(to.0, to.1, Some((from.0, from.1, weight)))?;
        self.deform()
    }

    fn deform(&mut self) -> Result<(), String> {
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
        Some(skin.skeleton(
            &self.nodes,
            self.clips.first().map_or(&[], |c| c.tracks.as_slice()),
        ))
    }

    pub fn skeleton_for_clip(&self, skin: usize, clip: usize) -> Option<Skeleton<'_>> {
        Some(
            self.skins
                .get(skin)?
                .skeleton(&self.nodes, &self.clips.get(clip)?.tracks),
        )
    }

    /// Joint world transforms multiplied by inverse bind matrices.
    pub fn palette(&self, index: usize) -> Option<&[Mat4]> {
        self.skins.get(index).map(|s| s.palette.as_slice())
    }

    /// Update joint palettes and rigid transforms without deforming vertices.
    /// For GPU skinning. Skinned CPU vertices stay at the last full sample.
    pub fn sample_pose(&mut self, seconds: f32) -> Result<(), String> {
        if !self.clips.is_empty() {
            return self.pose(0, seconds, None);
        }
        if !seconds.is_finite() {
            return Err("animation time must be finite".into());
        }
        self.nodes.sample(&[], 0., None)?;
        self.update()
    }

    fn pose(
        &mut self,
        index: usize,
        time: f32,
        blend: Option<(usize, f32, f32)>,
    ) -> Result<(), String> {
        let clip = |index: usize, time: f32| -> Result<(&[Track], f32), String> {
            if !time.is_finite() {
                return Err("animation time must be finite".into());
            }
            let clip = self.clips.get(index).ok_or("invalid animation index")?;
            Ok((&clip.tracks, time.clamp(0., clip.duration)))
        };
        let (tracks, time) = clip(index, time)?;
        let old = blend
            .map(|(index, t, w)| clip(index, t).map(|(keys, t)| (keys, t, w)))
            .transpose()?;
        self.nodes.sample(tracks, time, old)?;
        self.update()
    }

    fn update(&mut self) -> Result<(), String> {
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
