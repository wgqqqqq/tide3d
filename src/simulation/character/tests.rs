use crate::simulation::{Command::*, *};

const PLAYER: Handle = Handle {
    slot: 1,
    generation: 1,
};
const FLOOR: Handle = Handle {
    slot: 2,
    generation: 1,
};
const OBSTACLE: Handle = Handle {
    slot: 3,
    generation: 1,
};
const END: Handle = Handle {
    slot: 4,
    generation: 1,
};
const SIZE: Vec3 = Vec3::new(0.6, 1.8, 0.6);
const STANDING: Vec3 = Vec3::new(0., 0.9, 0.);
const BACKENDS: [Kind; 2] = [Kind::Dynamic, Kind::Character];

fn attach(handle: Handle, kind: Kind, position: Vec3, size: Vec3) -> Command {
    Attach {
        handle,
        kind,
        position,
        size,
    }
}

fn scene(kind: Kind, start: Vec3, extra: &[Command]) -> Simulation {
    let mut sim = Simulation::default();
    let mut init = vec![
        Gravity(-18.),
        attach(PLAYER, kind, start, SIZE),
        attach(FLOOR, Kind::Static, -Vec3::Y * 0.5, Vec3::new(32., 1., 32.)),
    ];
    init.extend_from_slice(extra);
    sim.step(0, &init).unwrap();
    sim
}

fn support(sim: &Simulation) -> Option<Handle> {
    sim.character_states()[0].support
}

#[test]
fn replay_drop_jump_and_stand() {
    for kind in BACKENDS {
        let mut sim = scene(kind, STANDING + Vec3::Y * 2., &[]);
        let mut landed = Vec::new();
        let mut drift = 0_f32;
        for tick in 1..=240 {
            let jump = [Impulse(PLAYER, Vec3::Y * 6.)];
            let state = sim
                .step(tick, if tick == 61 { &jump } else { &[] })
                .unwrap();
            let body = state.bodies[0];
            if state.events.contains(&Event::Contact(PLAYER, FLOOR)) {
                landed.push(tick);
            }
            if tick == 61 {
                assert!(body.velocity.y > 5.);
                if kind == Kind::Character {
                    assert_eq!(support(&sim), None);
                }
            }
            if tick >= 110 {
                drift = drift.max((body.position - STANDING).length());
                assert_eq!(body.velocity.y, 0.);
                if kind == Kind::Character {
                    assert_eq!(support(&sim), Some(FLOOR));
                }
            }
        }
        println!("{kind:?} drop and jump landings={landed:?} max rest error={drift:.6}");
        assert_eq!(landed, [28, 99]);
        assert!(drift < 0.007);
    }
}

#[test]
fn replay_stair_and_tall_wall() {
    for height in [0.25, 0.55] {
        for kind in BACKENDS {
            let stair = attach(
                OBSTACLE,
                Kind::Static,
                Vec3::new(1.5, height * 0.5, 0.),
                Vec3::new(3., height, 4.),
            );
            let mut sim = scene(kind, STANDING - Vec3::X, &[stair]);
            let mut last = STANDING;
            for tick in 1..=60 {
                last = sim.step(tick, &[Move(PLAYER, 3., 0.)]).unwrap().bodies[0].position;
            }
            println!("{kind:?} height={height} final={last:.5?}");
            if kind == Kind::Character && height < 0.36 {
                assert!(last.x > 1.5 && (last.y - 1.15).abs() < 0.01);
                assert_eq!(support(&sim), Some(OBSTACLE));
            } else {
                assert!((last.x + 0.3).abs() < 0.02 && last.y < 0.91);
            }
        }
    }
}

