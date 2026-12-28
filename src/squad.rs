//! Fixed-step squad combat. Navigation supplies a row-major matrix of separations
//! each tick. All fighter indices address the allies first, then the enemies.
use crate::encounter::Fighter;
use std::{cmp::Reverse, ops::Range};

pub const MAX_SIDE: usize = 32;

#[derive(Clone, Copy, Debug)]
pub struct Unit {
    pub fighter: Fighter,
    pub range: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct State {
    pub hp: u32,
    pub target: Option<usize>,
    pub cooldown_ticks: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hit {
    /// None denotes a player skill.
    pub from: Option<usize>,
    pub to: usize,
    pub damage: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Active,
    Won,
    Lost,
}

pub struct Squad {
    units: Vec<Unit>,
    allies: usize,
    state: Vec<State>,
}

impl Squad {
    pub fn new(allies: &[Unit], enemies: &[Unit]) -> Result<Self, &'static str> {
        if [allies, enemies]
            .iter()
            .any(|side| !(1..=MAX_SIDE).contains(&side.len()))
        {
            return Err("Invalid squad size");
        }
        let units: Vec<_> = allies.iter().chain(enemies).copied().collect();
        if units.iter().any(|u| {
            u.fighter.hp == 0
                || u.fighter.damage == 0
                || u.fighter.cooldown_ticks == 0
                || !u.range.is_finite()
                || u.range <= 0.
        }) {
            return Err("Expected positive squad combat stats");
        }
        let state = units
            .iter()
            .map(|u| State {
                hp: u.fighter.hp,
                target: None,
                cooldown_ticks: 0,
            })
            .collect();
        Ok(Self {
            units,
            allies: allies.len(),
            state,
        })
    }

    pub fn status(&self) -> Status {
        let (allies, enemies) = self.state.split_at(self.allies);
        if allies.iter().all(|s| s.hp == 0) {
            Status::Lost
        } else if enemies.iter().all(|s| s.hp == 0) {
            Status::Won
        } else {
            Status::Active
        }
    }

    pub fn state(&self) -> &[State] {
        &self.state
    }

    /// Validate against the current roster before replacing any live state.
    pub fn restore(&mut self, state: &[State]) -> Result<(), &'static str> {
        if state.len() != self.units.len() || state.iter().all(|s| s.hp == 0) {
            return Err("Invalid squad checkpoint");
        }
        for (i, s) in state.iter().enumerate() {
            let fighter = self.units[i].fighter;
            if s.hp > fighter.hp
                || s.cooldown_ticks > fighter.cooldown_ticks
                || s.target.is_some_and(|t| {
                    s.hp == 0
                        || t >= state.len()
                        || state[t].hp == 0
                        || (t < self.allies) == (i < self.allies)
                })
            {
                return Err("Invalid squad member state");
            }
        }
        self.state.copy_from_slice(state);
        Ok(())
    }

    fn distance(&self, from: usize, to: usize, distances: &[f64]) -> f64 {
        let (a, e) = if from < self.allies {
            (from, to)
        } else {
            (to, from)
        };
        distances[a * (self.units.len() - self.allies) + (e - self.allies)]
    }

    /// Rank by coverage, then remaining HP, then nearest teammate. Stable roster
    /// order breaks ties. A separated fighter can still attack a local threat.
    fn assign(
        &mut self,
        side: Range<usize>,
        opponents: Range<usize>,
        distances: &[f64],
    ) -> Option<usize> {
        let focus = opponents
            .clone()
            .filter(|&t| self.state[t].hp > 0)
            .map(|t| {
                let mut count = 0;
                let mut nearest = f64::INFINITY;
                for i in side.clone().filter(|&i| self.state[i].hp > 0) {
                    let d = self.distance(i, t, distances);
                    nearest = nearest.min(d);
                    count += usize::from(d <= self.units[i].range);
                }
                // Nonnegative, finite distances sort in bit order.
                (Reverse(count), self.state[t].hp, nearest.abs().to_bits(), t)
            })
            .min();
        let primary = focus.map(|(_, _, _, index)| index);
        for i in side {
            let can_hit = |t| self.distance(i, t, distances) <= self.units[i].range;
            self.state[i].target = if self.state[i].hp == 0 {
                None
            } else if primary.is_some_and(can_hit) {
                primary
            } else {
                opponents
                    .clone()
                    .filter(|&t| self.state[t].hp > 0 && can_hit(t))
                    .min_by_key(|&t| self.state[t].hp)
                    .or(primary)
            };
        }
        focus.and_then(|(Reverse(count), _, _, index)| (count > 0).then_some(index))
    }

