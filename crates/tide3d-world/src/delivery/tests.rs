use super::*;
use crate::{Shape, Vec3, World, network::Start, supply::Transfer};
use serde_json::{Value, json};

fn line() -> Network {
    Network::new(
        &[[0., 0.], [20., 0.], [40., 0.], [60., 0.]],
        &[[0, 1], [1, 2], [2, 3]],
        &[Start {
            from: 0,
            to: 1,
            progress: 10.,
            cruise: 12.,
            goal: 3,
        }],
        1.35,
        4.,
    )
    .unwrap()
}

const ROAD: &str = r#"{
  "sites":[{"id":"depot","x":0,"z":0,"radius":3,"stock":1},
           {"id":"store","x":60,"z":0,"radius":3}],
  "orders":[{"id":"parcel","carrier":"van","from":"depot","to":"store","quantity":1}]
}"#;

#[test]
fn a_valid_slot_for_another_carrier_cannot_credit_a_named_order() {
    let mut flow = line();
    flow.identify(&["drone"], None).unwrap();
    let mut manifest = Delivery::new(ROAD, "").unwrap();
    for _ in 0..239 {
        flow.step(None).unwrap();
    }
    assert!(manifest.observe_network(&flow, "parcel", "van", 0).is_err());
    assert_eq!(manifest.stock("store"), Ok(0));
    assert_eq!(manifest.arrival("parcel"), Ok(None));
}

#[test]
fn closure_crossing_grant_and_return_cannot_credit_a_delivery() {
    let mut open = line();
    let expected = (1..=1000)
        .find(|_| open.step(None).unwrap().delivered == 1)
        .unwrap();
    assert_eq!(expected, 231);
    let mut timed = None;
    let mut stock = 1;
    Transfer::dispatch(&mut timed, &mut stock, 1, 0, expected, ()).unwrap();

    let mut flow = line();
    let mut manifest = Delivery::new(ROAD, "").unwrap();
    assert_eq!(manifest.stock("depot"), Ok(0));
    let mut receipts = Vec::new();
    for tick in 1..=1000 {
        let stats = flow.step((tick <= 2 * expected).then_some(1)).unwrap();
        assert!(manifest.observe_network(&flow, "parcel", "van", 1).is_err());
        let accepted = manifest.observe_network(&flow, "parcel", "van", 0).unwrap();
        if accepted {
            receipts.push(tick);
        }
        assert!(!manifest.observe_network(&flow, "parcel", "van", 0).unwrap());
        if tick == expected {
            // The independent timed transfer is already due, but the van
            // is still waiting at X=16. No physical delivery was accepted.
            assert!(Transfer::receive(&mut timed, tick).is_some());
            assert_eq!(flow.poses().next().unwrap().position, [16., 1.35]);
        }
        if tick == 663 {
            assert_eq!(stats.delivered, 1);
            assert!(flow.poses().next().unwrap().position[0] < 57.);
        }
        if tick <= 663 {
            assert_eq!(manifest.stock("store"), Ok(0));
            assert_eq!(manifest.arrival("parcel"), Ok(None));
        }
        if tick == 963 {
            assert_eq!(stats.delivered, 2);
        }
        if [231, 530, 663, 720, 963].contains(&tick) {
            let checkpoint = manifest.snapshot();
            manifest = Delivery::new(ROAD, &checkpoint).unwrap();
            assert_eq!(manifest.snapshot(), checkpoint);
        }
    }
    assert_eq!(receipts, [667]);
    assert_eq!(manifest.arrival("parcel"), Ok(Some(receipts[0])));
    assert_eq!(manifest.stock("store"), Ok(1));
}

fn sorting() -> Plan {
    let station = |id: &str, x, stock| Site {
        id: id.into(),
        x,
        z: -4.,
        radius: 1.,
        stock,
    };
    let tote = |id: &str, carrier: &str, to: &str, quantity| Order {
        id: id.into(),
        carrier: carrier.into(),
        from: "in".into(),
        to: to.into(),
        quantity,
    };
    Plan {
        sites: vec![
            station("in", 0., 7),
            station("north", 10., 0),
            station("south", -10., 0),
        ],
        orders: vec![
            tote("red", "arm1", "north", 2),
            tote("blue", "arm2", "south", 5),
        ],
    }
}