#[test]
fn replay_slope_and_return() {
    for (ramp, axis) in [
        (Kind::RampPosX, Vec3::X),
        (Kind::RampNegX, Vec3::NEG_X),
        (Kind::RampPosZ, Vec3::Z),
        (Kind::RampNegZ, Vec3::NEG_Z),
    ] {
        for kind in BACKENDS {
            let mut sim = scene(
                kind,
                STANDING - axis * 3.,
                &[
                    attach(OBSTACLE, ramp, Vec3::Y, Vec3::new(4., 2., 4.)),
                    attach(
                        END,
                        Kind::Static,
                        axis * 5. + Vec3::Y,
                        Vec3::new(6., 2., 6.),
                    ),
                ],
            );
            let mut airborne = 0;
            let mut top = Vec3::ZERO;
            let mut last = Vec3::ZERO;
            for tick in 1..=160 {
                let v = axis * if tick <= 80 { 6. } else { -6. };
                let b = sim.step(tick, &[Move(PLAYER, v.x, v.z)]).unwrap().bodies[0];
                if tick == 80 {
                    top = b.position;
                }
                last = b.position;
                let grounded = match kind {
                    Kind::Character => support(&sim).is_some(),
                    // The dynamic box has no support query. Its solver clears Y velocity on contact.
                    _ => b.velocity.y == 0.,
                };
                if !grounded {
                    airborne += 1;
                }
            }
            println!("{kind:?} {ramp:?} top={top:.5?} return={last:.5?} airborne={airborne}");
            assert!(top.dot(axis) > 2.5 && (top.y - 2.9).abs() < 0.01);
            assert!(last.dot(axis) < -2.5 && (last.y - 0.9).abs() < 0.01);
            assert_eq!(airborne, 0);
        }
    }
}

#[test]
fn replay_platform_transport_jump_and_reland() {
    for kind in BACKENDS {
        let platform = |tick: u32| Vec3::new(tick as f32 * 0.05, 1.5, 0.);
        let mut sim = scene(
            kind,
            STANDING + Vec3::Y * 2.,
            &[attach(
                OBSTACLE,
                Kind::Kinematic,
                platform(0),
                Vec3::new(3.2, 1., 3.),
            )],
        );
        let mut ride_x = 0.;
        let mut landing = None;
        let mut last = Vec3::ZERO;
        for tick in 1..=135 {
            let mut commands = vec![MoveTo(OBSTACLE, platform(tick))];
            if tick == 31 {
                commands.push(Impulse(PLAYER, Vec3::Y * 6.));
            }
            let state = sim.step(tick, &commands).unwrap();
            last = state.bodies[0].position;
            if tick == 30 {
                assert!((last.y - 2.9).abs() < 0.01);
                assert_eq!(state.bodies[0].velocity.y, 0.);
                if kind == Kind::Character {
                    assert_eq!(support(&sim), Some(OBSTACLE));
                }
                ride_x = last.x;
            }
            if (31..=69).contains(&tick) {
                assert!((last.x - ride_x).abs() < 0.001);
                if kind == Kind::Character {
                    assert_eq!(support(&sim), None);
                }
            }
            if state.events.contains(&Event::Contact(PLAYER, FLOOR)) {
                landing = Some(tick);
            }
        }
        println!("{kind:?} transport={ride_x:.5} jump=31 landing={landing:?} final={last:.5?}");
        let expected = if kind == Kind::Character { 1.5 } else { 0. };
        assert!((ride_x - expected).abs() < 0.001);
        assert!(landing.is_some() && (last.y - 0.9).abs() < 0.01);
        if kind == Kind::Character {
            assert_eq!(support(&sim), Some(FLOOR));
        }
    }
}

#[test]
fn replay_corner_clearance_and_wall_stop() {
    for kind in BACKENDS {
        // Path z = x + 0.48 clears the outside corner by 0.339 > radius.
        let mut sim = scene(
            kind,
            STANDING + Vec3::new(-0.8, 0., -0.32),
            &[attach(
                OBSTACLE,
                Kind::Static,
                Vec3::new(0.5, 1., -0.5),
                Vec3::new(1., 2., 1.),
            )],
        );
        let mut last = Vec3::ZERO;
        for tick in 1..=32 {
            last = sim.step(tick, &[Move(PLAYER, 3., 3.)]).unwrap().bodies[0].position;
        }
        println!("{kind:?} outside corner final={last:.5?}");
        if kind == Kind::Character {
            assert!((last.x - 0.8).abs() < 0.01);
        } else {
            assert!(last.x < 0.72);
        }

        let mut sim = scene(
            kind,
            STANDING,
            &[
                attach(
                    OBSTACLE,
                    Kind::Static,
                    Vec3::new(1.5, 1., 0.),
                    Vec3::new(1., 2., 5.),
                ),
                attach(
                    END,
                    Kind::Static,
                    Vec3::new(0., 1., 1.5),
                    Vec3::new(5., 2., 1.),
                ),
            ],
        );
        for tick in 1..=90 {
            last = sim.step(tick, &[Move(PLAYER, 4., 3.)]).unwrap().bodies[0].position;
        }
        println!("{kind:?} inside corner final={last:.5?}");
        assert!((last - Vec3::new(0.7, 0.9, 0.7)).length() < 0.01);
    }
}