    fn aim(&mut self, distances: &[f64]) -> Option<usize> {
        let allies = 0..self.allies;
        let enemies = self.allies..self.units.len();
        let target = self.assign(allies.clone(), enemies.clone(), distances);
        self.assign(enemies, allies, distances);
        target
    }

    fn strike(
        &mut self,
        from: Option<usize>,
        to: usize,
        amount: u32,
        distances: &[f64],
        hits: &mut Vec<Hit>,
    ) {
        let damage = self.state[to].hp.min(amount);
        self.state[to].hp -= damage;
        hits.push(Hit { from, to, damage });
        if self.state[to].hp == 0 {
            self.aim(distances);
        }
    }

    /// Player skills land first, followed by allies and then enemies. Player
    /// skill availability and cost are owned by gameplay, not the combat clock.
    pub fn step(&mut self, distances: &[f64], bonus: u32) -> Result<Vec<Hit>, &'static str> {
        if distances.len() != self.allies * (self.units.len() - self.allies)
            || distances.iter().any(|d| !d.is_finite() || *d < 0.)
        {
            return Err("Expected one finite nonnegative distance per opposing pair");
        }
        let mut hits = Vec::new();
        if self.status() != Status::Active {
            return Ok(hits);
        }
        for s in &mut self.state {
            s.cooldown_ticks = s.cooldown_ticks.saturating_sub(1);
        }
        if let Some(t) = self.aim(distances).filter(|_| bonus > 0) {
            self.strike(None, t, bonus, distances, &mut hits);
        }
        for i in 0..self.units.len() {
            let Some(t) = self.state[i].target else {
                continue;
            };
            let u = self.units[i];
            if self.state[i].cooldown_ticks == 0 && self.distance(i, t, distances) <= u.range {
                self.state[i].cooldown_ticks = u.fighter.cooldown_ticks;
                self.strike(Some(i), t, u.fighter.damage, distances, &mut hits);
            }
        }
        Ok(hits)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(hp: u32, damage: u32, range: f64) -> Unit {
        Unit {
            fighter: Fighter {
                hp,
                damage,
                cooldown_ticks: 2,
            },
            range,
        }
    }

    #[test]
    fn surviving_attackers_retarget_after_a_kill_and_dead_units_cannot_strike() {
        let mut squad =
            Squad::new(&[unit(5, 5, 3.); 2], &[unit(1, 10, 1.), unit(6, 1, 2.)]).unwrap();
        let hits = squad.step(&[1.; 4], 0).unwrap();
        assert_eq!(
            hits,
            [
                Hit {
                    from: Some(0),
                    to: 2,
                    damage: 1
                },
                Hit {
                    from: Some(1),
                    to: 3,
                    damage: 5
                },
                Hit {
                    from: Some(3),
                    to: 0,
                    damage: 1
                },
            ]
        );
        assert_eq!(squad.state()[0].target, Some(3));
        assert_eq!(squad.state()[2].target, None);
        let checkpoint = squad.state().to_vec();
        assert!(squad.step(&[1.; 4], 0).unwrap().is_empty());
        assert_eq!(squad.step(&[1.; 4], 0).unwrap().len(), 1);
        assert_eq!(squad.status(), Status::Won);
        assert!(squad.state().iter().all(|s| s.target.is_none()));
        squad.restore(&checkpoint).unwrap();
        assert!(squad.step(&[1.; 4], 0).unwrap().is_empty());
        assert_eq!(
            squad.step(&[1.; 4], 20).unwrap(),
            [Hit {
                from: None,
                to: 3,
                damage: 1
            }]
        );
    }

    #[test]
    fn asymmetrical_enemy_ranges_and_separated_allies() {
        let mut squad = Squad::new(&[unit(4, 1, 2.); 2], &[unit(5, 1, 3.); 3]).unwrap();
        let hits = squad.step(&[2., 5., 5., 5., 2., 3.], 0).unwrap();
        assert_eq!(hits.len(), 5);
        assert_eq!(squad.state()[0].target, Some(2));
        assert_eq!(squad.state()[1].target, Some(3));
        assert_eq!(squad.state()[4].target, Some(1));
        assert_eq!(squad.state()[1].hp, 2);
        let checkpoint = squad.state().to_vec();
        assert!(squad.step(&[1.; 5], 5).is_err());
        let mut corrupt = checkpoint.clone();
        corrupt[1].target = Some(usize::MAX);
        assert!(squad.restore(&corrupt).is_err());
        assert_eq!(squad.state(), checkpoint);
    }
}
