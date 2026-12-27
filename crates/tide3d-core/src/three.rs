use super::{Mat4, NodeId, Scene};
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Deserialize)]
struct Export {
    geometries: Vec<Geometry>,
    materials: Vec<Material>,
    object: Object,
}
#[derive(Deserialize)]
struct Geometry {
    uuid: String,
    r#type: String,
    width: f32,
    height: f32,
    depth: f32,
}
#[derive(Deserialize)]
struct Material {
    uuid: String,
    r#type: String,
    color: u32,
    #[serde(default)]
    transparent: bool,
}
#[derive(Deserialize)]
struct Object {
    r#type: String,
    #[serde(default)]
    name: String,
    matrix: [f32; 16],
    visible: Option<bool>,
    geometry: Option<String>,
    material: Option<String>,
    #[serde(default)]
    children: Vec<Object>,
}

impl Scene {
    /// Import the trusted three.js fixture subset (Scene, Group, Mesh, one unit
    /// BoxGeometry and opaque MeshStandardMaterial base colors). Other fields
    /// such as texture maps and PBR parameters are ignored.
    pub fn from_three_json(bytes: &[u8]) -> Result<Self, String> {
        let doc: Export = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
        let [geo] = doc.geometries.as_slice() else {
            return Err("expected one geometry".into());
        };
        if geo.r#type != "BoxGeometry" || [geo.width, geo.height, geo.depth] != [1.; 3] {
            return Err("only unit BoxGeometry is supported".into());
        }
        let mut palette = HashMap::new();
        for m in doc.materials {
            if m.r#type != "MeshStandardMaterial" || m.transparent {
                return Err("only opaque MeshStandardMaterial is supported".into());
            }
            let [_, r, g, b] = m.color.to_be_bytes();
            palette.insert(m.uuid, [r, g, b]);
        }
        let mut scene = Self::new();
        scene.import_node(doc.object, None, &geo.uuid, &palette)?;
        Ok(scene)
    }
    fn import_node(
        &mut self,
        obj: Object,
        parent: Option<NodeId>,
        geometry: &str,
        colors: &HashMap<String, [u8; 3]>,
    ) -> Result<(), String> {
        let local = Mat4::from_cols_array(&obj.matrix);
        let id = match obj.r#type.as_str() {
            "Scene" | "Group" => self.group(parent, obj.name, local),
            "Mesh" => {
                if obj.geometry.as_deref() != Some(geometry) {
                    return Err("unknown geometry".into());
                }
                let key = obj.material.ok_or("missing material")?;
                let color = *colors.get(&key).ok_or("unknown material")?;
                self.cube(parent, obj.name, local, color)
            }
            kind => return Err(format!("unsupported node {kind}")),
        };
        self.set_visible(id, obj.visible.unwrap_or(true));
        for child in obj.children {
            self.import_node(child, Some(id), geometry, colors)?;
        }
        Ok(())
    }
}
