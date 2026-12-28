//! Two combatants on the same fixed clock as the rest of the simulation.
//! The caller supplies separation and a nearby player's assist input once per
//! tick. Navigation owns positions and may act on [Status::Chasing].

#[derive(Clone, Copy, Debug)]
pub struct Fighter {
    pub hp: u32,
    pub damage: u32,
    /// Minimum number of ticks between two hits.
    pub cooldown_ticks: u32,
}

#[derive(Clone, Copy, Debug)]
pub struct Rules {
    pub ally: Fighter,
    pub enemy: Fighter,
    pub range: f64,
    /// Zero disables player strikes.
    pub assist_damage: u32,
    pub assist_cooldown_ticks: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Chasing,
    Fighting,
    Won,
    Lost,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct State {
    pub hp: u32,
    pub enemy_hp: u32,
    pub status: Status,
    pub cooldown_ticks: u32,
    pub enemy_cooldown_ticks: u32,
    pub assist_cooldown_ticks: u32,
}

/// Actual damage dealt this step. A lethal hit is capped at the remaining HP.
#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Damage {
    pub hit: u32,
    pub counter: u32,
    pub assist: u32,
}

pub struct Encounter {
    rules: Rules,
    state: State,
}

impl Encounter {
    pub fn new(rules: Rules) -> Result<Self, &'static str> {
        Self::restore(
            rules,
            State {
                hp: rules.ally.hp,
                enemy_hp: rules.enemy.hp,
                status: Status::Chasing,
                cooldown_ticks: 0,
                enemy_cooldown_ticks: 0,
                assist_cooldown_ticks: 0,
            },
        )
    }

    /// Resume a checkpoint without replaying the last damage events.
    pub fn restore(rules: Rules, state: State) -> Result<Self, &'static str> {
        for fighter in [rules.ally, rules.enemy] {
            if fighter.hp == 0 || fighter.damage == 0 || fighter.cooldown_ticks == 0 {
                return Err("HP, damage and attack cooldown must be positive");
            }
        }
        if !rules.range.is_finite() || rules.range <= 0. || rules.assist_cooldown_ticks == 0 {
            return Err("Range and assist cooldown must be positive");
        }
        if state.hp > rules.ally.hp
            || state.enemy_hp > rules.enemy.hp
            || state.cooldown_ticks > rules.ally.cooldown_ticks
            || state.enemy_cooldown_ticks > rules.enemy.cooldown_ticks
            || state.assist_cooldown_ticks > rules.assist_cooldown_ticks
            || (state.hp == 0) != (state.status == Status::Lost)
            || (state.enemy_hp == 0) != (state.status == Status::Won)
        {
            return Err("Invalid encounter checkpoint");
        }
        Ok(Self { rules, state })
    }

    pub fn state(&self) -> State {
        self.state
    }

    /// Both attacks and assistance require contact. Cooldowns continue to run
    /// during pursuit. On ties the ally and then the player strike first, so
    /// a defeated opponent cannot retaliate. Terminal states are frozen.
    pub fn step(&mut self, distance: f64, assist: bool) -> Result<Damage, &'static str> {
        if !distance.is_finite() || distance < 0. {
            return Err("Expected a finite nonnegative encounter distance");
        }
        let s = &mut self.state;
        let rules = &self.rules;
        let mut damage = Damage::default();
        if matches!(s.status, Status::Won | Status::Lost) {
            return Ok(damage);
        }

        s.cooldown_ticks = s.cooldown_ticks.saturating_sub(1);
        s.enemy_cooldown_ticks = s.enemy_cooldown_ticks.saturating_sub(1);
        s.assist_cooldown_ticks = s.assist_cooldown_ticks.saturating_sub(1);
        if distance > rules.range {
            s.status = Status::Chasing;
            return Ok(damage);
        }

        if s.cooldown_ticks == 0 {
            damage.hit = s.enemy_hp.min(rules.ally.damage);
            s.enemy_hp -= damage.hit;
            s.cooldown_ticks = rules.ally.cooldown_ticks;
        }
        if assist && rules.assist_damage > 0 && s.enemy_hp > 0 && s.assist_cooldown_ticks == 0 {
            damage.assist = s.enemy_hp.min(rules.assist_damage);
            s.enemy_hp -= damage.assist;
            s.assist_cooldown_ticks = rules.assist_cooldown_ticks;
        }
        if s.enemy_hp > 0 && s.enemy_cooldown_ticks == 0 {
            damage.counter = s.hp.min(rules.enemy.damage);
            s.hp -= damage.counter;
            s.enemy_cooldown_ticks = rules.enemy.cooldown_ticks;
        }
        s.status = if s.enemy_hp == 0 {
            Status::Won
        } else if s.hp == 0 {
            Status::Lost
        } else {
            Status::Fighting
        };
        Ok(damage)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules() -> Rules {
        Rules {
            ally: Fighter {
                hp: 7,
                damage: 4,
                cooldown_ticks: 3,
            },
            enemy: Fighter {
                hp: 9,
                damage: 3,
                cooldown_ticks: 2,
            },
            assist_damage: 2,
            assist_cooldown_ticks: 5,
            range: 1.25,
        }
    }

    #[test]
    fn pursuit_and_persistence_keep_independent_cooldowns() {
        let mut duel = Encounter::new(rules()).unwrap();
        assert_eq!(duel.step(1.26, true).unwrap(), Damage::default());
        assert_eq!(duel.state().status, Status::Chasing);
        assert_eq!(
            duel.step(1.25, true).unwrap(),
            Damage {
                hit: 4,
                assist: 2,
                counter: 3
            }
        );
        let checkpoint = duel.state();
        let mut resumed = Encounter::restore(rules(), checkpoint).unwrap();
        assert_eq!(checkpoint.status, Status::Fighting);
        for distance in [0., 3., 0.] {
            assert_eq!(duel.step(distance, true), resumed.step(distance, true));
            assert_eq!(duel.state(), resumed.state());
        }
        assert_eq!(duel.state().status, Status::Won);
        assert_eq!((duel.state().hp, duel.state().enemy_hp), (4, 0));
        let final_state = duel.state();
        assert_eq!(duel.step(2., true).unwrap(), Damage::default());
        assert_eq!(duel.state(), final_state);
    }

    #[test]
    fn lethal_damage_is_capped_and_never_simultaneous() {
        let mut loss = Encounter::new(rules()).unwrap();
        let sequence: Vec<_> = (0..5).map(|_| loss.step(0., false).unwrap()).collect();
        assert_eq!(
            sequence[4],
            Damage {
                counter: 1,
                ..Damage::default()
            }
        );
        assert_eq!(loss.state().status, Status::Lost);
        assert_eq!(loss.step(0., true).unwrap(), Damage::default());

        let mut lethal = rules();
        lethal.assist_damage = u32::MAX;
        let mut victory = Encounter::new(lethal).unwrap();
        assert_eq!(
            victory.step(1., true).unwrap(),
            Damage {
                hit: 4,
                assist: 5,
                counter: 0
            }
        );
        assert_eq!(victory.state().status, Status::Won);
    }

    #[test]
    fn invalid_updates_are_atomic_and_checkpoint_cannot_resurrect() {
        let mut duel = Encounter::new(rules()).unwrap();
        duel.step(0., false).unwrap();
        let mut snapshot = duel.state();
        for distance in [-0.1, f64::NAN, f64::INFINITY] {
            assert!(duel.step(distance, false).is_err());
            assert_eq!(duel.state(), snapshot);
        }
        snapshot.status = Status::Lost;
        assert!(Encounter::restore(rules(), snapshot).is_err());
        snapshot.hp = 0;
        snapshot.assist_cooldown_ticks = 6;
        assert!(Encounter::restore(rules(), snapshot).is_err());
        assert!(
            Encounter::new(Rules {
                range: f64::NAN,
                ..rules()
            })
            .is_err()
        );
    }
}