#[test]
fn targets_are_atomic_and_teleports_do_not_carry() {
    let base = Vec3::Y * 1.5;
    let platform = |handle| attach(handle, Kind::Kinematic, base, Vec3::new(3., 1., 3.));
    let mut sim = scene(
        Kind::Character,
        STANDING + Vec3::Y * 2.,
        &[platform(OBSTACLE)],
    );
    assert_eq!(support(&sim), Some(OBSTACLE));
    let initial = sim.character_states_packet();
    assert_eq!(initial, [2., 0., 1., 1., 1., 1., 3., 1.]);
    assert_eq!(
        sim.step(1, &[MoveTo(OBSTACLE, Vec3::X), MoveTo(FLOOR, Vec3::Z)])
            .unwrap_err()
            .code,
        "TIDE_NOT_KINEMATIC"
    );
    assert_eq!(sim.character_states_packet(), initial);
    let delta = Vec3::new(0.2, 0.1, 0.1);
    let frame = sim
        .step(
            1,
            &[MoveTo(OBSTACLE, Vec3::ZERO), MoveTo(OBSTACLE, base + delta)],
        )
        .unwrap();
    assert!((frame.bodies[0].position - STANDING - Vec3::Y * 2. - delta).length() < 0.01);
    assert!((frame.bodies[2].velocity - delta * 60.).length() < 0.001);
    let frame = sim.step(2, &[MoveTo(OBSTACLE, base)]).unwrap();
    assert!((frame.bodies[0].position - STANDING - Vec3::Y * 2.).length() < 0.01);
    let frame = sim
        .step(
            3,
            &[
                MoveTo(OBSTACLE, Vec3::X),
                Teleport(OBSTACLE, base - Vec3::X),
            ],
        )
        .unwrap();
    assert!(frame.bodies[0].position.x.abs() < 0.001);
    assert_eq!(frame.bodies[2].velocity, Vec3::ZERO);
    let next = Handle {
        generation: 2,
        ..OBSTACLE
    };
    let frame = sim
        .step(
            4,
            &[
                Remove(OBSTACLE),
                platform(next),
                MoveTo(next, base + Vec3::X),
            ],
        )
        .unwrap();
    assert!(frame.bodies[0].position.x.abs() < 0.001);
    assert_eq!(support(&sim), Some(next));
    let frame = sim
        .step(
            5,
            &[
                MoveTo(next, base),
                Teleport(PLAYER, Vec3::X * 5. + STANDING),
            ],
        )
        .unwrap();
    assert!((frame.bodies[0].position.x - 5.).abs() < 0.001);
    assert_eq!(support(&sim), Some(FLOOR));
    sim.step(6, &[Remove(PLAYER)]).unwrap();
    assert_eq!(sim.character_states_packet(), [2., 6., 0.]);
}

#[test]
fn capsule_packet_shape_rays_and_trigger_pass() {
    let mut sim = Simulation::default();
    for (x, y, z) in [(0.6, 1.8, 0.8), (0.6, 0.5, 0.6), (0., 1.8, 0.)] {
        assert_eq!(
            sim.submit(&[2., 0., 14., 1., 1., 0., 0., 0., x, y, z])
                .unwrap_err()
                .code,
            "TIDE_INVALID_VALUE"
        );
    }
    sim.submit(&[
        2., 0., 14., 1., 1., 0., 0., 0., 0.6, 1.8, 0.6, 9., 2., 1., 1., 0., 0., 0.5, 0.5, 0.5,
    ])
    .unwrap();
    assert_eq!(
        sim.raycast(Vec3::new(0.25, 1., 0.25), Vec3::NEG_Y, 2.)
            .unwrap(),
        None
    );
    let hit = sim
        .raycast(Vec3::new(0., 1., 0.), Vec3::NEG_Y, 2.)
        .unwrap()
        .unwrap();
    assert!((hit.distance - 0.1).abs() < 0.001 && hit.normal.y > 0.999);
    let crossed = sim.step(1, &[Move(PLAYER, 120., 0.)]).unwrap();
    assert_eq!(
        crossed.events,
        [
            Event::SensorEnter(PLAYER, FLOOR),
            Event::SensorExit(PLAYER, FLOOR)
        ]
    );
}

