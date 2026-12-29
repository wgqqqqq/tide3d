//! Actions, fixed-step dynamics, joint fades and host-owned sound effects.
mod input;
mod physics;
mod presentation;
mod sample;
use crate::{
    Vec3,
    world::{Entity, HZ, World},
};
pub use input::{Action, Input, Key};
pub use physics::{Contact, Physics, Ramp, RigidBody};
pub use presentation::{JointPose, SoundMixer};
pub use sample::SoundClip;

/// Clock and linear cross-fade between application-defined states.
/// Repeating a state leaves its clock running.
#[derive(Clone, Copy, Debug)]
pub struct AnimationState<S> {
    current: S,
    elapsed: f32,
    previous: Option<(S, f32)>,
    duration: f32,
}

impl<S: Copy + PartialEq> AnimationState<S> {
    pub fn new(state: S) -> Self {
        Self {
            current: state,
            elapsed: 0.,
            previous: None,
            duration: 0.,
        }
    }
    pub fn current(&self) -> S {
        self.current
    }
    pub fn elapsed(&self) -> f32 {
        self.elapsed
    }
    /// Previous state and its advancing clip time during a transition.
    pub fn previous(&self) -> Option<(S, f32)> {
        self.previous
    }
    /// The current state's blend weight, reaching one when the fade finishes.
    pub fn weight(&self) -> f32 {
        if self.previous.is_some() {
            self.elapsed / self.duration
        } else {
            1.
        }
    }
    /// A new transition interrupts an older fade. Nonpositive or invalid fade
    /// durations select the new clip immediately.
    pub fn transition(&mut self, next: S, seconds: f32) -> bool {
        if next == self.current {
            return false;
        }
        self.previous =
            (seconds.is_finite() && seconds > 0.).then_some((self.current, self.elapsed));
        self.duration = seconds;
        self.current = next;
        self.elapsed = 0.;
        true
    }
    pub fn advance(&mut self, dt: f32) {
        if !dt.is_finite() || dt <= 0. {
            return;
        }
        self.elapsed = (self.elapsed + dt).min(f32::MAX);
        if self.elapsed >= self.duration {
            self.previous = None;
        }
        if let Some((_, time)) = &mut self.previous {
            *time = (*time + dt).min(f32::MAX);
        }
    }
}

/// The host maps a game-defined cue ID to a loaded sound.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SoundEvent<K> {
    pub cue: K,
    pub position: Vec3,
    pub tick: u64,
}

/// Drain once after all fixed ticks of a frame. The queue keeps its allocation.
pub struct SoundEvents<K>(Vec<SoundEvent<K>>);
impl<K> Default for SoundEvents<K> {
    fn default() -> Self {
        Self(Vec::new())
    }
}
impl<K> SoundEvents<K> {
    pub fn emit(&mut self, cue: K, position: Vec3, tick: u64) {
        self.0.push(SoundEvent {
            cue,
            position,
            tick,
        });
    }
    pub fn drain(&mut self) -> impl ExactSizeIterator<Item = SoundEvent<K>> + '_ {
        self.0.drain(..)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Locomotion {
    Idle,
    Walk,
    Run,
    Jump,
    Fall,
}

/// Kinematic parameters in world units, seconds and units per second squared.
#[derive(Debug, Clone, Copy)]
pub struct Movement {
    pub walk_speed: f32,
    pub run_speed: f32,
    pub acceleration: f32,
    pub jump_speed: f32,
    pub gravity: f32,
}
impl Default for Movement {
    fn default() -> Self {
        Self {
            walk_speed: 3.,
            run_speed: 6.,
            acceleration: 24.,
            jump_speed: 5.,
            gravity: 15.,
        }
    }
}

/// One actor's kinematic state. Choose [Character::step] for flat XZ
/// movement or [Character::step_on] for world-space feet on raised surfaces.
pub struct Character {
    actor: Entity,
    movement: Movement,
    horizontal: Vec3,
    vertical: f32,
    height: f32,
    animation: AnimationState<Locomotion>,
    entered: Vec<Entity>,
}

pub struct CharacterMotion<'a> {
    pub position: Vec3,
    pub blocked_by: Option<Entity>,
    pub entered: &'a [Entity],
    pub state: Locomotion,
    pub jumped: bool,
    pub landed: bool,
}

impl Character {
    pub fn new(actor: Entity) -> Self {
        Self {
            actor,
            movement: Movement::default(),
            horizontal: Vec3::ZERO,
            vertical: 0.,
            height: 0.,
            animation: AnimationState::new(Locomotion::Idle),
            entered: Vec::new(),
        }
    }
    pub fn with_movement(actor: Entity, config: Movement) -> Result<Self, &'static str> {
        if ![
            config.walk_speed,
            config.run_speed,
            config.acceleration,
            config.jump_speed,
            config.gravity,
        ]
        .into_iter()
        .all(|x| x.is_finite() && x > 0.)
            || config.walk_speed > config.run_speed
        {
            return Err(
                "expected finite positive movement parameters and run speed at least walk speed",
            );
        }
        Ok(Self {
            movement: config,
            ..Self::new(actor)
        })
    }
    pub fn animation(&self) -> &AnimationState<Locomotion> {
        &self.animation
    }
    pub fn actor(&self) -> Entity {
        self.actor
    }

    fn desired_velocity(&self, input: &Input) -> Vec3 {
        let config = self.movement;
        let sprint = input.held(Action::Sprint);
        let speed = if sprint {
            config.run_speed
        } else {
            config.walk_speed
        };
        let target = input.direction() * speed;
        self.horizontal
            .move_towards(target, config.acceleration / HZ)
    }
    fn advance_animation(&mut self, input: &Input) -> Locomotion {
        let sprint = input.held(Action::Sprint);
        let state = if self.height > 0. {
            if self.vertical > 0. {
                Locomotion::Jump
            } else {
                Locomotion::Fall
            }
        } else if self.horizontal.length_squared() < 1e-8 {
            Locomotion::Idle
        } else if sprint {
            Locomotion::Run
        } else {
            Locomotion::Walk
        };
        self.animation.transition(state, 0.1);
        self.animation.advance(1. / HZ);
        state
    }

    /// Call once per fixed tick. XZ sweeps include obstacles and triggers while
    /// jumping. World rejects an entire obstructed step. Stale IDs return None.
    pub fn step<'a>(&mut self, world: &'a mut World, input: &Input) -> Option<CharacterMotion<'a>> {
        let config = self.movement;
        let velocity = self.desired_velocity(input);
        let previous = world.position(self.actor)?;
        let motion = world.step(self.actor, velocity)?;
        self.horizontal = (motion.position - previous) * HZ;
        let above = self.height > 0.;
        let jumped = !above && input.pressed(Action::Jump);
        if jumped {
            self.vertical = config.jump_speed;
        }
        self.vertical -= config.gravity / HZ;
        self.height = (self.height + self.vertical / HZ).max(0.);
        if self.height == 0. {
            self.vertical = 0.;
        }
        let landed = above && self.height == 0.;
        let state = self.advance_animation(input);
        Some(CharacterMotion {
            position: motion.position + Vec3::Y * self.height,
            blocked_by: motion.blocked_by,
            entered: motion.entered,
            state,
            jumped,
            landed,
        })
    }
}

#[cfg(test)]
mod tests;
