use super::{Command::*, *};

const PLAYER: Handle = Handle {
    slot: 1,
    generation: 1,
};
const PICKUP: Handle = Handle {
    slot: 2,
    generation: 1,
};
const WALL: Handle = Handle {
    slot: 3,
    generation: 1,
};

fn cube(handle: Handle, kind: Kind, x: f32) -> Command {
    Attach {
        handle,
        kind,
        position: Vec3::X * x,
        size: Vec3::ONE,
    }
}

#[test]
fn tick_zero_is_an_initial_snapshot_then_60_hz() {
    let mut game = Simulation::default();
    let init = game
        .step(
            0,
            &[
                cube(PLAYER, Kind::Dynamic, 0.),
                Move(PLAYER, 1., 0.),
                Move(PLAYER, 3., 4.),
                Impulse(PLAYER, Vec3::X),
            ],
        )
        .unwrap();
    assert_eq!(init.tick, 0);
    assert_eq!(init.bodies[0].position, Vec3::ZERO);
    assert!(init.events.is_empty());
    for tick in 1..=60 {
        let state = game.step(tick, &[]).unwrap();
        let expected = Vec3::new(4., 0., 4.) * (tick as f32 / 60.);
        assert!((state.bodies[0].position - expected).length() < 1e-5);
    }
}

#[test]
fn swept_sensor_before_wall_and_none_behind_it() {
    let mut game = Simulation::default();
    let far = Handle {
        slot: 4,
        generation: 1,
    };
    game.step(
        0,
        &[
            cube(WALL, Kind::Static, 5.),
            cube(PLAYER, Kind::Dynamic, 0.),
            cube(PICKUP, Kind::Sensor, 2.),
            cube(far, Kind::Sensor, 6.),
        ],
    )
    .unwrap();
    let state = game.step(1, &[Move(PLAYER, 600., 0.)]).unwrap();
    assert_eq!(state.bodies[0].position, Vec3::X * 4.);
    assert_eq!(state.bodies[0].velocity, Vec3::ZERO);
    assert_eq!(
        state.events,
        [
            Event::Contact(PLAYER, WALL),
            Event::SensorEnter(PLAYER, PICKUP),
            Event::SensorExit(PLAYER, PICKUP)
        ]
    );
    let state = game.step(2, &[Remove(PICKUP)]).unwrap();
    assert!(state.events.is_empty());
    assert_eq!(state.bodies.len(), 3);
}

#[test]
fn enter_once_per_overlap_and_generation_with_no_teleport_sweep() {
    let mut game = Simulation::default();
    game.step(
        0,
        &[
            cube(PLAYER, Kind::Dynamic, 0.),
            cube(PICKUP, Kind::Sensor, 0.),
        ],
    )
    .unwrap();
    let first = Event::SensorEnter(PLAYER, PICKUP);
    assert_eq!(game.step(1, &[]).unwrap().events, [first]);
    assert!(game.step(2, &[]).unwrap().events.is_empty());
    let next = Handle {
        generation: 2,
        ..PICKUP
    };
    let state = game
        .step(3, &[Remove(PICKUP), cube(next, Kind::Sensor, 0.)])
        .unwrap();
    assert_eq!(state.events, [Event::SensorEnter(PLAYER, next)]);
    let left = game.step(4, &[Teleport(PLAYER, Vec3::X * -2.)]).unwrap();
    assert_eq!(left.events, [Event::SensorExit(PLAYER, next)]);
    let across = game.step(5, &[Teleport(PLAYER, Vec3::X * 2.)]).unwrap();
    assert!(across.events.is_empty());
    let state = game.step(6, &[Teleport(PLAYER, Vec3::ZERO)]).unwrap();
    assert_eq!(state.events, [Event::SensorEnter(PLAYER, next)]);
}

