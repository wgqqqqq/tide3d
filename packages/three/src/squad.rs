//! v1 constructor: [version, allies, enemies, (hp, damage, seconds, range)*, save?].
//! A save is the prefix of every readback: [status, (hp, target, ticks)*].
//! Each step appends (from, to, damage) triples. One-based slots reserve
//! zero for the player's attack or an absent target.
use tide3d::{
    encounter::Fighter,
    squad::{Hit, MAX_SIDE, Squad, State, Status, Unit},
    world::HZ,
};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct SquadBattle(Squad);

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
        let &[1., a, e, ref data @ ..] = row else {
            return Err("Expected a v1 squad packet".into());
        };
        let (a, e) = (value(a)? as usize, value(e)? as usize);
        if a > MAX_SIDE || e > MAX_SIDE || data.len() < 4 * (a + e) {
            return Err("Invalid squad size".into());
        }
        let (rules, saved) = data.split_at(4 * (a + e));
        let mut units = Vec::with_capacity(a + e);
        for &[hp, damage, seconds, range] in rules.as_chunks::<4>().0 {
            units.push(Unit {
                fighter: Fighter {
                    hp: value(hp)?,
                    damage: value(damage)?,
                    cooldown_ticks: value((seconds * f64::from(HZ)).ceil())?,
                },
                range,
            });
        }
        let mut squad = Squad::new(&units[..a], &units[a..])?;
        if let Some((&code, states)) = saved.split_first() {
            if states.len() != 3 * (a + e) {
                return Err("Invalid squad save length".into());
            }
            let mut checkpoint = Vec::with_capacity(a + e);
            for &[hp, target, ticks] in states.as_chunks::<3>().0 {
                checkpoint.push(State {
                    hp: value(hp)?,
                    target: (value(target)? as usize).checked_sub(1),
                    cooldown_ticks: value(ticks)?,
                });
            }
            squad.restore(&checkpoint)?;
            if value(code)? != status_code(squad.status()) {
                return Err("Invalid squad status".into());
            }
        }
        Ok(Self(squad))
    }

    fn packet(&self, hits: &[Hit]) -> Vec<u32> {
        let mut row = Vec::with_capacity(1 + 3 * (self.0.state().len() + hits.len()));
        row.push(status_code(self.0.status()));
        let slot = |index: usize| index as u32 + 1;
        for s in self.0.state() {
            row.extend([s.hp, s.target.map_or(0, slot), s.cooldown_ticks]);
        }
        for h in hits {
            row.extend([h.from.map_or(0, slot), slot(h.to), h.damage]);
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
        let hits = self.0.step(distances, value(bonus)?)?;
        Ok(self.packet(&hits))
    }
}
