//! Fixed-step player combat. The caller supplies distances and aim. Movement,
//! animation and deciding what to do after the final kill remain game logic.

pub const MAX_ENEMIES: usize = 32;

#[derive(Clone, Copy, Debug)]
pub struct Stats {
    pub hp: u32,
    pub shield: u32,
    pub range: f64,
    pub damage: u32,
    pub cooldown_ticks: u32,
}

impl Stats {
    fn validate(self) -> Result<(), &'static str> {
        if self.hp == 0
            || self.damage == 0
            || self.cooldown_ticks == 0
            || !self.range.is_finite()
            || self.range <= 0.
        {
            return Err("Combat HP, damage, range and cooldown must be positive");
        }
        // All effective damage in one tick must fit in Events::hurt.
        if self.hp.checked_add(self.shield).is_none() {
            return Err("Combat HP plus shield exceeds u32");
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Player {
    pub stats: Stats,
    /// Minimum gap between hits. Zero allows several attacks on the same tick.
    pub invulnerability_ticks: u32,
    pub dodge_ticks: u32,
    pub dodge_cooldown_ticks: u32,
}

#[derive(Clone, Copy, Debug)]
pub struct Enemy {
    pub stats: Stats,
    /// Full warning ticks before damage. Leaving range cancels the warning.
    pub windup_ticks: u32,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Input {
    pub attack: bool,
    pub dodge: bool,
    /// Zero-based enemy index. Firing without a target consumes the cooldown.
    pub target: Option<usize>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct State {
    pub tick: u32,
    pub hp: u32,
    pub shield: u32,
    pub kills: u32,
    pub cooldown_ticks: u32,
    pub invulnerability_ticks: u32,
    pub dodge_ticks: u32,
    pub dodge_cooldown_ticks: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EnemyState {
    pub hp: u32,
    pub shield: u32,
    pub cooldown_ticks: u32,
    pub windup_ticks: u32,
    /// The attack resolved this tick, including a hit prevented by immunity.
    pub attacked: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Events {
    pub fired: bool,
    pub hit: Option<usize>,
    pub killed: Option<usize>,
    /// Total effective damage to the player, including absorbed damage.
    pub hurt: u32,
    pub dodged: bool,
    pub evaded: bool,
    pub died: bool,
}

pub struct Combat {
    player: Player,
    enemies: Vec<Enemy>,
    state: State,
    opponents: Vec<EnemyState>,
}

fn strike(hp: &mut u32, shield: &mut u32, damage: u32) -> u32 {
    let absorbed = damage.min(*shield);
    let taken = (damage - absorbed).min(*hp);
    *shield -= absorbed;
    *hp -= taken;
    absorbed + taken
}

impl EnemyState {
    fn step(&mut self, rule: Enemy, distance: f64) -> bool {
        self.cooldown_ticks = self.cooldown_ticks.saturating_sub(1);
        if self.hp == 0 || distance > rule.stats.range || self.cooldown_ticks > 0 {
            self.windup_ticks = 0;
            return false;
        }
        self.windup_ticks = if self.windup_ticks > 0 {
            self.windup_ticks - 1
        } else {
            rule.windup_ticks
        };
        if self.windup_ticks > 0 {
            return false;
        }
        self.cooldown_ticks = rule.stats.cooldown_ticks;
        self.attacked = true;
        true
    }
}

impl Combat {
    pub fn new(player: Player, enemies: &[Enemy]) -> Result<Self, &'static str> {
        if !(1..=MAX_ENEMIES).contains(&enemies.len()) {
            return Err("Expected between 1 and 32 combat enemies");
        }
        player.stats.validate()?;
        if player.dodge_ticks > player.dodge_cooldown_ticks {
            return Err("Dodge cooldown must cover its duration");
        }
        let mut opponents = Vec::with_capacity(enemies.len());
        for enemy in enemies {
            enemy.stats.validate()?;
            opponents.push(EnemyState {
                hp: enemy.stats.hp,
                shield: enemy.stats.shield,
                ..Default::default()
            });
        }
        Ok(Self {
            player,
            enemies: enemies.to_vec(),
            state: State {
                hp: player.stats.hp,
                shield: player.stats.shield,
                ..Default::default()
            },
            opponents,
        })
    }

    pub fn state(&self) -> State {
        self.state
    }

    pub fn enemies(&self) -> &[EnemyState] {
        &self.opponents
    }

    /// Advance one fixed tick. Positive infinity blocks both directions.
    /// First resolve the player's dodge and shot, then attacks in roster order.
    /// A lethal shot therefore interrupts even a fully charged attack.
    pub fn step(&mut self, distances: &[f64], input: Input) -> Result<Events, &'static str> {
        if distances.len() != self.enemies.len() || distances.iter().any(|x| x.is_nan() || *x < 0.)
        {
            return Err("Expected one nonnegative distance per combat enemy");
        }
        if input.target.is_some_and(|i| i >= self.enemies.len()) {
            return Err("Invalid combat target");
        }
        let mut events = Events::default();
        let s = &mut self.state;
        for enemy in &mut self.opponents {
            enemy.attacked = false;
        }
        if s.hp == 0 {
            return Ok(events);
        }

        s.tick = s.tick.saturating_add(1);
        s.cooldown_ticks = s.cooldown_ticks.saturating_sub(1);
        s.invulnerability_ticks = s.invulnerability_ticks.saturating_sub(1);
        s.dodge_ticks = s.dodge_ticks.saturating_sub(1);
        s.dodge_cooldown_ticks = s.dodge_cooldown_ticks.saturating_sub(1);
        let player = self.player;
        if input.dodge && s.dodge_cooldown_ticks == 0 && player.dodge_ticks > 0 {
            events.dodged = true;
            s.dodge_ticks = player.dodge_ticks;
            s.dodge_cooldown_ticks = player.dodge_cooldown_ticks;
        }
        if input.attack && s.cooldown_ticks == 0 {
            events.fired = true;
            s.cooldown_ticks = player.stats.cooldown_ticks;
            if let Some(i) = input.target
                && distances[i] <= player.stats.range
                && self.opponents[i].hp > 0
            {
                let enemy = &mut self.opponents[i];
                events.hit = Some(i);
                strike(&mut enemy.hp, &mut enemy.shield, player.stats.damage);
                if enemy.hp == 0 {
                    *enemy = EnemyState::default();
                    s.kills += 1;
                    events.killed = Some(i);
                }
            }
        }
        for (i, enemy) in self.opponents.iter_mut().enumerate() {
            let rule = self.enemies[i];
            if !enemy.step(rule, distances[i]) {
                continue;
            }
            if s.dodge_ticks > 0 {
                events.evaded = true;
            } else if s.invulnerability_ticks == 0 {
                events.hurt += strike(&mut s.hp, &mut s.shield, rule.stats.damage);
                s.invulnerability_ticks = player.invulnerability_ticks;
                if s.hp == 0 {
                    events.died = true;
                    break;
                }
            }
        }
        Ok(events)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn player() -> Player {
        Player {
            stats: Stats {
                hp: 5,
                shield: 1,
                range: 4.,
                damage: 3,
                cooldown_ticks: 2,
            },
            invulnerability_ticks: 3,
            dodge_ticks: 2,
            dodge_cooldown_ticks: 4,
        }
    }

    fn enemy(windup_ticks: u32) -> Enemy {
        Enemy {
            stats: Stats {
                hp: 4,
                shield: 2,
                range: 2.,
                damage: 2,
                cooldown_ticks: 1,
            },
            windup_ticks,
        }
    }

    const IDLE: Input = Input {
        attack: false,
        dodge: false,
        target: None,
    };
    const SHOT: Input = Input {
        attack: true,
        target: Some(0),
        ..IDLE
    };
    const DODGE: Input = Input {
        dodge: true,
        ..IDLE
    };

    #[test]
    fn player_can_interrupt_an_impact_and_only_kill_once() {
        let mut battle = Combat::new(player(), &[enemy(2)]).unwrap();
        let first = battle.step(&[2.], SHOT).unwrap();
        assert_eq!((first.hit, first.killed), (Some(0), None));
        assert_eq!(
            battle.enemies()[0],
            EnemyState {
                hp: 3,
                windup_ticks: 2,
                ..Default::default()
            }
        );
        assert_eq!(battle.step(&[2.], SHOT).unwrap(), Events::default());
        assert_eq!(battle.enemies()[0].windup_ticks, 1);
        let kill = battle.step(&[2.], SHOT).unwrap();
        assert_eq!((kill.hit, kill.killed, kill.hurt), (Some(0), Some(0), 0));
        assert_eq!(battle.enemies()[0], EnemyState::default());
        battle.step(&[2.], IDLE).unwrap();
        assert_eq!(
            battle.step(&[2.], SHOT).unwrap(),
            Events {
                fired: true,
                ..Default::default()
            }
        );
        assert_eq!(battle.state().kills, 1);
    }

    #[test]
    fn blocked_warning_restarts_and_an_out_of_range_shot_still_costs_time() {
        let mut battle = Combat::new(player(), &[enemy(1)]).unwrap();
        battle.step(&[2.], IDLE).unwrap();
        assert_eq!(battle.enemies()[0].windup_ticks, 1);
        let miss = battle.step(&[f64::INFINITY], SHOT).unwrap();
        assert_eq!(
            miss,
            Events {
                fired: true,
                ..Default::default()
            }
        );
        assert_eq!(battle.enemies()[0].windup_ticks, 0);
        assert_eq!(battle.step(&[2.], SHOT).unwrap(), Events::default());
        assert_eq!(battle.step(&[2.], IDLE).unwrap().hurt, 2);
        assert_eq!(battle.enemies()[0].cooldown_ticks, 1);
        assert_eq!(battle.step(&[2.], IDLE).unwrap().hurt, 0);
        assert_eq!(battle.enemies()[0].windup_ticks, 1);
        assert_eq!(battle.step(&[2.], IDLE).unwrap().hurt, 0);
        assert!(battle.enemies()[0].attacked);
    }

    #[test]
    fn dodge_and_hit_immunity_have_independent_exact_windows() {
        let mut battle = Combat::new(player(), &[enemy(0); 2]).unwrap();
        let mut trace = Vec::new();
        for _ in 0..7 {
            let event = battle.step(&[1., 1.], DODGE).unwrap();
            assert!(battle.enemies().iter().all(|e| e.attacked));
            trace.push((event.dodged, event.evaded, event.hurt));
        }
        assert_eq!(
            trace,
            [
                (true, true, 0),
                (false, true, 0),
                (false, false, 2),
                (false, false, 0),
                (true, true, 0),
                (false, true, 0),
                (false, false, 2)
            ]
        );
        assert_eq!((battle.state().hp, battle.state().shield), (2, 0));
    }

    #[test]
    fn zero_immunity_allows_simultaneous_hits_and_caps_total_damage_at_death() {
        let mut rules = player();
        rules.invulnerability_ticks = 0;
        rules.stats.hp = 4;
        let mut battle = Combat::new(rules, &[enemy(0); 4]).unwrap();
        let event = battle.step(&[1.; 4], IDLE).unwrap();
        assert_eq!((event.hurt, event.died), (5, true));
        assert!(!battle.enemies()[3].attacked);
        assert_eq!(battle.step(&[1.; 4], SHOT).unwrap(), Events::default());
        assert!(battle.enemies().iter().all(|e| !e.attacked));
        assert_eq!((battle.state().tick, battle.state().hp), (1, 0));
    }

    #[test]
    fn invalid_rules_and_commands_cannot_change_a_tick() {
        assert!(Combat::new(player(), &[]).is_err());
        assert!(Combat::new(player(), &[enemy(0); MAX_ENEMIES + 1]).is_err());
        let mut rules = player();
        rules.dodge_ticks = 5;
        assert!(Combat::new(rules, &[enemy(1)]).is_err());
        let mut invalid = enemy(1);
        invalid.stats.hp = u32::MAX;
        assert!(Combat::new(player(), &[invalid]).is_err());
        let mut battle = Combat::new(player(), &[enemy(0)]).unwrap();
        battle.step(&[1.], IDLE).unwrap();
        let player = battle.state();
        let enemies = battle.enemies().to_vec();
        for distances in [&[][..], &[f64::NAN], &[-1.], &[f64::NEG_INFINITY]] {
            assert!(battle.step(distances, SHOT).is_err());
        }
        assert!(
            battle
                .step(
                    &[1.],
                    Input {
                        target: Some(1),
                        ..SHOT
                    }
                )
                .is_err()
        );
        assert_eq!(battle.state(), player);
        assert_eq!(battle.enemies(), enemies);
    }
}
