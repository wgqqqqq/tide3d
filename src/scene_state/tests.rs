use super::*;
use crate::Vec3;

fn node(id: u32, parent: Option<u32>, x: f32) -> Node {
    Node {
        id,
        parent,
        local: Mat4::from_translation(Vec3::X * x),
        visible: true,
    }
}

#[test]
fn attachment_inherits_parent_transform_and_visibility_across_reparenting() {
    let mut scene = SceneState::default();
    let hand = node(1, Some(2), 1.);
    let player = node(2, None, 2.);
    let item = node(3, Some(1), 0.5);
    scene
        .sync(0, &[hand, item, player].map(Edit::Upsert))
        .unwrap();
    assert_eq!(scene.get(3).unwrap().world.w_axis.x, 3.5);
    let hidden = Node {
        local: Mat4::from_scale(Vec3::splat(2.)),
        visible: false,
        ..player
    };
    scene
        .sync(12, &[Edit::Upsert(player), Edit::Upsert(hidden)])
        .unwrap();
    assert_eq!(scene.get(3).unwrap().world.w_axis.x, 3.);
    assert!(!scene.get(3).unwrap().world_visible);
    assert!(scene.get(3).unwrap().node.visible);

    let rider = Node {
        parent: Some(4),
        ..hand
    };
    scene
        .sync(
            12,
            &[
                Edit::Remove(2),
                Edit::Upsert(rider),
                Edit::Upsert(node(4, None, -3.)),
            ],
        )
        .unwrap();
    assert_eq!(scene.get(3).unwrap().world.w_axis.x, -1.5);
    assert!(scene.get(3).unwrap().world_visible);
    scene.sync(13, &[Edit::Upsert(node(4, None, -4.))]).unwrap();
    assert_eq!(scene.get(3).unwrap().world.w_axis.x, -2.5);
    scene
        .sync(14, &[Edit::Remove(4), Edit::Remove(1), Edit::Remove(3)])
        .unwrap();
    assert_eq!(scene.snapshot(), [1., 14., 0.]);
}

#[test]
fn orphan_cycle_and_overflow_reject_the_entire_batch() {
    let mut scene = SceneState::default();
    let root = node(1, None, 1.);
    let leaf = node(2, Some(1), 2.);
    scene.sync(4, &[root, leaf].map(Edit::Upsert)).unwrap();
    let before = scene.snapshot();
    for (edit, code) in [
        (Edit::Remove(1), "TIDE_SCENE_PARENT"),
        (Edit::Upsert(node(1, Some(2), 0.)), "TIDE_SCENE_CYCLE"),
        (Edit::Upsert(node(3, Some(3), 0.)), "TIDE_SCENE_CYCLE"),
        (
            Edit::Upsert(Node {
                local: Mat4::from_scale(Vec3::splat(f32::MAX)),
                ..root
            }),
            "TIDE_SCENE_MATRIX",
        ),
    ] {
        let error = scene
            .sync(5, &[Edit::Upsert(node(4, None, -5.)), edit])
            .unwrap_err();
        assert_eq!(error.code, code);
        assert_eq!(scene.snapshot(), before);
    }
    scene.sync(5, &[Edit::Upsert(node(1, None, 8.))]).unwrap();
    assert_eq!(scene.get(2).unwrap().world.w_axis.x, 10.);
}

#[test]
fn wire_snapshot_is_column_major_and_supports_header_only_ticks() {
    let mut scene = SceneState::default();
    let mut batch = vec![1., 5., 1., 12., 0., 1.];
    batch.extend(node(12, None, -4.).local.to_cols_array());
    scene.sync_batch(&batch).unwrap();
    scene.sync_batch(&[1., 27.]).unwrap();
    let snapshot = scene.snapshot();
    assert_eq!(&snapshot[..6], &[1., 27., 1., 12., 0., 1.]);
    assert_eq!(&snapshot[6..], &batch[6..]);
    for invalid in [&[1., 26.][..], &[1., 27.5], &[2., 27.], &[1., 28., 1.]] {
        assert!(scene.sync_batch(invalid).is_err());
    }
    for (i, bad) in [
        (2, 3.),
        (3, 0.),
        (3, 1.25),
        (4, -1.),
        (5, 2.),
        (8, f32::NAN),
    ] {
        let mut invalid = batch.clone();
        invalid[1] = 28.;
        invalid[i] = bad;
        assert!(scene.sync_batch(&invalid).is_err());
    }
    assert_eq!(scene.snapshot(), snapshot);
    let mut remove = [0.; 22];
    remove[..4].copy_from_slice(&[1., 27., 2., 12.]);
    scene.sync_batch(&remove).unwrap();
    assert_eq!(scene.nodes().len(), 0);
}

#[test]
fn entity_tracks_wire_object_through_detach_and_reparent_without_owning_pose() {
    use crate::world::Shape;

    let mut scene = SceneState::default();
    let mut world = World::new([-5.; 2], [5.; 2]);
    let actor = world.spawn(Vec3::ZERO, Shape::Actor);
    assert!(world.bind_object(actor, 42));
    assert!(scene.get_entity(&world, actor).is_none());
    let mut batch = vec![1., 0., 1., 42., 0., 1.];
    batch.extend(Mat4::from_translation(Vec3::X).to_cols_array());
    scene.sync_batch(&batch).unwrap();
    let visible = scene.get_entity(&world, actor).unwrap();
    assert_eq!(visible.node.id, 42);
    assert_eq!(world.entity_for_object(visible.node.id), Some(actor));
    scene.sync(1, &[Edit::Remove(42)]).unwrap();
    assert!(scene.get_entity(&world, actor).is_none());
    assert_eq!(world.object_id(actor), Some(ObjectId::Runtime(42)));
    scene
        .sync(
            2,
            &[node(42, Some(3), 1.), node(3, None, 2.)].map(Edit::Upsert),
        )
        .unwrap();
    assert_eq!(scene.get_entity(&world, actor).unwrap().world.w_axis.x, 3.);
    assert_eq!(world.position(actor), Some(Vec3::ZERO));
    assert!(world.despawn(actor));
    let replacement = world.spawn(Vec3::ZERO, Shape::Actor);
    assert!(scene.get_entity(&world, replacement).is_none());
    assert!(world.bind_object(replacement, 42));
    assert!(scene.get_entity(&world, actor).is_none());
    assert!(scene.get_entity(&world, replacement).is_some());
}
