//! Each scanner owns one ordinary draw list. Changes are full layouts or tint patches by
//! draw ordinal. An unchanged layout can execute with an empty input slice.
//! Resolve the entire list before touching GPU resources. No JS references
//! are captured by the native plan.
use super::{HostRef, render::State};
use crate::bridge_profile::Draw as Func;
use rquickjs::{Exception, IntoJs, Object, TypedArray};
use std::{cell::RefCell, rc::Rc};
use tide3d::render_world::{DrawPlan, DrawResolution};

#[derive(Default)]
struct Batch {
    id: u32,
    slot: u32,
    count: usize,
    pending: Option<usize>,
    tint_patch: Option<(u32, std::ops::Range<usize>)>,
}

#[derive(Default)]
struct List {
    batches: Vec<Batch>,
    commands: Vec<usize>,
    plan: DrawPlan,
    resolution: DrawResolution,
    matrices: Vec<f32>,
    colors: Vec<f32>,
    tints: Vec<(Option<usize>, [f32; 3])>,
}

// Matrix changes come from the tree, slot and tint edits from the SDK.
// Both streams are sorted and unique. Consume their union once in the
// original draw order, without allocating or revisiting clean batches.
fn changed_commands<'a>(
    mut matrices: &'a [usize],
    mut commands: &'a [usize],
) -> impl Iterator<Item = usize> + 'a {
    std::iter::from_fn(move || {
        let draw = match (matrices.first(), commands.first()) {
            (Some(a), Some(b)) => *a.min(b),
            (Some(a), None) | (None, Some(a)) => *a,
            (None, None) => return None,
        };
        if matrices.first() == Some(&draw) {
            matrices = &matrices[1..];
        }
        if commands.first() == Some(&draw) {
            commands = &commands[1..];
        }
        Some(draw)
    })
}

impl List {
    fn prepare(&mut self, count: usize, mut rows: &[f64]) -> Result<(), &'static str> {
        let bad = "Invalid native draw list";
        let word = |v: f64| (v == v as u32 as f64).then_some(v as u32).ok_or(bad);
        if count > self.batches.len() + rows.len() / 8 {
            return Err(bad);
        }
        self.commands.clear();
        self.batches.truncate(count);
        self.plan.resize(count);
        self.colors.clear();
        self.tints.clear();
        let mut next = 0;
        while let Some((&[index, id, slot, n], body)) = rows.split_first_chunk::<4>() {
            let i = word(index)? as usize;
            let id = word(id)?;
            let slot = word(slot)?;
            let patch = n < 0.;
            let n = word(if patch { -n - 1. } else { n })? as usize;
            if i < next
                || i >= count
                || i > self.batches.len()
                || (!patch && n == 0)
                || n > body.len() / 4
                || slot as usize >= tide3d::lighting::MAX_MATERIALS
            {
                return Err(bad);
            }
            let (items, rest) = body.split_at(n * 4);
            let entries = items.as_chunks::<4>().0;
            self.commands.push(i);
            next = i + 1;
            rows = rest;
            if patch {
                let b = self.batches.get_mut(i).ok_or(bad)?;
                if b.id != id || n >= b.count || (n == 0 && b.slot == slot) {
                    return Err(bad);
                }
                let first = self.tints.len();
                let mut minimum = 0;
                for &[at, r, g, blue] in entries {
                    let rgb = [r as f32, g as f32, blue as f32];
                    if at == -1. && n == 1 {
                        self.tints.push((None, rgb));
                        continue;
                    }
                    let at = word(at)? as usize;
                    if at < minimum || at >= b.count {
                        return Err(bad);
                    }
                    minimum = at + 1;
                    self.tints.push((Some(at), rgb));
                }
                b.tint_patch = Some((b.slot, first..self.tints.len()));
                b.slot = slot;
                continue;
            }
            if i == self.batches.len() {
                self.batches.push(Batch::default());
            }
            let b = &mut self.batches[i];
            b.id = id;
            b.slot = slot;
            b.count = n;
            b.pending = Some(self.colors.len());
            for &[entity, r, g, blue] in entries {
                word(entity)?;
                self.colors.extend([r as f32, g as f32, blue as f32]);
            }
            self.plan
                .replace(i, entries.iter().map(|row| row[0] as u32));
        }
        if !rows.is_empty() || self.batches.len() != count {
            return Err(bad);
        }
        Ok(())
    }

    fn resolve(&mut self, state: &State) -> bool {
        let s = &state.scanner;
        let Some(generation) = s.topology() else {
            return false;
        };
        let Some(stats) = self
            .plan
            .update(&state.world, s.world(), generation, |id| s.slot(id))
        else {
            return false;
        };
        self.resolution = stats;
        true
    }

    fn submit(&mut self, host: &mut crate::Host) -> Result<[usize; 6], String> {
        let (mut total, mut patched, mut instances) = (0, 0, 0);
        let mut skipped = self.batches.len();
        for index in changed_commands(self.plan.changed_draws(), &self.commands) {
            skipped -= 1;
            let b = &mut self.batches[index];
            let edits = self.plan.edits(index);
            let bytes = if let Some(from) = b.pending.take() {
                self.matrices.clear();
                self.matrices.extend(edits.iter().flat_map(|(_, m)| *m));
                host.bridge.sync(
                    b.id,
                    b.slot,
                    &[],
                    &self.matrices,
                    &self.colors[from..from + b.count * 3],
                )?
            } else if let Some((previous, range)) = b.tint_patch.take() {
                patched += edits.len();
                host.bridge.sync_draw_edits(
                    b.id,
                    previous,
                    b.slot,
                    b.count,
                    edits,
                    &self.tints[range],
                )?
            } else {
                debug_assert!(!edits.is_empty());
                patched += edits.len();
                host.bridge
                    .sync_matrix_edits(b.id, b.slot, b.count, edits)?
            };
            instances += b.count;
            total += bytes;
            host.bytes += bytes;
        }
        Ok([
            total,
            patched,
            skipped,
            instances,
            self.resolution.resolved,
            self.resolution.indexed,
        ])
    }
}

