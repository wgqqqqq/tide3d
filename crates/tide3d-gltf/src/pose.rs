use super::decode::Decoder;
use gltf::{
    Document,
    accessor::{DataType::*, Dimensions},
    animation::{Interpolation, Property, util::ReadOutputs},
};
use tide3d_core::{Mat4, Quat, Vec3};

fn unit(rotation: [f32; 4]) -> Result<Quat, String> {
    let q = Quat::from_array(rotation);
    if !q.is_finite() || (q.length_squared() - 1.).abs() > 0.01 {
        return Err("expected a unit quaternion".into());
    }
    Ok(q.normalize())
}

fn affine(m: Mat4) -> bool {
    m.is_finite() && m.row(3).to_array() == [0., 0., 0., 1.]
}

struct Node {
    parent: Option<usize>,
    active: bool,
    matrix: Option<Mat4>,
    translation: Vec3,
    rotation: Quat,
    scale: Vec3,
    world: Mat4,
}

#[derive(Clone, Copy)]
struct Local {
    translation: Vec3,
    rotation: Quat,
    scale: Vec3,
}
impl Local {
    fn rest(n: &Node) -> Self {
        Self {
            translation: n.translation,
            rotation: n.rotation,
            scale: n.scale,
        }
    }
    fn evaluate(buffer: &mut [Self], nodes: &[Node], tracks: &[Track], time: f32) {
        for (local, node) in buffer.iter_mut().zip(nodes) {
            *local = Self::rest(node);
        }
        for track in tracks {
            track.apply(&mut buffer[track.node], time);
        }
    }
}

pub(super) struct Hierarchy {
    current: Vec<Local>,
    previous: Vec<Local>,
    nodes: Vec<Node>,
    order: Vec<usize>,
}

impl Hierarchy {
    pub fn new(doc: &Document) -> Result<Self, String> {
        let scene = doc
            .default_scene()
            .or_else(|| doc.scenes().next())
            .ok_or("no glTF scene")?;
        let mut nodes = Vec::new();
        for n in &doc.as_json().nodes {
            let matrix = n.matrix.map(|m| Mat4::from_cols_array(&m));
            if matrix.is_some_and(|m| {
                !affine(m) || n.translation.is_some() || n.rotation.is_some() || n.scale.is_some()
            }) {
                return Err("invalid node matrix or mixed matrix and TRS".into());
            }
            nodes.push(Node {
                parent: None,
                active: false,
                matrix,
                translation: Vec3::from_array(n.translation.unwrap_or_default()),
                rotation: unit(n.rotation.unwrap_or_default().0)?,
                scale: Vec3::from_array(n.scale.unwrap_or([1.; 3])),
                world: Mat4::IDENTITY,
            });
        }
        for n in doc.nodes() {
            for child in n.children() {
                if nodes[child.index()].parent.replace(n.index()).is_some() {
                    return Err("node has multiple parents".into());
                }
            }
        }
        for root in scene.nodes() {
            let node = &mut nodes[root.index()];
            if node.parent.is_some() || node.active {
                return Err("invalid or repeated scene root".into());
            }
            node.active = true;
        }
        // Parent-first breadth-first order. No recursion for deep skeletons.
        let mut order: Vec<_> = (0..nodes.len())
            .filter(|&i| nodes[i].parent.is_none())
            .collect();
        let mut i = 0;
        while i < order.len() {
            let parent = order[i];
            if let Some(children) = &doc.as_json().nodes[parent].children {
                for child in children {
                    nodes[child.value()].active = nodes[parent].active;
                    order.push(child.value());
                }
            }
            i += 1;
        }
        if order.len() != nodes.len() {
            return Err("node hierarchy contains a cycle".into());
        }
        let current = nodes.iter().map(Local::rest).collect();
        Ok(Self {
            current,
            previous: Vec::new(),
            nodes,
            order,
        })
    }

    pub fn active(&self, i: usize) -> bool {
        self.nodes[i].active
    }

    pub fn world(&self, i: usize) -> Mat4 {
        self.nodes[i].world
    }