#[test]
fn jump_gravity_and_floor_work_below_world_origin() {
    let mut game = Simulation::default();
    let floor = Attach {
        handle: WALL,
        kind: Kind::Static,
        position: Vec3::NEG_Y * 3.,
        size: Vec3::new(10., 1., 10.),
    };
    game.step(
        0,
        &[
            Gravity(-18.),
            floor,
            cube(PLAYER, Kind::Dynamic, 0.),
            Teleport(PLAYER, Vec3::NEG_Y * 2.),
        ],
    )
    .unwrap();
    let jumping = game
        .step(1, &[Impulse(PLAYER, Vec3::Y * 6.), Move(PLAYER, 1., 0.)])
        .unwrap();
    assert!(jumping.bodies[0].velocity.y > 5.);
    let mut landed = false;
    for tick in 2..=60 {
        let frame = game.step(tick, &[]).unwrap();
        landed |= frame.events.contains(&Event::Contact(PLAYER, WALL));
        assert!(frame.bodies[0].position.y >= -2.00001);
    }
    assert!(landed);
    let position = game.step(61, &[]).unwrap().bodies[0].position;
    assert!((position.y + 2.).abs() < 1e-5);
}

#[test]
fn stale_generation_rolls_back_the_entire_tick_including_removal() {
    let mut game = Simulation::default();
    let replacement = Handle {
        generation: 2,
        ..PLAYER
    };
    game.step(0, &[cube(PLAYER, Kind::Dynamic, 0.)]).unwrap();
    let swap = [Remove(PLAYER), cube(replacement, Kind::Dynamic, 3.)];
    let err = game
        .step(1, &[swap[0], swap[1], Impulse(PLAYER, Vec3::X)])
        .unwrap_err();
    assert_eq!(err.code, "TIDE_STALE_HANDLE");
    assert_eq!(err.handle, Some(PLAYER));
    assert_eq!(game.step(1, &swap).unwrap().bodies[0].handle, replacement);
    let err = game
        .step(2, &[Move(replacement, 3., 0.), Remove(PLAYER)])
        .unwrap_err();
    assert_eq!(err.code, "TIDE_STALE_HANDLE");
    assert_eq!(game.step(2, &[]).unwrap().bodies[0].position, Vec3::X * 3.);
    game.step(3, &[Remove(replacement)]).unwrap();
    assert_eq!(
        game.step(4, &[swap[1]]).unwrap_err().code,
        "TIDE_STALE_HANDLE"
    );
}

#[test]
fn malformed_wire_data_does_not_advance_the_world() {
    let mut game = Simulation::default();
    let cases: &[(&[f32], &str)] = &[
        (&[], "TIDE_INVALID_BATCH"),
        (&[2., 0., 0.], "TIDE_INVALID_BATCH"),
        (&[1., 0.], "TIDE_VERSION"),
        (
            &[2., 0., 3., 1., 1., 0., 0., 0., 1., 1., 1.],
            "TIDE_INVALID_COMMAND",
        ),
        (&[2., 1.], "TIDE_INVALID_TICK"),
        (&[2., 0.25], "TIDE_INVALID_TICK"),
        (
            &[2., 0., 2., 0.1, 1., 0., 0., 0., 1., 1., 1.],
            "TIDE_INVALID_HANDLE",
        ),
        (
            &[2., 0., 2., 1., 1., 0., 0., 0., 1., 0., 1.],
            "TIDE_INVALID_VALUE",
        ),
        (
            &[2., 0., 2., 1., 1., f32::NAN, 0., 0., 1., 1., 1.],
            "TIDE_INVALID_VALUE",
        ),
        (
            &[2., 0., 8., 0., 0., 0., 1., 0., 0., 0., 0.],
            "TIDE_INVALID_GRAVITY",
        ),
        (
            &[2., 0., 4., 1., 1., 0., 1., 0., 0., 0., 0.],
            "TIDE_INVALID_COMMAND",
        ),
    ];
    for &(batch, code) in cases {
        assert_eq!(game.submit(batch).unwrap_err().code, code);
    }
    game.submit(&[2., 0., 1., 1., 1., 0., 0., 0., 1., 1., 1.])
        .unwrap();
    assert_eq!(
        game.submit(&[2., 1., 5., 1., 1., 1., 0., 0., 0., 0., 0.])
            .unwrap_err()
            .code,
        "TIDE_NOT_DYNAMIC"
    );
    assert_eq!(game.submit(&[2., 1.]).unwrap()[2], 1.);
}

