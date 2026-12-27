use super::{
    decode::Decoder,
    pose::{Hierarchy, Skin},
};
use gltf::{
    Primitive, Semantic,
    accessor::{DataType::*, Dimensions},
};
use tide3d_core::{Mat4, Material, Mesh, Vec3, Vertex};

fn material(decoder: &mut Decoder<'_>, source: gltf::Material<'_>) -> Result<Material, String> {
    let pbr = source.pbr_metallic_roughness();
    if source.alpha_mode() != gltf::material::AlphaMode::Opaque
        || source.normal_texture().is_some()
        || source.occlusion_texture().is_some()
        || source.emissive_texture().is_some()
        || source.emissive_factor() != [0.; 3]
        || pbr.metallic_roughness_texture().is_some()
    {
        return Err("expected opaque PBR factors and optional base color map".into());
    }
    let base_color = pbr.base_color_factor();
    let metallic = pbr.metallic_factor();
    let roughness = pbr.roughness_factor();
    if !base_color
        .into_iter()
        .chain([metallic, roughness])
        .all(|v| (0.0..=1.0).contains(&v))
    {
        return Err("PBR factors must be between 0 and 1".into());
    }
    let texture = if let Some(info) = pbr.base_color_texture() {
        if info.tex_coord() != 0 {
            return Err("only TEXCOORD_0 is supported".into());
        }
        Some(decoder.image(info.texture().source())?)
    } else {
        None
    };
    Ok(Material {
        base_color,
        metallic,
        roughness,
        texture,
    })
}

fn validate(p: &Primitive<'_>, count: usize, skinned: bool) -> Result<(), String> {
    if p.mode() != gltf::mesh::Mode::Triangles || p.morph_targets().next().is_some() {
        return Err("expected a triangle list without morph targets".into());
    }
    for (key, a) in p.attributes() {
        use Semantic::*;
        let shape = a.dimensions();
        let ty = a.data_type();
        let normalized = a.normalized();
        let float = ty == F32 && !normalized;
        let unit = float || (matches!(ty, U8 | U16) && normalized);
        let ok = match key {
            Positions | Normals => shape == Dimensions::Vec3 && float,
            TexCoords(0) => shape == Dimensions::Vec2 && unit,
            Joints(0) => {
                skinned && shape == Dimensions::Vec4 && matches!(ty, U8 | U16) && !normalized
            }
            Weights(0) => skinned && shape == Dimensions::Vec4 && unit,
            Tangents => shape == Dimensions::Vec4 && float,
            _ => false,
        };
        if !ok || a.count() != count {
            return Err(format!("invalid or unsupported vertex attribute {key:?}"));
        }
    }
    if p.indices().is_some_and(|a| {
        a.dimensions() != Dimensions::Scalar
            || !matches!(a.data_type(), U8 | U16 | U32)
            || a.normalized()
    }) {
        return Err("invalid index accessor".into());
    }
    Ok(())
}

#[derive(Clone, Copy)]
pub(super) struct BindVertex {
    position: Vec3,
    normal: Vec3,
    joints: [u16; 4],
    weights: [f32; 4],
}

impl BindVertex {
    fn deform(&self, palette: &[Mat4], vertex: &mut Vertex) -> Result<(), String> {
        let mut m = Mat4::ZERO;
        for (&index, &weight) in self.joints.iter().zip(&self.weights) {
            if weight != 0. {
                m += palette[index as usize] * weight;
            }
        }
        let position = m.transform_point3(self.position);
        let (x, y, z) = (
            m.x_axis.truncate(),
            m.y_axis.truncate(),
            m.z_axis.truncate(),
        );
        // Cofactors implement inverse-transpose of the blended linear map.
        // Only the sign of its determinant matters after normalization.
        let yz = y.cross(z);
        let det = x.dot(yz);
        let n = self.normal;
        let normal = (yz * n.x + z.cross(x) * n.y + x.cross(y) * n.z) * det.signum();
        if !position.is_finite() || !det.is_finite() || det == 0. {
            return Err("singular or non-finite skin transform".into());
        }
        vertex.position = position.to_array();
        vertex.normal = normal
            .try_normalize()
            .ok_or("invalid skinned normal")?
            .to_array();
        Ok(())
    }
}

pub(super) enum Part {
    Rigid(usize),
    Deformed { skin: usize, bind: Vec<BindVertex> },
}