#[test]
fn no_stair_through_ceiling_no_wall_carry_through() {
    let mut sim = scene(
        Kind::Character,
        STANDING - Vec3::X,
        &[
            attach(
                OBSTACLE,
                Kind::Static,
                Vec3::new(1.5, 0.125, 0.),
                Vec3::new(3., 0.25, 4.),
            ),
            attach(END, Kind::Static, Vec3::Y * 2.4, Vec3::new(3., 1., 3.)),
        ],
    );
    for tick in 1..=60 {
        let frame = sim.step(tick, &[Move(PLAYER, 3., 0.)]).unwrap();
        assert!(frame.bodies[0].position.x < -0.23);
    }
    let base = Vec3::Y * 1.5;
    let mut sim = scene(
        Kind::Character,
        STANDING + Vec3::Y * 2.,
        &[
            attach(OBSTACLE, Kind::Kinematic, base, Vec3::new(5., 1., 3.)),
            attach(
                END,
                Kind::Static,
                Vec3::new(1.5, 3., 0.),
                Vec3::new(1., 3., 4.),
            ),
        ],
    );
    let frame = sim
        .step(1, &[MoveTo(OBSTACLE, base + Vec3::X * 1.5)])
        .unwrap();
    assert!((frame.bodies[0].position.x - 0.7).abs() < 0.01);
    assert!(frame.events.contains(&Event::Contact(PLAYER, END)));
    assert_eq!(support(&sim), Some(OBSTACLE));
}

#[test]
fn jumping_on_a_slope_does_not_snap_back() {
    let mut sim = scene(
        Kind::Character,
        STANDING - Vec3::X * 3.,
        &[attach(
            OBSTACLE,
            Kind::RampPosX,
            Vec3::Y,
            Vec3::new(4., 2., 4.),
        )],
    );
    for tick in 1..=36 {
        sim.step(tick, &[Move(PLAYER, 6., 0.)]).unwrap();
    }
    let before = sim.step(37, &[Move(PLAYER, 0., 0.)]).unwrap().bodies[0];
    assert_eq!(support(&sim), Some(OBSTACLE));
    let after = sim
        .step(38, &[Impulse(PLAYER, Vec3::Y * 6.)])
        .unwrap()
        .bodies[0];
    assert_eq!(support(&sim), None);
    assert!(after.position.y - before.position.y > 0.09);
    for tick in 39..=120 {
        sim.step(tick, &[]).unwrap();
    }
    assert_eq!(support(&sim), Some(OBSTACLE));
}

#[test]
fn round_corners_do_not_false_trigger() {
    let mut sim = scene(
        Kind::Character,
        STANDING,
        &[attach(
            OBSTACLE,
            Kind::Sensor,
            STANDING + Vec3::new(0.32, 0., 0.32),
            Vec3::splat(0.1),
        )],
    );
    assert!(sim.step(1, &[]).unwrap().events.is_empty());
    let state = sim.step(2, &[Move(PLAYER, 12., 12.)]).unwrap();
    assert_eq!(state.events, [Event::SensorEnter(PLAYER, OBSTACLE)]);
    assert_eq!(sim.step(3, &[]).unwrap().events, []);
    let state = sim.step(4, &[Teleport(PLAYER, STANDING)]).unwrap();
    assert_eq!(state.events, [Event::SensorExit(PLAYER, OBSTACLE)]);
}

#[test]
fn flush_start_never_stalls_on_flat_ground() {
    let mut sim = Simulation::default();
    let start = STANDING + Vec3::Z * 6.;
    sim.step(
        0,
        &[
            Gravity(-18.),
            attach(PLAYER, Kind::Character, start, Vec3::new(0.68, 1.8, 0.68)),
            attach(
                FLOOR,
                Kind::Static,
                Vec3::new(0., -0.3, 5.5),
                Vec3::new(9., 0.6, 9.),
            ),
        ],
    )
    .unwrap();
    for tick in 1..=50 {
        let frame = sim.step(tick, &[Move(PLAYER, 0., -5.6)]).unwrap();
        let position = frame.bodies[0].position;
        let expected = start - Vec3::Z * (tick as f32 * 5.6 / 60.);
        assert!(
            (position - expected).length() < 0.01,
            "step {tick} {position:?}, expected {expected:?}"
        );
        assert_eq!(support(&sim), Some(FLOOR));
    }
}