#[test]
fn wire_layout_matches_direct_rust_with_events() {
    let mut game = Simulation::default();
    let mut wire = Simulation::default();
    let initial = game
        .step(
            0,
            &[
                Gravity(0.),
                cube(PLAYER, Kind::Dynamic, 0.),
                cube(PICKUP, Kind::Sensor, 1.5),
            ],
        )
        .unwrap();
    let first = wire
        .submit(&[
            2., 0., 8., 0., 0., 0., 0., 0., 0., 0., 0., 2., 1., 1., 0., 0., 0., 1., 1., 1., 9., 2.,
            1., 1.5, 0., 0., 1., 1., 1.,
        ])
        .unwrap();
    assert_eq!(first[2] as usize, initial.bodies.len());
    let next = game.step(1, &[Move(PLAYER, 60., 0.)]).unwrap();
    let out = wire
        .submit(&[2., 1., 4., 1., 1., 60., 0., 0., 0., 0., 0.])
        .unwrap();
    assert_eq!(&out[..4], &[2., 1., 2., 1.]);
    assert_eq!(&out[4..7], &[1., 1., 2.]);
    assert_eq!(out[7..10], next.bodies[0].position.to_array());
    assert_eq!(out[10..13], next.bodies[0].velocity.to_array());
    assert_eq!(next.events, [Event::SensorEnter(PLAYER, PICKUP)]);
    assert_eq!(&out[22..], &[3., 1., 1., 2., 1.]);
}

#[test]
fn trigger_repeats_on_reentry_and_observes_only_live_pairs() {
    let mut game = Simulation::default();
    let init = game
        .step(
            0,
            &[
                cube(PLAYER, Kind::Dynamic, 0.),
                cube(PICKUP, Kind::Sensor, 0.),
                cube(WALL, Kind::Dynamic, 2.),
            ],
        )
        .unwrap();
    assert!(init.events.is_empty());
    let enter = Event::SensorEnter(PLAYER, PICKUP);
    let exit = Event::SensorExit(PLAYER, PICKUP);
    assert_eq!(game.step(1, &[]).unwrap().events, [enter]);
    assert!(game.step(2, &[]).unwrap().events.is_empty());

    // Moving the zone places both actors on its inclusive boundaries.
    assert_eq!(
        game.step(3, &[Teleport(PICKUP, Vec3::X)]).unwrap().events,
        [Event::SensorEnter(WALL, PICKUP)]
    );
    assert_eq!(
        game.step(4, &[Teleport(PLAYER, Vec3::NEG_X * 3.)])
            .unwrap()
            .events,
        [exit]
    );
    // Teleporting across the entire zone does not count as entering it.
    assert!(
        game.step(5, &[Teleport(PLAYER, Vec3::X * 6.)])
            .unwrap()
            .events
            .is_empty()
    );
    assert_eq!(
        game.step(6, &[Teleport(PLAYER, Vec3::ZERO)])
            .unwrap()
            .events,
        [enter]
    );
    let next = Handle {
        generation: 2,
        ..PICKUP
    };
    let replace = [Remove(PICKUP), cube(next, Kind::Sensor, 0.)];
    assert_eq!(
        game.step(7, &replace).unwrap().events,
        [Event::SensorEnter(PLAYER, next)]
    );
    assert!(game.step(8, &[Remove(PLAYER)]).unwrap().events.is_empty());
}

#[test]
fn trigger_wire_sweeps_after_the_blocking_door_opens() {
    let mut game = Simulation::default();
    let mut start = vec![2., 0.];
    for (op, slot, x) in [(2., 1., 0.), (1., 2., 2.), (9., 3., 4.)] {
        start.extend([op, slot, 1., x, 0., 0., 1., 1., 1.]);
    }
    assert_eq!(game.submit(&start).unwrap()[24], 9.);
    let blocked = game
        .submit(&[2., 1., 4., 1., 1., 600., 0., 0., 0., 0., 0.])
        .unwrap();
    assert_eq!(blocked[7], 1.);
    assert_eq!(&blocked[31..], &[1., 1., 1., 2., 1.]);
    let mut open = vec![2., 2., 7., 2., 1., 0., 0., 0., 0., 0., 0.];
    open.extend([4., 1., 1., 600., 0., 0., 0., 0., 0.]);
    let crossed = game.submit(&open).unwrap();
    assert!(crossed[7] > 5.);
    assert_eq!(&crossed[22..], &[3., 1., 1., 3., 1., 4., 1., 1., 3., 1.]);
    assert_eq!(game.submit(&[2., 3.]).unwrap()[3], 0.);
}

fn slope(kind: Kind) -> Command {
    Attach {
        handle: WALL,
        kind,
        position: Vec3::Y,
        size: Vec3::new(4., 2., 4.),
    }
}

