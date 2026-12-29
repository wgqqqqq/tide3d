//! v1 rules: [1, player stats, immunity, dodge, dodge cooldown,
//!            (enemy stats, windup)*]. Stats: HP, shield, range, damage, cooldown.
//! Readback: eight player fields, seven events, then five fields per enemy.
//! Enemy slots are one-based on the wire. Zero means no target.
use tide3d::combat::{Combat, Enemy, Events, Input, MAX_ENEMIES, Player, Stats};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct CombatBattle(Combat);

fn value(x: f64) -> Result<u32, String> {
    if (0.0..=u32::MAX as f64).contains(&x) && x.fract() == 0. {
        Ok(x as u32)
    } else {
        Err("Expected an unsigned integer in combat packet".into())
    }
}

fn stats(row: &[f64]) -> Result<Stats, String> {
    Ok(Stats {
        hp: value(row[0])?,
        shield: value(row[1])?,
        range: row[2],
        damage: value(row[3])?,
        cooldown_ticks: value(row[4])?,
    })
}

impl CombatBattle {
    pub fn new(row: &[f64]) -> Result<Self, String> {
        let Some((head, rest)) = row.split_first_chunk::<9>() else {
            return Err("Expected a v1 combat packet".into());
        };
        let (rules, extra) = rest.as_chunks::<6>();
        if head[0] != 1. || !extra.is_empty() || rules.len() > MAX_ENEMIES {
            return Err("Invalid v1 combat packet".into());
        }
        let player = Player {
            stats: stats(&head[1..])?,
            invulnerability_ticks: value(head[6])?,
            dodge_ticks: value(head[7])?,
            dodge_cooldown_ticks: value(head[8])?,
        };
        let mut enemies = Vec::with_capacity(rules.len());
        for rule in rules {
            enemies.push(Enemy {
                stats: stats(rule)?,
                windup_ticks: value(rule[5])?,
            });
        }
        Ok(Self(Combat::new(player, &enemies)?))
    }

    fn packet(&self, events: Events) -> Vec<u32> {
        let s = self.0.state();
        let slot = |i: usize| i as u32 + 1;
        let mut row = Vec::with_capacity(15 + 5 * self.0.enemies().len());
        row.extend([
            s.tick,
            s.hp,
            s.shield,
            s.kills,
            s.cooldown_ticks,
            s.invulnerability_ticks,
            s.dodge_ticks,
            s.dodge_cooldown_ticks,
            events.fired as u32,
            events.hit.map_or(0, slot),
            events.killed.map_or(0, slot),
            events.hurt,
            events.dodged as u32,
            events.evaded as u32,
            events.died as u32,
        ]);
        for enemy in self.0.enemies() {
            row.extend([
                enemy.hp,
                enemy.shield,
                enemy.cooldown_ticks,
                enemy.windup_ticks,
                enemy.attacked as u32,
            ]);
        }
        row
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl CombatBattle {
    pub fn observe(&self) -> Vec<u32> {
        self.packet(Events::default())
    }

    pub fn step(
        &mut self,
        distances: &[f64],
        target: f64,
        attack: bool,
        dodge: bool,
    ) -> Result<Vec<u32>, String> {
        let input = Input {
            target: (value(target)? as usize).checked_sub(1),
            attack,
            dodge,
        };
        let events = self.0.step(distances, input)?;
        Ok(self.packet(events))
    }
}