#[test]
fn sorting_station_reloads_keep_identity_after_ecs_slots_are_recycled() {
    let mut world = World::new([-20., -20.], [20., 20.]);
    let mut ledger = Delivery::from_plan(sorting()).unwrap();
    let arm = world.spawn(Vec3::new(0., 0., -4.), Shape::Actor);
    // Wrong station and valid pose must not credit another order.
    let p = world.move_by(arm, Vec3::X * -10.).unwrap().position;
    assert!(
        !ledger
            .observe(1, "red", "arm1", p.x.into(), p.z.into())
            .unwrap()
    );
    assert!(ledger.observe(2, "blue", "arm2", -10., -4.).unwrap());
    assert!(world.despawn(arm));
    let checkpoint = ledger.snapshot();
    let mut reversed = sorting();
    reversed.sites.reverse();
    reversed.orders.reverse();
    let mut copy = Delivery::restore(reversed, &checkpoint).unwrap();
    assert_eq!(copy.snapshot(), checkpoint);
    let replacement = world.spawn(p, Shape::Actor);
    assert_ne!(arm, replacement);
    let p = world.move_by(replacement, Vec3::X * 19.).unwrap().position;
    assert!(
        copy.observe(3, "red", "arm1", p.x.into(), p.z.into())
            .unwrap()
    );
    assert!(!copy.observe(4, "blue", "arm2", -10., -4.).unwrap());
    assert_eq!(
        [copy.stock("in"), copy.stock("north"), copy.stock("south")],
        [Ok(0), Ok(2), Ok(5)]
    );
    assert_eq!(copy.arrival("blue"), Ok(Some(2)));
    assert_eq!(copy.arrival("red"), Ok(Some(3)));
    let restored = Delivery::restore(sorting(), &copy.snapshot()).unwrap();
    assert_eq!(restored.snapshot(), copy.snapshot());
}

#[test]
fn invalid_observations_never_mutate_inventory_or_time() {
    let mut d = Delivery::from_plan(sorting()).unwrap();
    assert!(
        !d.observe(4, "red", "arm1", 8.999_999_999_999_998, -4.)
            .unwrap()
    );
    let before = d.snapshot();
    assert_eq!(
        Delivery::restore(sorting(), &before).unwrap().snapshot(),
        before
    );
    for (tick, id, carrier, x, z) in [
        (3, "blue", "arm2", -10., -4.),
        (4, "red", "arm1", 10., -4.),
        (5, "red", "arm2", 10., -4.),
        (5, "green", "arm1", 10., -4.),
        (5, "red", "arm1", f64::INFINITY, -4.),
        (5, "red", "arm1", 10., f64::NAN),
        (MAX_SAFE + 1, "red", "arm1", 10., -4.),
    ] {
        assert!(d.observe(tick, id, carrier, x, z).is_err());
        assert_eq!(d.snapshot(), before);
    }
    assert!(d.observe(4, "blue", "arm2", -10., -4.).unwrap());
    assert!(d.observe(5, "red", "arm1", 9., -4.).unwrap());
    assert!(d.stock("missing").is_err());
    assert!(d.arrival("missing").is_err());
}

#[test]
fn bad_plans_cannot_double_book_incoming_or_outgoing_stock() {
    let failures: &[fn(&mut Plan)] = &[
        |p| p.orders[0].quantity = 3,
        |p| p.orders[0].quantity = 0,
        |p| p.orders[0].carrier = "arm2".into(),
        |p| p.orders[1].from = "north".into(),
        |p| p.orders[0].to = "in".into(),
        |p| p.orders[0].from = "missing".into(),
        |p| p.orders[0].id = "blue".into(),
        |p| p.sites[1].id = "in".into(),
        |p| p.sites[1].x = 2.,
        |p| p.sites[1].radius = 0.,
        |p| p.sites[1].z = f64::NAN,
        |p| p.sites[2].stock = MAX_SAFE,
    ];
    for change in failures {
        let mut p = sorting();
        change(&mut p);
        assert!(Delivery::from_plan(p).is_err());
    }
}