pub(super) fn bind<'js>(
    api: &Object<'js>,
    tree: Rc<RefCell<State>>,
    host: HostRef,
) -> rquickjs::Result<()> {
    let store = RefCell::new(List::default());
    api.set(
        "executeWorld",
        Func::from(move |count: u32, packet: TypedArray<'js, f64>| {
            let error = |msg: &str| Exception::throw_message(packet.ctx(), msg);
            let mut list = store
                .try_borrow_mut()
                .map_err(|_| error("Reentrant world submission"))?;
            let mut submit = || -> rquickjs::Result<Option<[usize; 6]>> {
                if packet.as_raw().is_none() {
                    return Err(error("Detached draw list"));
                }
                list.prepare(count as usize, packet.as_ref())
                    .map_err(error)?;
                let state = tree
                    .try_borrow()
                    .map_err(|_| error("Reentrant tree update"))?;
                if !list.resolve(&state) {
                    return Ok(None);
                }
                let host = host.upgrade().ok_or_else(|| error("Expired scene"))?;
                let mut host = host.try_borrow_mut().map_err(|_| error("Reentrant draw"))?;
                Ok(Some(list.submit(&mut host).map_err(|e| error(&e))?))
            };
            let result = submit();
            if !matches!(result, Ok(Some(_))) {
                list.batches.clear();
                list.plan = DrawPlan::default();
            }
            // Convert the fixed counters directly to a JS array after
            // dropping the scanner and host borrows.
            let values = result?;
            values
                .as_ref()
                .map(|row| row.as_slice())
                .into_js(packet.ctx())
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_and_sdk_edits_merge_once_in_command_order() {
        let indices = |a: &[usize], b: &[usize]| changed_commands(a, b).collect::<Vec<_>>();
        assert!(indices(&[], &[]).is_empty());
        assert_eq!(indices(&[1, 3], &[]), [1, 3]);
        assert_eq!(indices(&[], &[0, 5]), [0, 5]);
        assert_eq!(
            indices(&[0, 2, 5, 7], &[1, 2, 4, 7, 8]),
            [0, 1, 2, 4, 5, 7, 8]
        );
    }

    #[test]
    fn sparse_tint_packets_validate_identity_order_bounds_and_slots() {
        let full = [
            0., 3., 5., 3., 10., 1., 0., 1., 11., 1., 0., 1., 12., 1., 0., 1.,
        ];
        let base = || {
            let mut list = List::default();
            list.prepare(1, &full).unwrap();
            list.batches[0].pending.take();
            list
        };
        let mut list = base();
        list.prepare(1, &[0., 3., 2., -2., 1., 0.1, 0.2, 0.3])
            .unwrap();
        assert_eq!(list.commands, [0]);
        assert_eq!(list.tints, [(Some(1), [0.1, 0.2, 0.3])]);
        assert!(list.colors.is_empty());
        let b = &mut list.batches[0];
        assert_eq!(b.tint_patch.take(), Some((5, 0..1)));
        assert_eq!((b.slot, b.count), (2, 3));
        list.prepare(1, &[0., 3., 7., -1.]).unwrap();
        assert_eq!(list.batches[0].tint_patch.take(), Some((2, 0..0)));
        assert!(list.tints.is_empty());
        list.prepare(1, &[0., 3., 7., -2., -1., 0., 0.5, 1.])
            .unwrap();
        assert_eq!(list.tints, [(None, [0., 0.5, 1.])]);
        for rows in [
            &[0., 3., 7., -3., -1., 0., 1., 0., 1., 0., 0., 0.][..],
            &[0., 8., 1., -1.][..],
            &[0., 3., 255., -1.],
            &[0., 3., 5., -1.],
            &[0., 3., 5., -1.5],
            &[0., 3., 5., -2., 1., 0., 1.],
            &[0., 3., 5., -2., 3., 1., 0., 1.],
            &[0., 3., 5., -3., 1., 0., 0., 0., 1., 0., 1., 0.],
            &[0., 3., 5., -3., 2., 0., 0., 0., 1., 0., 1., 0.],
        ] {
            assert!(base().prepare(1, rows).is_err());
        }
        assert!(
            List::default()
                .prepare(1, &[0., 3., 2., -2., 1., 1., 1., 1.])
                .is_err()
        );
    }

    #[test]
    fn packet_requires_complete_layout_and_ordered_replacements() {
        let mut list = List::default();
        let a = [0., 42., 1., 1., 5., 0., 1., 0.];
        let b = [1., 55., 3., 1., 6., 1., 1., 0.];
        for data in [
            &a[..3],
            &a[..7],
            &b[..],
            &[0., 1., 255., 1., 1., 0., 0., 0.],
            &[0., 2., 1., 1., 0.5, 1., 0., 0.],
        ] {
            assert!(List::default().prepare(1, data).is_err());
        }
        list.prepare(2, &[a, b].concat()).unwrap();
        assert_eq!(list.colors.len(), 6);
        assert_eq!(list.commands, [0, 1]);
        list.prepare(2, &[]).unwrap();
        assert!(list.commands.is_empty());
        list.prepare(2, &b).unwrap();
        assert_eq!(list.commands, [1]);
        assert_eq!(list.colors.len(), 3);
        assert!(list.prepare(2, &[b, a].concat()).is_err());
        list.prepare(0, &[]).unwrap();
        assert!(list.batches.is_empty());
        assert!(list.prepare(1, &[]).is_err());
    }
}