#[test]
fn rays_see_wedges_not_bounds_and_never_advance_the_tick() {
    let mut game = Simulation::default();
    game.step(
        0,
        &[
            slope(Kind::RampPosX),
            cube(PICKUP, Kind::Sensor, 0.),
            Teleport(PICKUP, Vec3::Y * 3.),
        ],
    )
    .unwrap();
    let origin = Vec3::new(0., 6., 0.);
    let direction = Vec3::NEG_Y * 3.;
    let hit = game.raycast(origin, direction, 5.).unwrap().unwrap();
    assert_eq!(hit.handle, WALL);
    assert_eq!(hit.point, Vec3::Y);
    assert!((hit.normal - Vec3::new(-1., 2., 0.).normalize()).length() < 1e-6);
    assert_eq!(game.raycast(origin, direction, 4.99).unwrap(), None);
    assert_eq!(
        game.raycast_filtered(origin, direction, 10., true, &[])
            .unwrap()
            .unwrap()
            .handle,
        PICKUP
    );
    assert_eq!(
        game.raycast_filtered(origin, direction, 10., false, &[WALL])
            .unwrap(),
        None
    );
    assert_eq!(
        game.raycast(origin, Vec3::ZERO, 10.).unwrap_err().code,
        "TIDE_INVALID_RAY"
    );
    let packet = [2., 0., 6., 0., 0., -3., 0., 10., 1., 65535., 65535., 2., 1.];
    assert_eq!(
        &game.raycast_packet(&packet).unwrap()[..7],
        &[2., 3., 1., 5., 0., 1., 0.]
    );
    for len in [9, 10, 12] {
        assert!(game.raycast_packet(&packet[..len]).is_err());
    }
    let mut legacy = packet;
    legacy[0] = 1.;
    assert!(game.raycast_packet(&legacy[..9]).is_err());
    assert!(game.raycast_packet(&legacy).is_err());
    game.step(1, &[Remove(WALL)]).unwrap();
    assert_eq!(game.raycast_packet(&packet).unwrap(), [2.]);
}

#[test]
fn ray_ties_inside_and_slot_reuse() {
    let mut game = Simulation::default();
    game.step(
        0,
        &[
            cube(WALL, Kind::Static, 0.),
            cube(PLAYER, Kind::Dynamic, 0.),
        ],
    )
    .unwrap();
    let hit = game.raycast(Vec3::ZERO, Vec3::X, 0.).unwrap().unwrap();
    assert_eq!(
        (hit.handle, hit.distance, hit.normal),
        (PLAYER, 0., Vec3::ZERO)
    );
    let next = Handle {
        generation: 2,
        ..PLAYER
    };
    game.step(1, &[Remove(PLAYER), cube(next, Kind::Static, 0.)])
        .unwrap();
    let hit = game
        .raycast_filtered(Vec3::X * 2., Vec3::NEG_X, 1.5, false, &[PLAYER])
        .unwrap()
        .unwrap();
    assert_eq!((hit.handle, hit.normal), (next, Vec3::X));
}

#[test]
fn box_crosses_all_four_slopes_and_returns_to_the_flat_without_launching() {
    for (kind, axis) in [
        (Kind::RampPosX, Vec3::X),
        (Kind::RampNegX, Vec3::NEG_X),
        (Kind::RampPosZ, Vec3::Z),
        (Kind::RampNegZ, Vec3::NEG_Z),
    ] {
        let mut game = Simulation::default();
        let floor = Attach {
            handle: PICKUP,
            kind: Kind::Static,
            position: Vec3::NEG_Y * 0.5,
            size: Vec3::new(30., 1., 30.),
        };
        let deck = Attach {
            handle: Handle {
                slot: 4,
                generation: 1,
            },
            kind: Kind::Static,
            position: axis * 4. + Vec3::Y,
            size: Vec3::new(4., 2., 4.),
        };
        game.step(
            0,
            &[
                Gravity(-18.),
                floor,
                slope(kind),
                deck,
                cube(PLAYER, Kind::Dynamic, 0.),
                Teleport(PLAYER, -axis * 3. + Vec3::Y * 0.5),
            ],
        )
        .unwrap();
        for tick in 1..=120 {
            let x = if tick <= 60 { tick } else { 120 - tick };
            let x = x as f32 / 10. - 3.;
            let speed = if tick <= 60 { 6. } else { -6. };
            let snapshot = game
                .step(tick, &[Move(PLAYER, axis.x * speed, axis.z * speed)])
                .unwrap();
            let body = snapshot.bodies[0];
            let expected = axis * x + Vec3::Y * (0.5 + ((x + 2.5) * 0.5).clamp(0., 2.));
            assert!(!game.physics.saturated(), "{kind:?} tick {tick} {body:?}");
            assert!(
                (body.position - expected).length() < 1e-4,
                "{kind:?} tick {tick} {body:?}, expected {expected:?}"
            );
            assert_eq!(body.velocity.y, 0.);
        }
    }
}