#[test]
fn sphere_sweep_rounds_box_edges_and_corners() {
    let mut sim = Simulation::default();
    sim.step(
        0,
        &[attach(OBSTACLE, Kind::Static, Vec3::ZERO, Vec3::splat(2.))],
    )
    .unwrap();
    let direction = Vec3::NEG_Z * 4.;
    let cast = |x, y| {
        let origin = Vec3::new(x, y, 5.);
        assert_eq!(sim.raycast(origin, direction, 5.).unwrap(), None);
        sim.sweep_sphere(origin, 0.5, direction, 5.).unwrap()
    };
    // Center ray misses. The travel to the rounded edge is 4 - sqrt(0.25 - 0.09).
    let h = cast(1.3, 0.).unwrap();
    assert!((h.distance - 3.6).abs() < 1e-5);
    assert!(h.normal.distance(Vec3::new(0.6, 0., 0.8)) < 1e-5);
    assert!(h.point.distance(Vec3::new(1., 0., 1.)) < 1e-5);
    let corner = cast(1.3, 1.3).unwrap();
    assert!((corner.distance - (4. - 0.07_f32.sqrt())).abs() < 1e-5);
    assert!(corner.point.distance(Vec3::ONE) < 1e-5);
    assert!(cast(1.4, 1.4).is_none(), "square-expanded corner is empty");
    let origin = Vec3::Z * 5.;
    assert_eq!(
        sim.sweep_sphere(origin, 0.5, direction, 3.49).unwrap(),
        None
    );
    let hit = sim
        .sweep_sphere(origin, 0.5, direction, 3.5)
        .unwrap()
        .unwrap();
    assert_eq!(
        (hit.distance, hit.normal, hit.point),
        (3.5, Vec3::Z, Vec3::Z)
    );
    let start = Vec3::new(1.2, 1.2, 0.);
    let overlap = sim.sweep_sphere(start, 0.5, Vec3::X, 0.).unwrap().unwrap();
    assert_eq!(
        (overlap.distance, overlap.normal, overlap.point),
        (0., Vec3::ZERO, start)
    );
}

#[test]
fn sphere_sweep_sees_slopes_and_capsules() {
    for (kind, uphill) in [
        (Kind::RampPosX, Vec3::X),
        (Kind::RampNegX, Vec3::NEG_X),
        (Kind::RampPosZ, Vec3::Z),
        (Kind::RampNegZ, Vec3::NEG_Z),
    ] {
        let mut sim = Simulation::default();
        sim.step(
            0,
            &[attach(OBSTACLE, kind, Vec3::ZERO, Vec3::new(4., 2., 4.))],
        )
        .unwrap();
        let n = (Vec3::Y * 2. - uphill).normalize();
        let h = sim.sweep_sphere(n * 4., 0.25, -n, 6.).unwrap().unwrap();
        assert!((h.distance - 3.75).abs() < 1e-4, "{h:?}");
        assert!(h.normal.distance(n) < 1e-3, "{h:?}");
        assert!(h.point.length() < 1e-3, "{h:?}");
        let overlap = sim
            .sweep_sphere(Vec3::NEG_Y * 0.4, 0.5, n, 0.)
            .unwrap()
            .unwrap();
        assert_eq!((overlap.distance, overlap.normal), (0., Vec3::ZERO));
    }
    let mut sim = Simulation::default();
    sim.step(0, &[attach(PLAYER, Kind::Character, Vec3::ZERO, SIZE)])
        .unwrap();
    let cap = sim
        .sweep_sphere(Vec3::Y * 2., 0.2, Vec3::NEG_Y, 2.)
        .unwrap()
        .unwrap();
    assert!((cap.distance - 0.9).abs() < 1e-5);
    assert!(cap.point.distance(STANDING) < 1e-5);
    let miss = sim
        .sweep_sphere(Vec3::new(0.49, 1.08, 2.), 0.2, Vec3::NEG_Z, 4.)
        .unwrap();
    assert!(miss.is_none());
}

