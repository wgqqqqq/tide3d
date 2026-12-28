use crate::Vec3;
use std::collections::{BTreeMap, BTreeSet};

/// Actions are shared across keyboards, virtual controls and test replays.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Action {
    Left,
    Right,
    Forward,
    Back,
    Jump,
    Sprint,
    Interact,
    Custom(u16),
}

/// Physical codes supported by the built-in keyboard hosts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Key {
    KeyW,
    KeyA,
    KeyS,
    KeyD,
    KeyE,
    ArrowUp,
    ArrowLeft,
    ArrowDown,
    ArrowRight,
    ShiftLeft,
    ShiftRight,
    Space,
    Enter,
}

#[derive(Default)]
struct Edges {
    pressed: bool,
    released: bool,
    touch_only: bool,
}

#[derive(Default)]
struct State {
    manual: bool,
    touch: bool,
    held: bool,
    fixed: Edges,
    frame: Edges,
}

impl State {
    fn update(&mut self, key_active: bool) {
        let digital = self.manual || key_active;
        if digital {
            self.frame.touch_only = false;
            self.fixed.touch_only = false;
        }
        let active = digital || self.touch;
        if active == self.held {
            return;
        }
        self.held = active;
        for edges in [&mut self.fixed, &mut self.frame] {
            edges.pressed |= active;
            edges.released |= !active;
        }
    }
}

/// Action states with independent edge delivery to fixed simulation and display
/// callbacks. Multiple transitions of the same kind coalesce until consumed.
pub struct Input {
    bindings: BTreeMap<Key, Action>,
    keys: BTreeSet<Key>,
    states: BTreeMap<Action, State>,
    in_tick: bool,
}

impl Default for Input {
    fn default() -> Self {
        use Action::*;
        use Key::*;
        Self {
            bindings: BTreeMap::from([
                (KeyW, Forward),
                (ArrowUp, Forward),
                (KeyA, Left),
                (ArrowLeft, Left),
                (KeyS, Back),
                (ArrowDown, Back),
                (KeyD, Right),
                (ArrowRight, Right),
                (ShiftLeft, Sprint),
                (ShiftRight, Sprint),
                (Space, Jump),
                (KeyE, Interact),
                (Enter, Interact),
            ]),
            keys: BTreeSet::new(),
            states: BTreeMap::new(),
            in_tick: false,
        }
    }
}

impl Input {
    /// Reassign a key. Pressed keys immediately follow the new binding.
    pub fn bind(&mut self, key: Key, action: Action) {
        let old = self.bindings.insert(key, action);
        if self.keys.contains(&key) {
            if let Some(old) = old {
                self.refresh(old);
            }
            self.refresh(action);
        }
    }

    fn refresh(&mut self, action: Action) {
        let keyboard = self
            .keys
            .iter()
            .any(|key| self.bindings.get(key) == Some(&action));
        self.states.entry(action).or_default().update(keyboard);
    }

    /// Feed a physical input, with key repeats and aliases deduplicated.
    pub fn key(&mut self, key: Key, down: bool) {
        let changed = if down {
            self.keys.insert(key)
        } else {
            self.keys.remove(&key)
        };
        if changed && let Some(&action) = self.bindings.get(&key) {
            self.refresh(action);
        }
    }

    /// Virtual button state, combined with any held physical bindings.
    pub fn set(&mut self, action: Action, down: bool) {
        self.states.entry(action).or_default().manual = down;
        self.refresh(action);
    }

    // The built-in host owns a separate channel. Releasing the last contact
    // must not release a keyboard key or an application-defined virtual button.
    pub(crate) fn touch(&mut self, action: Action, down: bool, cancelled: bool) {
        let state = self.states.entry(action).or_default();
        if state.touch == down {
            return;
        }
        for edges in [&mut state.fixed, &mut state.frame] {
            // Do not erase an earlier tap or another input source when the OS
            // claims a gesture between two simulation ticks.
            if down {
                edges.touch_only = !edges.pressed && !state.held;
            } else if cancelled && edges.touch_only {
                edges.pressed = false;
            }
        }
        state.touch = down;
        self.refresh(action);
    }

    /// Release every device on blur or suspension and cancel pending presses.
    pub fn release_all(&mut self) {
        self.keys.clear();
        for state in self.states.values_mut() {
            state.manual = false;
            state.touch = false;
            state.update(false);
            state.fixed.pressed = false;
            state.frame.pressed = false;
        }
    }

    pub fn held(&self, action: Action) -> bool {
        self.states.get(&action).is_some_and(|s| s.held)
    }

    fn edges(&self, action: Action) -> Option<&Edges> {
        self.states
            .get(&action)
            .map(|s| if self.in_tick { &s.fixed } else { &s.frame })
    }

    pub fn pressed(&self, action: Action) -> bool {
        self.edges(action).is_some_and(|e| e.pressed)
    }
    pub fn released(&self, action: Action) -> bool {
        self.edges(action).is_some_and(|e| e.released)
    }

    pub fn axis(&self, negative: Action, positive: Action) -> f32 {
        f32::from(u8::from(self.held(positive))) - f32::from(u8::from(self.held(negative)))
    }

    /// Normalized XZ travel with forward along negative Z.
    pub fn direction(&self) -> Vec3 {
        use Action::*;
        Vec3::new(self.axis(Left, Right), 0., self.axis(Forward, Back)).normalize_or_zero()
    }

    /// Custom loops can mirror [crate::GameLoop] using these three boundaries.
    pub fn begin_tick(&mut self) {
        self.in_tick = true;
    }
    pub fn end_tick(&mut self) {
        for s in self.states.values_mut() {
            s.fixed = Edges::default();
        }
        self.in_tick = false;
    }
    pub fn end_frame(&mut self) {
        for s in self.states.values_mut() {
            s.frame = Edges::default();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aliases_and_touch_do_not_steal_releases() {
        let mut input = Input::default();
        input.key(Key::KeyW, true);
        input.end_frame();
        input.key(Key::ArrowUp, true);
        input.key(Key::KeyW, false);
        assert!(input.held(Action::Forward));
        assert!(!input.pressed(Action::Forward));
        assert!(!input.released(Action::Forward));
        input.set(Action::Forward, true);
        input.key(Key::ArrowUp, false);
        assert!(input.held(Action::Forward));
        input.set(Action::Forward, false);
        assert!(input.released(Action::Forward));
    }

    #[test]
    fn normalized_directions_rebinding_and_focus() {
        let mut input = Input::default();
        input.key(Key::KeyD, true);
        input.key(Key::KeyW, true);
        assert!((input.direction().length() - 1.).abs() < 1e-6);
        input.bind(Key::KeyW, Action::Custom(0));
        assert_eq!(input.direction(), Vec3::X);
        assert!(input.released(Action::Forward));
        input.release_all();
        input.begin_tick();
        assert!(!input.pressed(Action::Custom(0)));
        assert!(input.released(Action::Custom(0)));
        assert_eq!(input.direction(), Vec3::ZERO);
        input.end_tick();
        input.begin_tick();
        assert!(!input.released(Action::Right));
    }
}
