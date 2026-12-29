//! One typed-array adapter for QuickJS and Wasm. See docs/simulation-protocol.md.
use super::{Command, Error, Event, Handle, Kind, MAX_ID, Simulation, Snapshot, Vec3};

const VERSION: f32 = 1.;
const STRIDE: usize = 9;

fn integer(n: f32) -> Option<u32> {
    (n.fract() == 0. && (0.0..=MAX_ID as f32).contains(&n)).then_some(n as u32)
}

impl Simulation {
    /// Consume a v1 batch and return the completed pose and event snapshot.
    pub fn submit(&mut self, input: &[f32]) -> Result<Vec<f32>, Error> {
        let invalid = |code, help| Error {
            code,
            tick: self.next_tick,
            handle: None,
            help,
        };
        let [version, tick, rows @ ..] = input else {
            return Err(invalid("TIDE_INVALID_BATCH", "supply a version and tick"));
        };
        if *version != VERSION {
            return Err(invalid("TIDE_VERSION", "use simulation protocol version 1"));
        }
        let tick = integer(*tick)
            .ok_or_else(|| invalid("TIDE_INVALID_TICK", "use a 24-bit integer tick"))?;
        let (rows, tail) = rows.as_chunks::<STRIDE>();
        if !tail.is_empty() {
            return Err(invalid(
                "TIDE_INVALID_BATCH",
                "supply exactly nine floats per command",
            ));
        }
        let mut commands = Vec::with_capacity(rows.len());
        for &[op, slot, generation, x, y, z, sx, sy, sz] in rows {
            let handle = match (integer(slot), integer(generation)) {
                (Some(slot), Some(generation)) => Handle { slot, generation },
                _ => {
                    return Err(invalid(
                        "TIDE_INVALID_HANDLE",
                        "use integer slot and generation",
                    ));
                }
            };
            let v = Vec3::new(x, y, z);
            let size = Vec3::new(sx, sy, sz);
            let command = match op {
                1. | 2. | 3. | 9. | 10. | 11. | 12. | 13. | 14. | 15. => {
                    let kind = match op {
                        1. => Kind::Static,
                        2. => Kind::Dynamic,
                        3. => Kind::Sensor,
                        9. => Kind::Trigger,
                        10. => Kind::RampPosX,
                        11. => Kind::RampNegX,
                        12. => Kind::RampPosZ,
                        13. => Kind::RampNegZ,
                        14. => Kind::Character,
                        _ => Kind::Kinematic,
                    };
                    Command::Attach {
                        handle,
                        kind,
                        position: v,
                        size,
                    }
                }
                4. if y == 0. && size == Vec3::ZERO => Command::Move(handle, x, z),
                5. if size == Vec3::ZERO => Command::Impulse(handle, v),
                6. if size == Vec3::ZERO => Command::Teleport(handle, v),
                7. if v == Vec3::ZERO && size == Vec3::ZERO => Command::Remove(handle),
                16. if size == Vec3::ZERO => Command::MoveTo(handle, v),
                8. if slot == 0.
                    && generation == 0.
                    && x == 0.
                    && z == 0.
                    && size == Vec3::ZERO =>
                {
                    Command::Gravity(y)
                }
                _ => {
                    return Err(Error {
                        code: "TIDE_INVALID_COMMAND",
                        tick,
                        handle: Some(handle),
                        help: "use v1 opcodes and zero every unused field",
                    });
                }
            };
            commands.push(command);
        }
        self.step(tick, &commands).map(encode)
    }

    /// [version, tick, count, ... (slot, generation, grounded, support slot, support generation)].
    pub fn character_states_packet(&self) -> Vec<f32> {
        let states = self.character_states();
        let mut out = Vec::with_capacity(3 + 5 * states.len());
        out.extend([
            VERSION,
            self.next_tick.saturating_sub(1) as f32,
            states.len() as f32,
        ]);
        for state in states {
            out.extend([
                state.handle.slot as f32,
                state.handle.generation as f32,
                u8::from(state.support.is_some()) as f32,
                state.support.map_or(0, |h| h.slot) as f32,
                state.support.map_or(0, |h| h.generation) as f32,
            ]);
        }
        out
    }
}

fn encode(snapshot: Snapshot) -> Vec<f32> {
    let mut out =
        Vec::with_capacity(4 + STRIDE * snapshot.bodies.len() + 5 * snapshot.events.len());
    out.extend([
        VERSION,
        snapshot.tick as f32,
        snapshot.bodies.len() as f32,
        snapshot.events.len() as f32,
    ]);
    for b in snapshot.bodies {
        out.extend([
            b.handle.slot as f32,
            b.handle.generation as f32,
            b.kind as u32 as f32,
        ]);
        out.extend(b.position.to_array());
        out.extend(b.velocity.to_array());
    }
    for event in snapshot.events {
        let (op, actor, other) = match event {
            Event::Contact(a, b) => (1., a, b),
            Event::SensorEnter(a, b) => (2., a, b),
            Event::TriggerEnter(a, b) => (3., a, b),
            Event::TriggerExit(a, b) => (4., a, b),
        };
        out.extend([
            op,
            actor.slot as f32,
            actor.generation as f32,
            other.slot as f32,
            other.generation as f32,
        ]);
    }
    out
}

impl Simulation {
    /// [version, origin xyz, direction xyz, range, includeSensors, ...excluded handle pairs].
    /// A miss returns only the version. A hit appends a handle, distance, point and normal.
    pub fn raycast_packet(&self, input: &[f32]) -> Result<Vec<f32>, Error> {
        self.query_packet(input, false)
    }

    /// Same layout and result as raycast_packet with a positive radius after includeSensors.
    #[cfg(feature = "character")]
    pub fn sweep_sphere_packet(&self, input: &[f32]) -> Result<Vec<f32>, Error> {
        self.query_packet(input, true)
    }

    fn query_packet(&self, input: &[f32], sphere: bool) -> Result<Vec<f32>, Error> {
        let invalid = || Error {
            code: "TIDE_INVALID_RAY",
            tick: self.next_tick.saturating_sub(1),
            handle: None,
            help: "use a v1 ray and zero or more slot/generation pairs",
        };
        let &[
            VERSION,
            ox,
            oy,
            oz,
            dx,
            dy,
            dz,
            range,
            sensors @ (0. | 1.),
            ref rows @ ..,
        ] = input
        else {
            return Err(invalid());
        };
        let (radius, rows) = if sphere {
            let (&radius, rows) = rows.split_first().ok_or_else(invalid)?;
            if !(radius > 0. && radius <= 1e12) {
                return Err(invalid());
            }
            (radius, rows)
        } else {
            (0., rows)
        };
        let (rows, tail) = rows.as_chunks::<2>();
        if !tail.is_empty() {
            return Err(invalid());
        }
        let mut exclude = Vec::with_capacity(rows.len());
        for &[slot, generation] in rows {
            let slot = integer(slot).filter(|&id| id > 0).ok_or_else(invalid)?;
            let generation = integer(generation)
                .filter(|&id| id > 0)
                .ok_or_else(invalid)?;
            exclude.push(Handle { slot, generation });
        }
        let hit = self.cast_filtered(
            Vec3::new(ox, oy, oz),
            radius,
            Vec3::new(dx, dy, dz),
            range,
            sensors == 1.,
            &exclude,
        )?;
        let mut out = vec![VERSION];
        if let Some(hit) = hit {
            out.extend([
                hit.handle.slot as f32,
                hit.handle.generation as f32,
                hit.distance,
            ]);
            out.extend(hit.point.to_array());
            out.extend(hit.normal.to_array());
        }
        Ok(out)
    }
}