#[test]
fn ramp_blocks_the_back_and_underside_and_does_not_grab_jumps() {
    let mut game = Simulation::default();
    game.step(
        0,
        &[
            slope(Kind::RampPosX),
            cube(PLAYER, Kind::Dynamic, 4.),
            Teleport(PLAYER, Vec3::new(4., 1., 0.)),
        ],
    )
    .unwrap();
    let b = game.step(1, &[Move(PLAYER, -500., 0.)]).unwrap().bodies[0];
    assert_eq!(b.position, Vec3::new(2.5, 1., 0.));
    let b = game
        .step(
            2,
            &[
                Teleport(PLAYER, Vec3::NEG_Y * 4.),
                Impulse(PLAYER, Vec3::Y * 500.),
            ],
        )
        .unwrap()
        .bodies[0];
    assert!((b.position.y + 0.5).abs() < 1e-5);
    let b = game
        .step(
            3,
            &[
                Teleport(PLAYER, Vec3::Y * 1.75),
                Impulse(PLAYER, Vec3::Y * 6.),
            ],
        )
        .unwrap()
        .bodies[0];
    assert_eq!(b.velocity.y, 6.);
    assert!((b.position.y - 1.85).abs() < 1e-5);
}

#[test]
fn varied_slopes_with_partial_ticks() {
    for (run, rise, speed) in [
        (6., 2., 7.),
        (3.5, 1.2, 3.1),
        (8., 3., 500.),
        (6., 1.5, 4.5),
        (4., 2., 5.),
        (5., 2., 5.5),
    ] {
        let mut sim = Simulation::default();
        let x0 = -run * 0.5 - 1.;
        sim.step(
            0,
            &[
                Gravity(-18.),
                Attach {
                    handle: PLAYER,
                    kind: Kind::Dynamic,
                    position: Vec3::new(x0, 0.7, 0.),
                    size: Vec3::new(0.6, 1.4, 0.6),
                },
                Attach {
                    handle: PICKUP,
                    kind: Kind::Static,
                    position: Vec3::NEG_Y * 0.5,
                    size: Vec3::new(100., 1., 10.),
                },
                Attach {
                    handle: WALL,
                    kind: Kind::RampPosX,
                    position: Vec3::Y * (rise * 0.5),
                    size: Vec3::new(run, rise, 4.),
                },
                Attach {
                    handle: Handle {
                        slot: 4,
                        generation: 1,
                    },
                    kind: Kind::Static,
                    position: Vec3::new(run * 0.5 + 10., rise * 0.5, 0.),
                    size: Vec3::new(20., rise, 4.),
                },
            ],
        )
        .unwrap();
        let count = ((run + 2.) * 60. / speed).ceil() as u32;
        for tick in 1..=2 * count {
            let sign = if tick <= count { 1. } else { -1. };
            let b = sim
                .step(tick, &[Move(PLAYER, speed * sign, 0.)])
                .unwrap()
                .bodies[0];
            let x = x0 + tick.min(2 * count - tick) as f32 * speed / 60.;
            let h = 0.7 + ((x + run * 0.5 + 0.3) * rise / run).clamp(0., rise);
            assert!(
                (b.position - Vec3::new(x, h, 0.)).length() < 2e-4 && !sim.physics.saturated(),
                "run {run} rise {rise} speed {speed} tick {tick}/{count} {b:?}, expected {x} {h}"
            );
        }
    }
}

