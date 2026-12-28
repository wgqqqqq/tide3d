use super::Model;
use std::sync::Arc;
use tide3d_core::{Mat4, Vec3};

const REEF: &[u8] = include_bytes!("../../../examples/data/reef.glb");

#[test]
fn swim_updates_only_pose_and_reuses_allocations() {
    let mut model = Model::from_glb(REEF).unwrap();
    let original = model.meshes().to_vec();
    let address = model.meshes()[0].vertices.as_ptr();
    let skin = original[0].material.texture.as_ref().unwrap();
    assert_eq!(skin.rgba.len(), (skin.width * skin.height * 4) as usize);
    assert!(model.duration() > 0.);
    for fraction in [0.25, 0.55, 1.] {
        model.sample(model.duration() * fraction).unwrap();
        assert_eq!(model.meshes()[0].vertices.as_ptr(), address);
        assert!(Arc::ptr_eq(
            model.meshes()[0].material.texture.as_ref().unwrap(),
            skin
        ));
        for (m, old) in model.meshes().iter().zip(&original) {
            assert_eq!(m.indices, old.indices);
            assert_eq!(m.transform, Mat4::IDENTITY);
            for v in &m.vertices {
                assert!(v.position.iter().all(|v| v.is_finite()));
                assert!(Vec3::from_array(v.normal).is_normalized());
            }
        }
        if fraction < 1. {
            assert_ne!(original[0].vertices, model.meshes()[0].vertices);
        }
    }
    model.sample(-1.).unwrap();
    assert_eq!(original, model.meshes());
    assert!(model.sample(f32::NAN).is_err());
}

#[test]
fn textures_are_released_with_the_model() {
    for _ in 0..3 {
        let model = Model::from_glb(REEF).unwrap();
        let image = Arc::downgrade(model.meshes()[0].material.texture.as_ref().unwrap());
        drop(model);
        assert!(image.upgrade().is_none());
    }
}

// A non-indexed triangle under an animated parent. It needs no texture,
// weights or authored normals, exercising the independent rigid path.
const TRIANGLE: &str = r#"{
  "asset":{"version":"2.0"},
  "buffers":[{"byteLength":76}],
  "bufferViews":[{"buffer":0,"byteLength":76}],
  "accessors":[
    {"bufferView":0,"count":3,"componentType":5126,"type":"VEC3","min":[0,0,0],"max":[1,1,0]},
    {"bufferView":0,"byteOffset":36,"count":2,"componentType":5126,"type":"SCALAR","min":[0],"max":[2]},
    {"bufferView":0,"byteOffset":44,"count":2,"componentType":5126,"type":"VEC4"}
  ],
  "scenes":[{"nodes":[1]}],
  "nodes":[{"mesh":0,"translation":[1,0,0]},{"children":[0],"translation":[0,3,0]}],
  "meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],
  "animations":[{
    "channels":[{"sampler":0,"target":{"node":1,"path":"rotation"}}],
    "samplers":[{"input":1,"output":2,"interpolation":"LINEAR"}]
  }]
}"#;

fn triangle(json: &str) -> Vec<u8> {
    let bin: Vec<_> = [
        0.0f32, 0., 0., 1., 0., 0., 0., 1., 0., 0., 2., 0., 0., 0., 1., 0., 0., 1., 0.,
    ]
    .into_iter()
    .flat_map(f32::to_le_bytes)
    .collect();
    gltf::Glb {
        header: gltf::binary::Header {
            magic: *b"glTF",
            version: 2,
            length: 0,
        },
        json: json.as_bytes().into(),
        bin: Some(bin.into()),
    }
    .to_vec()
    .unwrap()
}

#[test]
fn parent_rotation_and_flat_shading() {
    let mut model = Model::from_glb(&triangle(TRIANGLE)).unwrap();
    assert_eq!(model.meshes()[0].indices, [0, 1, 2]);
    assert_eq!(model.meshes()[0].vertices[0].normal, [0., 0., 1.]);
    assert_eq!(model.duration(), 2.);
    for (time, expected) in [
        (1., Vec3::new(0., 4., 0.)),
        (3., Vec3::new(-1., 3., 0.)),
        (-1., Vec3::new(1., 3., 0.)),
    ] {
        model.sample(time).unwrap();
        let p = model.meshes()[0].transform.transform_point3(Vec3::ZERO);
        assert!(p.abs_diff_eq(expected, 1e-5), "{p} != {expected}");
    }
}

#[test]
fn step_preserves_previous_key() {
    let mut model = Model::from_glb(&triangle(&TRIANGLE.replace("LINEAR", "STEP"))).unwrap();
    let start = model.meshes()[0].transform;
    model.sample(1.999).unwrap();
    assert_eq!(model.meshes()[0].transform, start);
    model.sample(2.).unwrap();
    assert_ne!(model.meshes()[0].transform, start);
}