    pub fn sample(
        &mut self,
        tracks: &[Track],
        time: f32,
        blend: Option<(&[Track], f32, f32)>,
    ) -> Result<(), String> {
        // Restore every missing channel from the immutable bind pose, even on a hard cut.
        Local::evaluate(&mut self.current, &self.nodes, tracks, time);
        if let Some((old, t, weight)) = blend {
            if self.previous.is_empty() {
                self.previous.clone_from(&self.current);
            }
            Local::evaluate(&mut self.previous, &self.nodes, old, t);
            for (dst, src) in self.current.iter_mut().zip(&self.previous) {
                dst.translation = src.translation.lerp(dst.translation, weight);
                dst.scale = src.scale.lerp(dst.scale, weight);
                dst.rotation = src.rotation.slerp(dst.rotation, weight).normalize();
            }
        }
        for &i in &self.order {
            let n = &self.nodes[i];
            let pose = self.current[i];
            let local = n.matrix.unwrap_or_else(|| {
                Mat4::from_scale_rotation_translation(pose.scale, pose.rotation, pose.translation)
            });
            let world = n.parent.map_or(local, |p| self.world(p) * local);
            if !world.is_finite() {
                return Err("invalid world matrix".into());
            }
            self.nodes[i].world = world;
        }
        Ok(())
    }
}

enum Keys {
    Translation(Vec<Vec3>),
    Rotation(Vec<Quat>),
    Scale(Vec<Vec3>),
}

pub(super) struct Track {
    node: usize,
    times: Vec<f32>,
    keys: Keys,
    step: bool,
}

impl Track {
    pub fn read(
        clip: gltf::Animation<'_>,
        doc: &Document,
        decoder: &mut Decoder<'_>,
    ) -> Result<Vec<Self>, String> {
        let mut tracks = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for channel in clip.channels() {
            let node = channel.target().node().index();
            let (slot, shape) = match channel.target().property() {
                Property::Translation => (0, Dimensions::Vec3),
                Property::Rotation => (1, Dimensions::Vec4),
                Property::Scale => (2, Dimensions::Vec3),
                Property::MorphTargetWeights => return Err("morph animation is unsupported".into()),
            };
            if doc.as_json().nodes[node].matrix.is_some() || !seen.insert((node, slot)) {
                return Err("invalid or repeated TRS target".into());
            }

            let sampler = channel.sampler();
            let step = match sampler.interpolation() {
                Interpolation::Linear => false,
                Interpolation::Step => true,
                _ => return Err("cubic animation is unsupported".into()),
            };
            let input = sampler.input();
            let output = sampler.output();
            if input.dimensions() != Dimensions::Scalar
                || input.data_type() != F32
                || input.normalized()
                || output.dimensions() != shape
                || output.data_type() != F32
                || output.normalized()
                || input.count() != output.count()
            {
                return Err("expected one FLOAT TRS value per animation time".into());
            }
            decoder.charge(input.count(), 20)?;
            let reader = channel.reader(|_| Some(decoder.bin));
            let times: Vec<f32> = reader
                .read_inputs()
                .ok_or("missing animation times")?
                .collect();
            if times.is_empty()
                || times.iter().any(|&t| !t.is_finite() || t < 0.)
                || times.windows(2).any(|p| p[0] >= p[1])
            {
                return Err("animation times must be nonnegative and strictly increasing".into());
            }
            let vector = |v| {
                let v = Vec3::from_array(v);
                v.is_finite().then_some(v).ok_or("invalid animation vector")
            };
            let keys = match reader.read_outputs().ok_or("missing TRS keys")? {
                ReadOutputs::Translations(v) => {
                    Keys::Translation(v.map(vector).collect::<Result<_, _>>()?)
                }
                ReadOutputs::Scales(v) => Keys::Scale(v.map(vector).collect::<Result<_, _>>()?),
                ReadOutputs::Rotations(v) => {
                    Keys::Rotation(v.into_f32().map(unit).collect::<Result<_, _>>()?)
                }
                _ => return Err("invalid animation output".into()),
            };
            tracks.push(Self {
                node,
                times,
                keys,
                step,
            });
        }
        Ok(tracks)
    }

    pub fn end(&self) -> f32 {
        self.times[self.times.len() - 1]
    }

    fn apply(&self, node: &mut Local, time: f32) {
        let next = self.times.partition_point(|&t| t <= time);
        let a = next.saturating_sub(1);
        let b = next.min(self.times.len() - 1);
        let t = if a == b || self.step {
            0.
        } else {
            (time - self.times[a]) / (self.times[b] - self.times[a])
        };
        match &self.keys {
            Keys::Translation(v) => node.translation = v[a].lerp(v[b], t),
            Keys::Scale(v) => node.scale = v[a].lerp(v[b], t),
            Keys::Rotation(v) => node.rotation = v[a].slerp(v[b], t).normalize(),
        }
    }
}

pub(super) struct Skin {
    pub index: usize,
    joints: Vec<usize>,
    inverse_bind: Vec<Mat4>,
    pub palette: Vec<Mat4>,
}