#[test]
fn sphere_overlap_counts_touching_and_resolves_edges_capsules_and_ramps() {
    let mut sim = Simulation::default();
    sim.step(0, &[cube(WALL, Kind::Static, 0.)]).unwrap();
    let near = |p| sim.overlap_sphere(p, 0.5).unwrap();
    assert_eq!(near(Vec3::X), [WALL]);
    assert_eq!(near(Vec3::new(0.8, 0.8, 0.8)), []);
    assert_eq!(near(Vec3::new(0.78, 0.78, 0.78)), [WALL]);

    for (kind, up) in [
        (Kind::RampPosX, Vec3::X),
        (Kind::RampNegX, Vec3::NEG_X),
        (Kind::RampPosZ, Vec3::Z),
        (Kind::RampNegZ, Vec3::NEG_Z),
    ] {
        let mut sim = Simulation::default();
        sim.step(0, &[cube(WALL, kind, 0.)]).unwrap();
        let normal = (Vec3::Y - up).normalize();
        let side = up.cross(Vec3::Y);
        // The closest point is on the sloped edge. The end face is 0.3 away
        // and the inclined plane 0.4 away.
        let center = side * 0.8 + normal * 0.4;
        assert_eq!(sim.overlap_sphere(center, 0.499).unwrap(), []);
        assert_eq!(sim.overlap_sphere(center, 0.501).unwrap(), [WALL]);
        assert_eq!(
            sim.overlap_sphere(-up + Vec3::NEG_Y * 0.5, 0.5).unwrap(),
            [WALL]
        );
    }

    #[cfg(feature = "character")]
    {
        let mut sim = Simulation::default();
        sim.step(
            0,
            &[Attach {
                handle: PLAYER,
                kind: Kind::Character,
                position: Vec3::ZERO,
                size: Vec3::new(1., 2., 1.),
            }],
        )
        .unwrap();
        assert_eq!(
            sim.overlap_sphere(Vec3::new(0.5, 1., 0.5), 0.35).unwrap(),
            []
        );
        assert_eq!(sim.overlap_sphere(Vec3::Y * 1.25, 0.25).unwrap(), [PLAYER]);
    }
}

#[test]
fn rotated_queries_filter_in_world_space_and_leave_contacts_axis_aligned() {
    let mut sim = Simulation::default();
    sim.step(
        0,
        &[
            Attach {
                handle: WALL,
                kind: Kind::Static,
                position: Vec3::ZERO,
                size: Vec3::new(4., 1., 0.5),
            },
            QueryShape {
                handle: WALL,
                layer: 31,
                yaw: std::f32::consts::FRAC_PI_4,
            },
            cube(PLAYER, Kind::Dynamic, -4.),
            cube(PICKUP, Kind::Sensor, 0.),
        ],
    )
    .unwrap();
    let n = (Vec3::X + Vec3::Z).normalize();
    let filter = QueryFilter {
        mask: 1 << 31,
        ..Default::default()
    };
    assert_eq!(sim.overlap_sphere(n, 0.7).unwrap(), []);
    assert_eq!(sim.overlap_sphere(n, 0.8).unwrap(), [WALL]);
    let hit = sim.raycast_with(n * 2., -n, 5., filter).unwrap().unwrap();
    assert_eq!(hit.handle, WALL);
    assert!((hit.distance - 1.75).abs() < 1e-5);
    assert!(hit.point.distance(n * 0.25) < 1e-5);
    assert!(hit.normal.distance(n) < 1e-5);
    #[cfg(feature = "character")]
    {
        let ball = sim
            .sweep_sphere_with(n * 2., 0.125, -n, 5., filter)
            .unwrap()
            .unwrap();
        assert!((ball.distance - 1.625).abs() < 1e-5);
        assert!(ball.point.distance(hit.point) < 1e-5);
        assert!(ball.normal.distance(n) < 1e-5);
    }
    let tick = sim.step(1, &[Move(PLAYER, 420., 0.)]).unwrap();
    assert_eq!(tick.events, [Event::Contact(PLAYER, WALL)]);
    assert_eq!(tick.bodies[0].position, Vec3::X * -2.5);
}