impl Part {
    pub fn read(
        decoder: &mut Decoder<'_>,
        node: usize,
        skin: Option<&Skin>,
        p: Primitive<'_>,
    ) -> Result<(Self, Mesh), String> {
        let count = p
            .get(&Semantic::Positions)
            .ok_or("missing positions")?
            .count();
        validate(&p, count, skin.is_some())?;
        let material = material(decoder, p.material())?;
        let num_indices = p.indices().map_or(count, |a| a.count());
        if !num_indices.is_multiple_of(3) {
            return Err("incomplete triangle".into());
        }
        decoder.charge(1, size_of::<Part>() + size_of::<Mesh>())?;
        decoder.charge(num_indices, size_of::<u32>())?;
        decoder.charge(count, size_of::<Vertex>())?;
        let bin = decoder.bin;
        let reader = p.reader(|_| Some(bin));
        let mut indices: Vec<u32> = if p.indices().is_some() {
            reader
                .read_indices()
                .ok_or("invalid indices")?
                .into_u32()
                .collect()
        } else {
            (0..count as u32).collect()
        };
        if indices.iter().any(|&i| i as usize >= count) {
            return Err("triangle index outside vertex array".into());
        }
        let mut vertices = Vec::with_capacity(count);
        let mut normals = reader.read_normals();
        let mut uvs = reader.read_tex_coords(0).map(|t| t.into_f32());
        if material.texture.is_some() && uvs.is_none() {
            return Err("textured primitive requires TEXCOORD_0".into());
        }
        for position in reader.read_positions().ok_or("invalid positions")? {
            let uv = uvs.as_mut().and_then(Iterator::next).unwrap_or([0.; 2]);
            let normal = match &mut normals {
                Some(iter) => Vec3::from_array(iter.next().ok_or("missing normal")?)
                    .try_normalize()
                    .ok_or("invalid normal")?
                    .to_array(),
                None => [0.; 3],
            };
            if !position.into_iter().chain(uv).all(f32::is_finite) {
                return Err("non-finite position or UV".into());
            }
            vertices.push(Vertex {
                position,
                normal,
                uv,
            });
        }
        // Missing NORMAL means flat shading. Duplicate shared vertices so a
        // corner can have a different normal on each incident face.
        let flat = normals.is_none();
        if flat {
            decoder.charge(indices.len(), size_of::<Vertex>())?;
            vertices = indices.iter().map(|&i| vertices[i as usize]).collect();
            for face in vertices.as_chunks_mut::<3>().0 {
                let at = |i: usize| Vec3::from_array(face[i].position);
                let normal = (at(1) - at(0))
                    .cross(at(2) - at(0))
                    .try_normalize()
                    .ok_or("degenerate flat-shaded triangle")?
                    .to_array();
                for v in face {
                    v.normal = normal;
                }
            }
        }
        let part = if let Some(skin) = skin {
            decoder.charge(vertices.len(), size_of::<BindVertex>())?;
            let joints = reader.read_joints(0).ok_or("missing JOINTS_0")?.into_u16();
            let weights = reader
                .read_weights(0)
                .ok_or("missing WEIGHTS_0")?
                .into_f32();
            let influences: Vec<_> = joints.zip(weights).collect();
            let mut bind = Vec::with_capacity(vertices.len());
            for (i, v) in vertices.iter().enumerate() {
                let (joints, weights) = influences[if flat { indices[i] as usize } else { i }];
                let sum: f32 = weights.iter().sum();
                if joints.iter().any(|&j| j as usize >= skin.palette.len())
                    || sum <= 0.
                    || !weights.iter().all(|w| (0.0..=1.0).contains(w))
                {
                    return Err("invalid skin joint or weight".into());
                }
                bind.push(BindVertex {
                    position: Vec3::from_array(v.position),
                    normal: Vec3::from_array(v.normal),
                    joints,
                    weights: weights.map(|v| v / sum),
                });
            }
            Self::Deformed {
                skin: skin.index,
                bind,
            }
        } else {
            Self::Rigid(node)
        };
        if flat {
            for (i, index) in indices.iter_mut().enumerate() {
                *index = i as u32;
            }
        }
        Ok((
            part,
            Mesh {
                vertices,
                indices,
                material,
                transform: Mat4::IDENTITY,
            },
        ))
    }

    pub fn update(&self, mesh: &mut Mesh, nodes: &Hierarchy, skins: &[Skin]) -> Result<(), String> {
        match self {
            Self::Rigid(node) => mesh.transform = nodes.world(*node),
            Self::Deformed { skin, bind } => {
                for (v, src) in mesh.vertices.iter_mut().zip(bind) {
                    src.deform(&skins[*skin].palette, v)?;
                }
            }
        }
        Ok(())
    }
}
