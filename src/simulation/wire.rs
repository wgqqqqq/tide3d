//! One typed-array adapter for QuickJS and Wasm. See docs/simulation-protocol.md.
use super::{Command, Error, Event, Handle, Kind, MAX_ID, QueryFilter, Simulation, Snapshot, Vec3};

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
                17. if z == 0.
                    && size == Vec3::ZERO
                    && integer(x).is_some_and(|layer| layer < 32) =>
                {
                    Command::QueryShape {
                        handle,
                        layer: x as u8,
                        yaw: y,
                    }
                }
                18. if integer(x).is_some_and(|layer| layer < 32)
                    && integer(y).is_some_and(|lo| lo <= 65535)
                    && integer(z).is_some_and(|hi| hi <= 65535)
                    && sy == 0.
                    && sz == 0. =>
                {
                    Command::Collision {
                        handle,
                        layer: x as u8,
                        mask: y as u32 | ((z as u32) << 16),
                        yaw: sx,
                    }
                }
                19. if size == Vec3::ZERO => Command::Surface {
                    handle,
                    mass: x,
                    friction: y,
                    restitution: z,
                },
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

    /// [2, center xyz, radius, includeSensors, mask low/high u16, ...excluded pairs].
    /// The result starts with 2 followed by all matching handle pairs.
    pub fn overlap_sphere_packet(&self, input: &[f32]) -> Result<Vec<f32>, Error> {
        let invalid = || Error {
            code: "TIDE_INVALID_OVERLAP",
            tick: self.next_tick.saturating_sub(1),
            handle: None,
            help: "use a v2 overlap and zero or more slot/generation pairs",
        };
        let &[2., x, y, z, radius, sensors @ (0. | 1.), ref rows @ ..] = input else {
            return Err(invalid());
        };
        let (mask, exclude) = query_filter(2., rows).ok_or_else(invalid)?;
        let hits = self.overlap_sphere_filtered(
            Vec3::new(x, y, z),
            radius,
            QueryFilter {
                mask,
                include_sensors: sensors == 1.,
                exclude: &exclude,
            },
        )?;
        let mut out = Vec::with_capacity(1 + hits.len() * 2);
        out.push(2.);
        for hit in hits {
            out.extend([hit.slot as f32, hit.generation as f32]);
        }
        Ok(out)
    }

    fn query_packet(&self, input: &[f32], sphere: bool) -> Result<Vec<f32>, Error> {
        let invalid = || Error {
            code: "TIDE_INVALID_RAY",
            tick: self.next_tick.saturating_sub(1),
            handle: None,
            help: "use a v1 or masked v2 ray and zero or more slot/generation pairs",
        };
        let &[
            version @ (VERSION | 2.),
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
        let (mask, exclude) = query_filter(version, rows).ok_or_else(invalid)?;
        let hit = self.cast_filtered(
            Vec3::new(ox, oy, oz),
            radius,
            Vec3::new(dx, dy, dz),
            range,
            QueryFilter {
                mask,
                include_sensors: sensors == 1.,
                exclude: &exclude,
            },
        )?;
        let mut out = vec![version];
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

// Split the 32-bit mask into two lossless f32 lanes. Unmasked v1 callers
// continue to see every layer without changing the exclusion pair layout.
fn query_filter(version: f32, rows: &[f32]) -> Option<(u32, Vec<Handle>)> {
    let (mask, rows) = if version == 2. {
        let (&[low, high], rows) = rows.split_first_chunk::<2>()?;
        let word = |x| integer(x).filter(|&x| x <= 0xffff);
        (word(low)? | (word(high)? << 16), rows)
    } else {
        (u32::MAX, rows)
    };
    let (rows, tail) = rows.as_chunks::<2>();
    if !tail.is_empty() {
        return None;
    }
    let mut exclude = Vec::with_capacity(rows.len());
    for &[slot, generation] in rows {
        let slot = integer(slot).filter(|&id| id > 0)?;
        let generation = integer(generation).filter(|&id| id > 0)?;
        exclude.push(Handle { slot, generation });
    }
    Some((mask, exclude))
}