#[test]
fn sphere_query_packets_reject_malformed_filters_and_reset_on_slot_reuse() {
    let mut sim = Simulation::default();
    sim.submit(&[
        2., 0., 1., 3., 1., 0., 0., 0., 1., 1., 1., 17., 3., 1., 31., 0., 0., 0., 0., 0., 9., 2.,
        1., 0., 0., 0., 1., 1., 1.,
    ])
    .unwrap();
    let packet = [2., 0., 0., 0., 1., 1., 1., 32768.];
    let query = |p: &[f32]| sim.overlap_sphere_packet(p).unwrap();
    assert_eq!(query(&packet), [2., 2., 1., 3., 1.]);
    assert_eq!(
        query(&[2., 0., 0., 0., 1., 1., 1., 32768., 2., 1.]),
        [2., 3., 1.]
    );
    for row in [6, 7, 9] {
        let mut malformed = packet.to_vec();
        malformed.push(2.);
        assert!(sim.overlap_sphere_packet(&malformed[..row]).is_err());
    }
    for (index, value) in [
        (0, 1.),
        (2, f32::INFINITY),
        (4, 0.),
        (4, f32::NAN),
        (5, 2.),
        (6, 0.1),
        (7, 65536.),
    ] {
        let mut p = packet;
        p[index] = value;
        assert_eq!(
            sim.overlap_sphere_packet(&p).unwrap_err().code,
            "TIDE_INVALID_OVERLAP"
        );
    }
    assert!(
        sim.step(
            1,
            &[
                QueryShape {
                    handle: WALL,
                    layer: 0,
                    yaw: 0.
                },
                QueryShape {
                    handle: PICKUP,
                    layer: 32,
                    yaw: 0.
                }
            ]
        )
        .is_err()
    );
    let high = QueryFilter {
        mask: 1 << 31,
        ..Default::default()
    };
    assert_eq!(
        sim.overlap_sphere_filtered(Vec3::ZERO, 1., high).unwrap(),
        [WALL]
    );
    let next = Handle {
        generation: 2,
        ..WALL
    };
    sim.step(1, &[Remove(WALL), cube(next, Kind::Static, 0.)])
        .unwrap();
    assert_eq!(
        sim.overlap_sphere_filtered(Vec3::ZERO, 1., high).unwrap(),
        []
    );
    assert_eq!(sim.overlap_sphere(Vec3::ZERO, 1.).unwrap(), [next]);
}

#[test]
fn dynamic_mass_scales_momentum_across_steps_and_new_handles_reset() {
    let mut sim = Simulation::default();
    let mat = Surface {
        handle: PLAYER,
        mass: 2.,
        friction: 0.7,
        restitution: 1.,
    };
    let shot = Impulse(PLAYER, Vec3::X * 8.);
    let state = sim
        .step(0, &[cube(PLAYER, Kind::Dynamic, 0.), mat, shot])
        .unwrap();
    assert_eq!(state.bodies[0].velocity.x, 4.);
    let state = sim.step(1, &[shot]).unwrap();
    assert_eq!(state.bodies[0].velocity.x, 8.);
    assert_eq!(state.bodies[0].contact.mass, 2.);
    let next = Handle {
        generation: 2,
        ..PLAYER
    };
    let state = sim
        .step(
            2,
            &[
                Remove(PLAYER),
                cube(next, Kind::Dynamic, 0.),
                Impulse(next, Vec3::X * 8.),
            ],
        )
        .unwrap();
    assert_eq!(state.bodies[0].velocity.x, 8.);
    assert_eq!(state.bodies[0].contact, ContactSettings::default());
}

#[test]
fn impact_conserves_momentum_and_slide_resists_without_reversal() {
    let mut sim = Simulation::default();
    sim.step(
        0,
        &[
            cube(PLAYER, Kind::Dynamic, 0.),
            cube(WALL, Kind::Dynamic, 1.),
            Surface {
                handle: PLAYER,
                mass: 3.,
                friction: 0.,
                restitution: 1.,
            },
            Impulse(PLAYER, Vec3::X * 12.),
        ],
    )
    .unwrap();
    let state = sim.step(1, &[]).unwrap();
    assert!((state.bodies[0].velocity.x - 2.).abs() < 1e-5);
    assert!((state.bodies[1].velocity.x - 6.).abs() < 1e-5);
    let mut sim = Simulation::default();
    sim.step(
        0,
        &[
            Gravity(-18.),
            cube(PLAYER, Kind::Dynamic, 0.),
            Attach {
                handle: WALL,
                kind: Kind::Static,
                position: -Vec3::Y,
                size: Vec3::new(32., 1., 32.),
            },
            Surface {
                handle: WALL,
                mass: 1.,
                friction: 0.5,
                restitution: 0.,
            },
            Impulse(PLAYER, Vec3::new(3., 0., 4.)),
        ],
    )
    .unwrap();
    let mut speed = 5.;
    for tick in 1..=60 {
        let state = sim.step(tick, &[]).unwrap();
        let v = state.bodies[0].velocity;
        assert!((v.length() - (speed - 0.15f32).max(0.)).abs() < 1e-5);
        assert!(v.x >= -1e-6 && v.z >= -1e-6);
        speed = v.length();
    }
    assert!(speed < 1e-6);
}

