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
                1. | 2. | 3. | 9. => {
                    let kind = match op {
                        1. => Kind::Static,
                        2. => Kind::Dynamic,
                        3. => Kind::Sensor,
                        _ => Kind::Trigger,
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