#[test]
fn sphere_sweep_handles_filters_invalid_packets_and_identity() {
    let mut sim = Simulation::default();
    let start = Vec3::Y * 4.;
    sim.step(
        0,
        &[
            attach(OBSTACLE, Kind::Kinematic, Vec3::ZERO, Vec3::ONE),
            attach(FLOOR, Kind::Dynamic, Vec3::ZERO, Vec3::ONE),
            attach(PLAYER, Kind::Sensor, Vec3::Y * 2., Vec3::ONE),
        ],
    )
    .unwrap();
    let hit = sim
        .sweep_sphere(start, 0.25, Vec3::NEG_Y, 4.)
        .unwrap()
        .unwrap();
    assert_eq!(hit.handle, FLOOR);
    assert_eq!(
        sim.sweep_sphere_filtered(start, 0.25, Vec3::NEG_Y, 4., true, &[])
            .unwrap()
            .unwrap()
            .handle,
        PLAYER
    );
    let mut packet = [
        2., 0., 4., 0., 0., -2., 0., 4., 0., 0.25, 65535., 65535., 2., 1.,
    ];
    assert_eq!(
        &sim.sweep_sphere_packet(&packet).unwrap()[..4],
        &[2., 3., 1., 3.25]
    );
    for len in [9, 10, 11, 13] {
        assert!(sim.sweep_sphere_packet(&packet[..len]).is_err());
    }
    let mut legacy = packet;
    legacy[0] = 1.;
    assert!(sim.sweep_sphere_packet(&legacy[..10]).is_err());
    assert!(sim.sweep_sphere_packet(&legacy).is_err());
    for bad in [0., -1., f32::NAN, f32::INFINITY, 2e12] {
        packet[9] = bad;
        assert!(sim.sweep_sphere_packet(&packet).is_err());
        assert!(sim.sweep_sphere(start, bad, Vec3::NEG_Y, 4.).is_err());
    }
    sim.step(1, &[Remove(FLOOR), MoveTo(OBSTACLE, Vec3::X * 5.)])
        .unwrap();
    assert_eq!(
        sim.sweep_sphere(start, 0.25, Vec3::NEG_Y, 4.).unwrap(),
        None
    );
}

#[test]
fn filtered_support_releases_capsule_and_rotated_surface_blocks() {
    let mut sim = Simulation::default();
    sim.step(
        0,
        &[
            Gravity(-18.),
            attach(PLAYER, Kind::Character, STANDING, SIZE),
            attach(
                FLOOR,
                Kind::Kinematic,
                Vec3::Y * -0.5,
                Vec3::new(8., 1., 8.),
            ),
            Collision {
                handle: FLOOR,
                layer: 5,
                mask: 1,
                yaw: 0.6,
            },
        ],
    )
    .unwrap();
    assert_eq!(sim.character_states()[0].support, Some(FLOOR));
    let actor = sim
        .step(
            1,
            &[
                MoveTo(FLOOR, Vec3::new(1., -0.5, 0.)),
                Collision {
                    handle: PLAYER,
                    layer: 0,
                    mask: 1,
                    yaw: 0.,
                },
            ],
        )
        .unwrap()
        .bodies[0];
    assert_eq!(actor.position.x, 0.);
    assert!(actor.position.y < STANDING.y);
    assert_eq!(sim.character_states()[0].support, None);

    let mut sim = Simulation::default();
    sim.step(
        0,
        &[
            attach(PLAYER, Kind::Character, Vec3::X * -2., SIZE),
            attach(OBSTACLE, Kind::Static, Vec3::ZERO, Vec3::new(0.2, 3., 5.)),
            Collision {
                handle: OBSTACLE,
                layer: 5,
                mask: 1,
                yaw: std::f32::consts::FRAC_PI_4,
            },
        ],
    )
    .unwrap();
    let state = sim.step(1, &[Move(PLAYER, 180., 0.)]).unwrap();
    assert!(state.bodies[0].position.z > 0.5);
    assert!(state.events.contains(&Event::Contact(PLAYER, OBSTACLE)));
}