#[test]
fn physical_masks_require_both_sides_and_revoke_trigger_overlap() {
    let mut sim = Simulation::default();
    let mask = |handle, layer, mask| Collision {
        handle,
        layer,
        mask,
        yaw: 0.,
    };
    sim.step(
        0,
        &[
            cube(PLAYER, Kind::Dynamic, 0.),
            mask(PLAYER, 31, 1 << 2),
            cube(WALL, Kind::Static, 2.),
            mask(WALL, 2, 1),
            cube(PICKUP, Kind::Sensor, 2.),
            mask(PICKUP, 2, 1 << 31),
        ],
    )
    .unwrap();
    let hit = sim.step(1, &[Move(PLAYER, 120., 0.)]).unwrap();
    assert_eq!(hit.bodies[0].position.x, 2.);
    assert_eq!(hit.events, [Event::SensorEnter(PLAYER, PICKUP)]);
    let exit = sim
        .step(2, &[Move(PLAYER, 0., 0.), mask(PLAYER, 31, 0)])
        .unwrap();
    assert_eq!(exit.events, [Event::SensorExit(PLAYER, PICKUP)]);
    let hits = sim.overlap_sphere(Vec3::X * 2., 0.1).unwrap();
    assert_eq!(hits, [PLAYER, WALL]);
    assert!(sim.step(3, &[]).unwrap().events.is_empty());
}

#[test]
fn yawed_fixed_boxes_deflect_a_fast_box_and_agree_with_queries() {
    for kind in [Kind::Static, Kind::Kinematic] {
        let mut sim = Simulation::default();
        sim.step(
            0,
            &[
                cube(PLAYER, Kind::Dynamic, -4.),
                Attach {
                    handle: WALL,
                    kind,
                    position: Vec3::ZERO,
                    size: Vec3::new(0.2, 2., 5.),
                },
                Collision {
                    handle: WALL,
                    layer: 0,
                    mask: u32::MAX,
                    yaw: std::f32::consts::FRAC_PI_4,
                },
                Surface {
                    handle: WALL,
                    mass: 1.,
                    restitution: 1.,
                    friction: 0.,
                },
            ],
        )
        .unwrap();
        let hit = sim.raycast(Vec3::NEG_X * 2., Vec3::X, 4.).unwrap().unwrap();
        assert_eq!(hit.handle, WALL);
        assert!(hit.normal.z > 0.70);
        let state = sim.step(1, &[Move(PLAYER, 480., 0.)]).unwrap();
        let actor = state.bodies[0];
        assert!((actor.velocity.z - 480.).abs() < 0.001);
        assert!(actor.velocity.x.abs() < 0.001);
        assert!(actor.position.z > 5.);
        assert_eq!(state.events, [Event::Contact(PLAYER, WALL)]);
    }
}

#[test]
fn invalid_contact_rows_reject_the_whole_tick() {
    let mut sim = Simulation::default();
    let mut batch = [
        2., 0., 2., 1., 1., 0., 0., 0., 1., 1., 1., 18., 1., 1., 31., 65535., 65536., 0., 0., 0.,
        19., 1., 1., 2., 0.2, 1., 0., 0., 0.,
    ];
    assert_eq!(sim.submit(&batch).unwrap_err().code, "TIDE_INVALID_COMMAND");
    batch[16] = 32768.;
    batch[17] = 0.1;
    assert_eq!(
        sim.submit(&batch).unwrap_err().code,
        "TIDE_INVALID_COLLISION"
    );
    batch[17] = 0.;
    batch[23] = f32::NAN;
    assert_eq!(sim.submit(&batch).unwrap_err().code, "TIDE_INVALID_SURFACE");
    batch[23] = 2.;
    sim.submit(&batch).unwrap();
    let state = sim.step(1, &[]).unwrap();
    assert_eq!(state.bodies[0].contact.mask, 0x8000ffff);
}
