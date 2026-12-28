//! Run via python3 tools/khronos.py to verify the pinned files before decoding.
use serde_json::{Value, json};
use std::{collections::BTreeSet, fs, path::Path, process::ExitCode};
use tide3d_core::Vec3;
use tide3d_gltf::Model;

const MANIFEST: &str = include_str!("../../../tools/khronos.json");

fn inspect(bytes: &[u8]) -> Result<Value, String> {
    let mut model = match Model::from_glb(bytes) {
        Ok(model) => model,
        Err(reason) => return Ok(json!({"reject":reason})),
    };
    let start = model.meshes().to_vec();
    let mut textures = BTreeSet::new();
    let mut pbr = BTreeSet::new();
    let mut skins = BTreeSet::new();
    let mut vertices = 0;
    let mut triangles = 0;
    let mut mirrored = 0;
    for (i, mesh) in start.iter().enumerate() {
        vertices += mesh.vertices.len();
        triangles += mesh.indices.len() / 3;
        mirrored += usize::from(mesh.transform.determinant() < 0.);
        if mesh.indices.is_empty()
            || !mesh.indices.len().is_multiple_of(3)
            || mesh
                .indices
                .iter()
                .any(|&ix| ix as usize >= mesh.vertices.len())
        {
            return Err(format!("bad triangle list at primitive {i}"));
        }
        let mat = &mesh.material;
        pbr.insert((mat.metallic.to_bits(), mat.roughness.to_bits()));
        if let Some(image) = &mat.texture {
            if image.rgba.len() != (image.width * image.height * 4) as usize
                || image
                    .rgba
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .all(|p| p == &image.rgba[..4])
            {
                return Err(format!("empty or constant texture at primitive {i}"));
            }
            textures.insert([image.width, image.height]);
        }
        if let Some((skin, bind)) = model.skin_binding(i) {
            let palette = model.palette(skin).ok_or("missing skin palette")?;
            skins.insert((skin, palette.len()));
            if bind.len() != mesh.vertices.len()
                || bind.iter().any(|b| {
                    (b.weights.iter().sum::<f32>() - 1.).abs() > 1e-5
                        || b.joints.iter().any(|&j| j as usize >= palette.len())
                })
            {
                return Err(format!("bad skin at primitive {i}"));
            }
        }
    }
    let mut rigid = false;
    let mut deformed = false;
    for t in [0., 0.25, 0.5, 0.75, 1.] {
        model.sample(t * model.duration())?;
        for (mesh, old) in model.meshes().iter().zip(&start) {
            if !mesh.transform.is_finite()
                || mesh.vertices.iter().any(|v| {
                    !Vec3::from_array(v.position).is_finite()
                        || !Vec3::from_array(v.normal).is_normalized()
                        || !v.uv.iter().all(|u| u.is_finite())
                })
            {
                return Err(format!("invalid vertex or transform at clip fraction {t}"));
            }
            rigid |= mesh.transform != old.transform;
            deformed |= mesh.vertices != old.vertices;
        }
    }
    model.sample(-1.)?;
    if model.meshes() != start {
        return Err("seeking back to the first pose changed the model".into());
    }
    let mut result = json!({
        "primitives":start.len(), "vertices":vertices, "triangles":triangles,
        "pbr_pairs":pbr.len(),
    });
    if !textures.is_empty() {
        result["texture_sizes"] = json!(textures);
    }
    if mirrored > 0 {
        result["mirrored"] = json!(mirrored);
    }
    if !skins.is_empty() {
        result["joints"] = json!(skins.iter().map(|s| s.1).sum::<usize>());
    }
    if model.duration() > 0. {
        result["first_clip_ms"] = json!((model.duration() * 1000.).round() as u32);
        result["deformed"] = json!(deformed);
        result["rigid_motion"] = json!(rigid);
    }
    Ok(result)
}

fn main() -> ExitCode {
    let manifest: Value = serde_json::from_str(MANIFEST).unwrap();
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/khronos");
    let mut failed = 0;
    let mut decoded = 0;
    let mut rejected = 0;
    let mut reports = Vec::new();
    for fixture in manifest["samples"].as_array().unwrap() {
        let name = fixture["name"].as_str().unwrap();
        let path = dir.join(format!("{name}.glb"));
        let observed = fs::read(&path)
            .map_err(|e| format!("{e}. Run python3 tools/khronos.py"))
            .and_then(|bytes| {
                if bytes.len() as u64 != fixture["bytes"].as_u64().unwrap() {
                    Err("unexpected GLB length".into())
                } else {
                    inspect(&bytes)
                }
            })
            .unwrap_or_else(|reason| json!({"error":reason}));
        let mut report = json!({"name":name,"observed":observed});
        if observed != fixture["expect"] || observed.get("error").is_some() {
            report["expected"] = fixture["expect"].clone();
            failed += 1;
        } else if observed.get("reject").is_some() {
            rejected += 1;
        } else {
            decoded += 1;
        }
        reports.push(report);
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "revision":manifest["revision"],"decoded":decoded,"expected_rejections":rejected,
            "failed":failed,"samples":reports
        }))
        .unwrap()
    );
    if failed == 0 && !reports.is_empty() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}