#[test]
fn invalid_ranges_references_and_formats_return_errors() {
    for (target, bad) in [
        (r#""POSITION":0"#, r#""POSITION":99"#),
        (r#""count":3"#, r#""count":0"#),
        (r#""count":2"#, r#""count":18446744073709551615"#),
        (r#""byteOffset":36"#, r#""byteOffset":18446744073709551615"#),
        (r#""type":"VEC3""#, r#""type":"VEC4""#),
        (r#""children":[0]"#, r#""children":[1]"#),
        (r#""node":1"#, r#""node":2"#),
        (r#""sampler":0"#, r#""sampler":2"#),
        (r#""output":2"#, r#""output":1"#),
        (r#""mesh":0"#, r#""mesh":1"#),
        (r#""attributes""#, r#""mode":1,"attributes""#),
        (r#""buffer":0"#, r#""buffer":1"#),
        ("LINEAR", "CUBICSPLINE"),
        ("rotation", "invalid"),
    ] {
        assert!(
            Model::from_glb(&triangle(&TRIANGLE.replace(target, bad))).is_err(),
            "{bad}"
        );
    }
    let mut file = triangle(TRIANGLE);
    for n in 0..file.len() {
        assert!(Model::from_glb(&file[..n]).is_err());
    }
    file[8..12].fill(0);
    assert!(Model::from_glb(&file).is_err());
}

#[test]
fn clip_view_retains_hierarchy_and_original_channels_across_seeks() {
    use crate::Channel;
    let mut model = Model::from_glb(REEF).unwrap();
    assert!(model.skeleton(1).is_none());
    let sample = |model: &Model| {
        let skin = model.skeleton(0).unwrap();
        assert_eq!(skin.joints.len(), 5);
        for (i, node) in skin.nodes.iter().enumerate() {
            assert!(node.parent.is_none_or(|p| p < i));
        }
        assert!(skin.joints.iter().all(|(i, _)| *i < skin.nodes.len()));
        skin.nodes
            .iter()
            .filter_map(|n| match n.rotation {
                Channel::Keys {
                    times,
                    values,
                    step: false,
                } => {
                    assert_eq!(times.len(), values.len());
                    Some(values.to_vec())
                }
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let initial = sample(&model);
    assert!(!initial.is_empty());
    model.sample_pose(0.73).unwrap();
    assert_eq!(initial, sample(&model));
}

#[test]
fn scout_restores_omitted_tracks_and_blends_before_parent_transforms() {
    let mut model = Model::from_glb(include_bytes!("../tests/data/scout.glb")).unwrap();
    assert_eq!(
        model
            .clips()
            .iter()
            .map(|c| (c.name.as_str(), c.duration))
            .collect::<Vec<_>>(),
        [("Idle", 2.), ("Walk", 1.), ("Wave", 1.6)]
    );
    assert_eq!(model.clip_index("Wave"), Ok(2));
    model.sample_clip(0, 0.).unwrap();
    let initial = model.palette(0).unwrap().to_owned();
    model.sample_clip(2, 0.4).unwrap();
    let raised = model.palette(0).unwrap().to_owned();
    assert_ne!(raised, initial);
    model.sample(0.).unwrap();
    assert_eq!(model.palette(0).unwrap(), initial);
    model.sample_blend((0, 0.), (2, 0.4), 0.5).unwrap();
    // The left shoulder turns 110 degrees around Z. An equal-weight
    // blend rotates the child forearm through 55 degrees without shrinking.
    let joint = model.palette(0).unwrap()[5];
    let expected = Mat4::from_rotation_z(55_f32.to_radians());
    assert!(
        joint
            .transform_vector3(Vec3::Y)
            .abs_diff_eq(expected.transform_vector3(Vec3::Y), 1e-5)
    );
    assert!((joint.determinant() - 1.).abs() < 1e-5);
    assert!(model.sample_blend((0, 0.), (2, 0.4), f32::NAN).is_err());
    assert!(model.sample_clip(3, 0.).is_err());
}

#[test]
fn validates_later_clips_and_resolves_unnamed_clips_by_source_index() {
    let mut doc: serde_json::Value = serde_json::from_str(TRIANGLE).unwrap();
    let animation = doc["animations"][0].clone();
    doc["animations"] = serde_json::json!([animation, animation, animation]);
    for i in [0, 1] {
        doc["animations"][i]["name"] = "Turn".into();
    }
    let model = Model::from_glb(&triangle(&doc.to_string())).unwrap();
    assert_eq!(model.clip_index("Animation 2"), Ok(2));
    assert!(model.clip_index("Turn").is_err());
    doc["animations"][2]["samplers"][0]["interpolation"] = "CUBICSPLINE".into();
    assert!(Model::from_glb(&triangle(&doc.to_string())).is_err());
    doc["animations"] = serde_json::json!([]);
    let mut model = Model::from_glb(&triangle(&doc.to_string())).unwrap();
    assert_eq!(model.duration(), 0.);
    assert!(model.clips().is_empty());
    assert!(model.sample(2.).is_ok());
}
