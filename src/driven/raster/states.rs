//! A material slot can be read by many batches, each shadow layer, the
//! transmission capture and the command recorder. Resolve the fixed states
//! once, keeping the actual pipeline objects in Pipelines.
use super::{DrawState, HostView};

#[derive(Clone, Copy, Default, PartialEq)]
struct Context {
    less_equal_depth: bool,
    depth_only_layer: bool,
    indirect_only: bool,
}

#[derive(Clone, Copy, PartialEq)]
struct Inputs {
    options: u32,
    surface: u32,
    coverage: u8,
    masked: bool,
}

impl HostView {
    fn context(&self, direct_lights: bool, shadows: bool) -> Context {
        // The extra point stream is independent of LightBuffer. Native
        // App's studio model stays on its original default pipeline.
        Context {
            less_equal_depth: self.less_equal_depth,
            depth_only_layer: self.depth_only_layer,
            indirect_only: self.sky[3] > 0.
                && !direct_lights
                && self.dynamic_points.count[0] == 0
                && !shadows,
        }
    }

    fn inputs(&self, i: usize) -> Inputs {
        Inputs {
            options: self.options[i / 32][i % 32],
            surface: self.material_view[i / 32][i % 32],
            coverage: ((self.coverage[i / 8] >> ((i % 8) * 4)) & 15) as u8,
            masked: self.node_masks[i / 32] & (1 << (i % 32)) != 0,
        }
    }

    // Warmup and views without a host palette use the same resolution.
    pub(super) fn draw_state(&self, slot: u8, direct_lights: bool, shadows: bool) -> DrawState {
        self.inputs(usize::from(slot))
            .color(self.context(direct_lights, shadows))
    }

    pub(super) fn shadow_variant(&self, slot: usize) -> usize {
        self.inputs(slot).shadow()
    }
}

impl Inputs {
    fn color(self, context: Context) -> DrawState {
        let mut state = DrawState::from_options(self.options, context.less_equal_depth)
            .with_surface(self.surface);
        if context.indirect_only {
            state.0 |= DrawState::INDIRECT_ONLY;
        }
        if self.coverage & 1 != 0 {
            state.0 |= 256;
        }
        if self.coverage & 8 != 0 {
            state.0 |= 512;
        }
        if context.depth_only_layer && state.0 & 8 != 0 {
            state.0 |= 1024;
        }
        state
    }

    fn shadow(self) -> usize {
        let masked = self.options & 0xff0000 != 0 || self.surface & 8 != 0 || self.masked;
        // PCF renders the opposite face of a single-sided caster.
        let side = if self.options & 16 != 0 {
            1
        } else if self.options & 2 != 0 {
            2
        } else {
            0
        };
        side + 3 * usize::from(masked)
    }
}

struct Slot {
    inputs: Inputs,
    color: DrawState,
    shadow: u8,
}

#[derive(Default)]
pub(super) struct Table {
    context: Context,
    slots: Vec<Slot>,
}

impl Table {
    pub(super) fn sync(&mut self, view: &HostView, lights: bool, shadows: bool) -> usize {
        let context = view.context(lights, shadows);
        let mut changed = 0;
        self.slots.truncate(view.material_slots);
        for i in 0..view.material_slots {
            let inputs = view.inputs(i);
            if context == self.context && self.slots.get(i).is_some_and(|s| s.inputs == inputs) {
                continue;
            }
            let slot = Slot {
                inputs,
                color: inputs.color(context),
                shadow: inputs.shadow() as u8,
            };
            if i == self.slots.len() {
                self.slots.push(slot);
            } else {
                self.slots[i] = slot;
            }
            changed += 1;
        }
        self.context = context;
        changed
    }

    pub(super) fn color(&self, view: &HostView, slot: u8) -> DrawState {
        self.slots.get(usize::from(slot)).map_or_else(
            || view.inputs(usize::from(slot)).color(self.context),
            |s| s.color,
        )
    }

    pub(super) fn shadow(&self, view: &HostView, slot: usize) -> usize {
        self.slots
            .get(slot)
            .map_or_else(|| view.shadow_variant(slot), |s| usize::from(s.shadow))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(table: &mut Table, view: &HostView, lights: bool, shadows: bool, changed: usize) {
        assert_eq!(table.sync(view, lights, shadows), changed);
        for i in 0..=u8::MAX {
            assert_eq!(table.color(view, i), view.draw_state(i, lights, shadows));
            let slot = usize::from(i);
            assert_eq!(table.shadow(view, slot), view.shadow_variant(slot));
        }
    }

    #[test]
    fn reuse_across_batches_and_recompile_affected_slots_only() {
        let mut table = Table::default();
        let mut view = HostView {
            material_slots: 255,
            ..Default::default()
        };
        check(&mut table, &view, false, false, 255);
        check(&mut table, &view, false, false, 0);
        view.options[0][31] = 16 | 32;
        view.coverage[4] = 9;
        view.node_masks[7] = 1 << 30;
        check(&mut table, &view, false, false, 3);
        assert!(table.color(&view, 31).blended());
        assert_eq!(table.shadow(&view, 31), 1);
        assert_eq!(table.shadow(&view, 254), 3);
        view.material_view[1][0] = (1 << 24) | 8;
        check(&mut table, &view, false, false, 1);
        assert_eq!(table.shadow(&view, 32), 3);
        // Uniform-only changes must not rebuild pipeline selectors.
        view.clipping[0] = [0., 0., 1., 0.5];
        view.exposure = Some(1.);
        check(&mut table, &view, false, false, 0);
        let empty = HostView::default();
        check(&mut table, &empty, false, false, 0);
        assert!(!table.color(&empty, 31).blended());
        check(&mut table, &view, false, false, 255);
    }

    #[test]
    fn light_and_depth_transitions_invalidate_the_resolved_context() {
        let mut table = Table::default();
        let mut view = HostView {
            material_slots: 2,
            ..Default::default()
        };
        view.options[0][0] = 32 | (1 << 26);
        view.sky[3] = 1.;
        check(&mut table, &view, false, false, 2);
        let indirect = table.color(&view, 0);
        check(&mut table, &view, true, false, 2);
        assert_ne!(table.color(&view, 0), indirect);
        check(&mut table, &view, false, true, 0);
        view.dynamic_points.count[0] = 1;
        check(&mut table, &view, false, false, 0);
        view.dynamic_points.count[0] = 0;
        check(&mut table, &view, false, false, 2);
        assert_eq!(table.color(&view, 0), indirect);
        view.depth_only_layer = true;
        check(&mut table, &view, false, false, 2);
        assert_ne!(table.color(&view, 0), indirect);
        view.less_equal_depth = true;
        check(&mut table, &view, false, false, 2);
    }
}
