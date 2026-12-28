//! v1 constructor: [version, allies, enemies, (hp, damage, seconds, range)*, save?].
//! A save is the prefix of every readback: [status, (hp, target, ticks)*].
//! Each step appends (from, to, damage) triples. One-based slots reserve
//! zero for the player's attack or an absent target.
//! v2 appends (role, heal or defender multiplier) to each rule, (threat, effective healing) to each
//! state and the amount healed to each hit. Version 1 keeps its exact layout.
use tide3d::{
    encounter::Fighter,
    squad::{Hit, MAX_SIDE, Role, Squad, State, Status, Unit},
    world::HZ,
};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct SquadBattle {
    squad: Squad,
    tactical: bool,
}

fn value(x: f64) -> Result<u32, String> {
    if (0.0..=u32::MAX as f64).contains(&x) && x.fract() == 0. {
        Ok(x as u32)
    } else {
        Err("Expected an unsigned integer in squad packet".into())
    }
}

fn status_code(status: Status) -> u32 {
    match status {
        Status::Active => 0,
        Status::Won => 1,
        Status::Lost => 2,
    }
}

impl SquadBattle {
    pub fn new(row: &[f64]) -> Result<Self, String> {
        let &[version, a, e, ref data @ ..] = row else {
            return Err("Expected a squad packet".into());
        };
        let (rule_stride, state_stride) = match value(version)? {
            1 => (4, 3),
            2 => (6, 5),
            _ => return Err("Unsupported squad version".into()),
        };
        let tactical = version == 2.;
        let (a, e) = (value(a)? as usize, value(e)? as usize);
        if a > MAX_SIDE || e > MAX_SIDE || data.len() < rule_stride * (a + e) {
            return Err("Invalid squad size".into());
        }
        let (rules, saved) = data.split_at(rule_stride * (a + e));
        let mut units = Vec::with_capacity(a + e);
        let mut roles = [Vec::new(), Vec::new()];
        for (i, rule) in rules.chunks_exact(rule_stride).enumerate() {
            let [hp, damage, seconds, range, ..] = *rule else {
                unreachable!()
            };
            if tactical {
                let role = match (value(rule[4])?, value(rule[5])?) {
                    (0, 0) => None,
                    (1, 0) => Some(Role::Damage),
                    (2, 0) => Some(Role::Tank),
                    (4, multiplier) => Some(Role::Defender { multiplier }),
                    (3, heal) if heal > 0 => Some(Role::Healer { heal }),
                    _ => return Err("Invalid squad role or healing".into()),
                };
                if let Some(role) = role {
                    roles[usize::from(i >= a)].push(role);
                }
            }
            units.push(Unit {
                fighter: Fighter {
                    hp: value(hp)?,
                    damage: value(damage)?,
                    cooldown_ticks: value((seconds * f64::from(HZ)).ceil())?,
                },
                range,
            });
        }
        let mut squad = Squad::with_roles(&units[..a], &units[a..], &roles[0], &roles[1])?;
        if let Some((&code, states)) = saved.split_first() {
            if states.len() != state_stride * (a + e) {
                return Err("Invalid squad save length".into());
            }
            let mut checkpoint = Vec::with_capacity(a + e);
            for state in states.chunks_exact(state_stride) {
                checkpoint.push(State {
                    hp: value(state[0])?,
                    target: (value(state[1])? as usize).checked_sub(1),
                    cooldown_ticks: value(state[2])?,
                    threat: if tactical { value(state[3])? } else { 0 },
                    healing: if tactical { value(state[4])? } else { 0 },
                });
            }
            squad.restore(&checkpoint)?;
            if value(code)? != status_code(squad.status()) {
                return Err("Invalid squad status".into());
            }
        }
        Ok(Self { squad, tactical })
    }

    fn packet(&self, hits: &[Hit]) -> Vec<u32> {
        let mut row = Vec::with_capacity(
            1 + if self.tactical {
                5 * self.squad.state().len() + 4 * hits.len()
            } else {
                3 * (self.squad.state().len() + hits.len())
            },
        );
        row.push(status_code(self.squad.status()));
        let slot = |index: usize| index as u32 + 1;
        for s in self.squad.state() {
            row.extend([s.hp, s.target.map_or(0, slot), s.cooldown_ticks]);
            if self.tactical {
                row.extend([s.threat, s.healing]);
            }
        }
        for h in hits {
            row.extend([h.from.map_or(0, slot), slot(h.to), h.damage]);
            if self.tactical {
                row.push(h.heal);
            }
        }
        row
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl SquadBattle {
    pub fn observe(&self) -> Vec<u32> {
        self.packet(&[])
    }
    pub fn step(&mut self, distances: &[f64], bonus: f64) -> Result<Vec<u32>, String> {
        let hits = self.squad.step(distances, value(bonus)?)?;
        Ok(self.packet(&hits))
    }
}