impl Skin {
    pub fn read(skin: gltf::Skin<'_>, decoder: &mut Decoder<'_>) -> Result<Self, String> {
        let count = skin.joints().len();
        if count == 0 || count > 65536 {
            return Err("unsupported skeleton size".into());
        }
        decoder.charge(count, size_of::<Mat4>() * 2 + size_of::<usize>())?;
        let joints = skin.joints().map(|j| j.index()).collect();
        let inverse_bind = if let Some(a) = skin.inverse_bind_matrices() {
            if a.count() != count
                || a.dimensions() != Dimensions::Mat4
                || a.data_type() != F32
                || a.normalized()
            {
                return Err("expected one FLOAT MAT4 inverse bind per joint".into());
            }
            let reader = skin.reader(|_| Some(decoder.bin));
            reader
                .read_inverse_bind_matrices()
                .ok_or("missing inverse binds")?
                .map(|v| Mat4::from_cols_array_2d(&v))
                .collect()
        } else {
            vec![Mat4::IDENTITY; count]
        };
        if inverse_bind.iter().any(|&m| !affine(m)) {
            return Err("invalid inverse bind matrix".into());
        }
        Ok(Self {
            index: skin.index(),
            joints,
            inverse_bind,
            palette: vec![Mat4::IDENTITY; count],
        })
    }

    pub fn check_scene(&self, nodes: &Hierarchy) -> Result<(), String> {
        if self.joints.iter().any(|&j| !nodes.active(j)) {
            return Err("skin references a joint outside its scene".into());
        }
        Ok(())
    }

    pub fn update(&mut self, nodes: &Hierarchy) -> Result<(), String> {
        for (i, m) in self.palette.iter_mut().enumerate() {
            *m = nodes.world(self.joints[i]) * self.inverse_bind[i];
            if !m.is_finite() {
                return Err("invalid skin matrix".into());
            }
        }
        Ok(())
    }
}

/// One TRS component, either constant or a borrowed animation channel.
#[derive(Clone, Copy, Debug)]
pub enum Channel<'a, T> {
    Constant(T),
    Keys {
        times: &'a [f32],
        values: &'a [T],
        step: bool,
    },
}

/// A node needed by a skin. A static matrix takes precedence over TRS.
#[derive(Debug)]
pub struct PoseNode<'a> {
    pub parent: Option<usize>,
    pub matrix: Option<Mat4>,
    pub translation: Channel<'a, Vec3>,
    pub rotation: Channel<'a, Quat>,
    pub scale: Channel<'a, Vec3>,
}

/// Parent indices refer to this compact array. Joint order matches the
/// primitive's vertex influences, even when the hierarchy has non-joint parents.
#[derive(Debug)]
pub struct Skeleton<'a> {
    pub nodes: Vec<PoseNode<'a>>,
    pub joints: Vec<(usize, Mat4)>,
}

impl Skin {
    pub(super) fn skeleton<'a>(&self, hierarchy: &Hierarchy, tracks: &'a [Track]) -> Skeleton<'a> {
        let mut required = vec![false; hierarchy.nodes.len()];
        for &joint in &self.joints {
            required[joint] = true;
        }
        for &index in hierarchy.order.iter().rev() {
            if required[index]
                && let Some(parent) = hierarchy.nodes[index].parent
            {
                required[parent] = true;
            }
        }
        let mut nodes = Vec::new();
        let mut slots = vec![None; required.len()];
        for &index in &hierarchy.order {
            if required[index] {
                let n = &hierarchy.nodes[index];
                slots[index] = Some(nodes.len());
                nodes.push(PoseNode {
                    parent: n.parent.map(|p| slots[p].unwrap()),
                    matrix: n.matrix,
                    translation: Channel::Constant(n.translation),
                    rotation: Channel::Constant(n.rotation),
                    scale: Channel::Constant(n.scale),
                });
            }
        }
        for track in tracks {
            let Some(slot) = slots[track.node] else {
                continue;
            };
            let node = &mut nodes[slot];
            let times = &track.times;
            let step = track.step;
            match &track.keys {
                Keys::Translation(values) => {
                    node.translation = Channel::Keys {
                        times,
                        values,
                        step,
                    }
                }
                Keys::Rotation(values) => {
                    node.rotation = Channel::Keys {
                        times,
                        values,
                        step,
                    }
                }
                Keys::Scale(values) => {
                    node.scale = Channel::Keys {
                        times,
                        values,
                        step,
                    }
                }
            }
        }
        let joints = self
            .joints
            .iter()
            .zip(&self.inverse_bind)
            .map(|(&joint, &bind)| (slots[joint].unwrap(), bind))
            .collect();
        Skeleton { nodes, joints }
    }
}
