use tide3d::{Mat4, Scene, Vec3};
const DATA: &[u8] = include_bytes!("../examples/data/scene.json");

#[test]
fn world_matrices_match_three() {
    let mut scene = Scene::from_three_json(DATA).unwrap();
    let reference: Vec<[f64; 16]> =
        serde_json::from_slice(include_bytes!("../examples/data/scene.json.world")).unwrap();
    let boxes = scene.instances();
    assert_eq!(boxes.len(), reference.len());
    assert_eq!(boxes.len(), 898);
    let error = boxes
        .iter()
        .zip(reference)
        .flat_map(|(instance, world)| instance.matrix.into_iter().zip(world))
        .map(|(a, b)| (a as f64 - b).abs())
        .fold(0., f64::max);
    println!("{} matrices, max |delta| = {error:.3e}", boxes.len());
    assert!(error < 1e-5);
}

#[test]
fn moving_the_boat_preserves_unrelated_instances() {
    let mut scene = Scene::from_three_json(DATA).unwrap();
    let boat = scene.find("Sailboat").unwrap();
    let before = scene.instances().to_vec();
    let start = scene.local(boat);
    scene.set_local(boat, Mat4::from_translation(Vec3::X) * start);
    let changed = before
        .iter()
        .zip(scene.instances())
        .filter(|(a, b)| a != b)
        .count();
    assert_eq!(changed, 47);
    scene.set_visible(boat, false);
    assert_eq!(scene.instances().len(), before.len() - changed);
    scene.set_local(boat, start);
    scene.set_visible(boat, true);
    assert_eq!(scene.instances(), before);
}

#[test]
fn unsupported_geometry_is_rejected() {
    let data = std::str::from_utf8(DATA)
        .unwrap()
        .replacen("BoxGeometry", "SphereGeometry", 1);
    assert!(Scene::from_three_json(data.as_bytes()).is_err());
}