#[test]
fn restore_rechecks_receipts_stocks_and_plan() {
    let mut d = Delivery::new(ROAD, "").unwrap();
    d.observe(5, "parcel", "van", 58., 0.).unwrap();
    let saved = d.snapshot();
    assert!(Delivery::new(&ROAD.replace("van", "van2"), &saved).is_err());
    for (pointer, value) in [
        ("/version", json!(2)),
        ("/stock/1", json!(2)),
        ("/records/0/arrived", json!(false)),
        ("/records/0/order", json!("returned")),
        ("/records/0/sample/0", json!(0)),
        ("/records/0/sample/1", json!("16")),
        ("/records/0/sample/2", json!("NaN")),
        ("/records", json!([])),
    ] {
        let mut state: Value = serde_json::from_str(&saved).unwrap();
        *state.pointer_mut(pointer).unwrap() = value;
        assert!(
            Delivery::new(ROAD, &state.to_string()).is_err(),
            "{pointer}"
        );
    }
}

#[test]
fn checkpoint_requires_each_in_flight_load_and_rejects_future_receipts() {
    let mut plan: Plan = serde_json::from_str(ROAD).unwrap();
    plan.sites[0].stock = 2;
    plan.orders.push(Order {
        id: "second".into(),
        carrier: "cart".into(),
        from: "depot".into(),
        to: "store".into(),
        quantity: 1,
    });
    let config = serde_json::to_string(&plan).unwrap();
    let mut manifest = Delivery::from_plan(plan).unwrap();
    manifest.validate_at(0).unwrap();
    assert!(manifest.validate_at(1).is_err());
    manifest.observe(1, "second", "cart", 60., 0.).unwrap();
    assert!(manifest.validate_at(0).is_err());
    assert!(manifest.validate_at(1).is_err());
    manifest.observe(1, "parcel", "van", 50., 0.).unwrap();
    manifest.validate_at(1).unwrap();
    let mut reload = Delivery::new(&config, &manifest.snapshot()).unwrap();
    assert!(reload.validate_at(2).is_err());
    reload.observe(2, "parcel", "van", 60., 0.).unwrap();
    reload.validate_at(3).unwrap();
    assert!(reload.validate_at(1).is_err());
    assert!(reload.validate_at(u64::MAX).is_err());
}

#[test]
fn a_missing_carrier_rejects_the_whole_batch_before_the_first_credit() {
    let mut plan: Plan = serde_json::from_str(ROAD).unwrap();
    plan.sites[0].stock = 2;
    plan.orders.push(Order {
        id: "second".into(),
        carrier: "missing".into(),
        from: "depot".into(),
        to: "store".into(),
        quantity: 1,
    });
    let mut ledger = Delivery::from_plan(plan).unwrap();
    let mut network = line();
    network.identify(&["van"], None).unwrap();
    for _ in 0..239 {
        network.step(None).unwrap();
    }
    let before = ledger.snapshot();
    assert!(
        ledger
            .observe_fleet(&network)
            .unwrap_err()
            .contains("missing")
    );
    assert_eq!(ledger.snapshot(), before);
    assert!(
        ledger
            .observe_network(&network, "parcel", "van", 0)
            .unwrap()
    );
}

#[test]
fn fleet_and_individual_receipts_match_through_a_detour_and_return() {
    let mut network = line();
    network.identify(&["van"], None).unwrap();
    let mut fleet = Delivery::new(ROAD, "").unwrap();
    let mut single = Delivery::new(ROAD, "").unwrap();
    assert!(fleet.observe_fleet(&network).is_err());
    let mut received = 0;
    for tick in 1..=1000 {
        network.step((tick <= 462).then_some(1)).unwrap();
        let count = fleet.observe_fleet(&network).unwrap();
        received += count;
        assert_eq!(fleet.observe_fleet(&network), Ok(0));
        assert_eq!(
            count == 1,
            single
                .observe_network(&network, "parcel", "van", 0)
                .unwrap()
        );
        fleet.validate_at(tick).unwrap();
        if tick == 500 || tick == 900 {
            assert_eq!(fleet.snapshot(), single.snapshot());
            fleet = Delivery::new(ROAD, &fleet.snapshot()).unwrap();
        }
    }
    assert_eq!(received, 1);
    assert_eq!(fleet.snapshot(), single.snapshot());
    let mut older = line();
    older.identify(&["van"], None).unwrap();
    older.step(None).unwrap();
    assert!(fleet.observe_fleet(&older).is_err());
}
