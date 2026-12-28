//! Single v1 packet contract shared by QuickJS and Wasm.
//! Input: version, eight configuration values and optional six-field save.
//! Output: hp, enemy HP, status, three cooldowns and three hit events.
use tide3d::{
    encounter::{Damage, Encounter, Fighter, Rules, State, Status},
    world::HZ,
};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct Duel(Encounter);

fn value(n: f64) -> Result<u32, String> {
    if n >= 0. && n <= u32::MAX as f64 && n.fract() == 0. {
        Ok(n as u32)
    } else {
        Err("Expected an unsigned integer in encounter packet".into())
    }
}

fn fighter(hp: f64, damage: f64, seconds: f64) -> Result<Fighter, String> {
    Ok(Fighter {
        hp: value(hp)?,
        damage: value(damage)?,
        cooldown_ticks: value((seconds * f64::from(HZ)).ceil())?,
    })
}

impl Duel {
    pub fn new(row: &[f64]) -> Result<Self, String> {
        let &[
            1.,
            hp,
            damage,
            period,
            enemy_hp,
            strike,
            interval,
            range,
            assist,
            ref saved @ ..,
        ] = row
        else {
            return Err("Expected a v1 encounter packet".into());
        };
        let rules = Rules {
            ally: fighter(hp, damage, period)?,
            enemy: fighter(enemy_hp, strike, interval)?,
            range,
            assist_damage: value(assist)?,
            assist_cooldown_ticks: (HZ / 2.) as u32,
        };
        if saved.is_empty() {
            return Ok(Self(Encounter::new(rules)?));
        }
        let &[hp, enemy_hp, code, a, b, c] = saved else {
            return Err("Invalid encounter save length".into());
        };
        let state = State {
            hp: value(hp)?,
            enemy_hp: value(enemy_hp)?,
            status: match code {
                0. => Status::Chasing,
                1. => Status::Fighting,
                2. => Status::Won,
                3. => Status::Lost,
                _ => return Err("Invalid encounter status".into()),
            },
            cooldown_ticks: value(a)?,
            enemy_cooldown_ticks: value(b)?,
            assist_cooldown_ticks: value(c)?,
        };
        Ok(Self(Encounter::restore(rules, state)?))
    }

    fn packet(&self, damage: Damage) -> Vec<u32> {
        let s = self.0.state();
        let status = match s.status {
            Status::Chasing => 0,
            Status::Fighting => 1,
            Status::Won => 2,
            Status::Lost => 3,
        };
        vec![
            s.hp,
            s.enemy_hp,
            status,
            s.cooldown_ticks,
            s.enemy_cooldown_ticks,
            s.assist_cooldown_ticks,
            damage.hit,
            damage.counter,
            damage.assist,
        ]
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl Duel {
    pub fn observe(&self) -> Vec<u32> {
        self.packet(Damage::default())
    }

    pub fn step(&mut self, distance: f64, assist: bool) -> Result<Vec<u32>, String> {
        let changes = self.0.step(distance, assist)?;
        Ok(self.packet(changes))
    }
}
