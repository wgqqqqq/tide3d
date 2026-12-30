//! Each scanner owns one ordinary draw list. Changes are replacements by
//! draw ordinal. An unchanged layout can execute with an empty input slice.
//! Resolve the entire list before touching GPU resources. No JS references
//! are captured by the native plan.
use super::{HostRef, render::State};
use rquickjs::{Exception, Object, TypedArray, function::Func};
use std::{cell::RefCell, rc::Rc};
use tide3d::render_world::{DrawGroup, MatrixEdit};

#[derive(Default)]
struct Batch {
    group: DrawGroup,
    id: u32,
    slot: u32,
    count: usize,
    pending: Option<usize>,
    range: std::ops::Range<usize>,
}

#[derive(Default)]
struct List {
    batches: Vec<Batch>,
    edits: Vec<MatrixEdit>,
    matrices: Vec<f32>,
    colors: Vec<f32>,
}

impl List {
    fn prepare(&mut self, count: usize, mut rows: &[f64]) -> Result<(), &'static str> {
        let bad = "Invalid native draw list";
        let word = |v: f64| (v == v as u32 as f64).then_some(v as u32).ok_or(bad);
        if count > self.batches.len() + rows.len() / 8 {
            return Err(bad);
        }
        self.batches.truncate(count);
        self.edits.clear();
        self.colors.clear();
        let mut next = 0;
        while let Some((&[index, id, slot, n], body)) = rows.split_first_chunk::<4>() {
            let i = word(index)? as usize;
            let n = word(n)? as usize;
            if i < next
                || i >= count
                || i > self.batches.len()
                || n == 0
                || n > body.len() / 4
                || word(slot)? as usize >= tide3d::lighting::MAX_MATERIALS
            {
                return Err(bad);
            }
            if i == self.batches.len() {
                self.batches.push(Batch::default());
            }
            let b = &mut self.batches[i];
            b.id = word(id)?;
            b.slot = word(slot)?;
            b.count = n;
            b.pending = Some(self.colors.len());
            let (items, rest) = body.split_at(n * 4);
            let entries = items.as_chunks::<4>().0;
            for &[entity, r, g, blue] in entries {
                word(entity)?;
                self.colors.extend([r as f32, g as f32, blue as f32]);
            }
            b.group.replace(entries.iter().map(|row| row[0] as u32));
            next = i + 1;
            rows = rest;
        }
        if !rows.is_empty() || self.batches.len() != count {
            return Err(bad);
        }
        Ok(())
    }

    fn resolve(&mut self, state: &State) -> bool {
        let s = &state.scanner;
        for b in &mut self.batches {
            let first = self.edits.len();
            if !b
                .group
                .update(&state.world, s.world(), |id| s.slot(id), &mut self.edits)
            {
                return false;
            }
            b.range = first..self.edits.len();
        }
        true
    }

    fn submit(&mut self, host: &mut crate::Host) -> Result<[usize; 4], String> {
        let (mut total, mut patched, mut skipped, mut instances) = (0, 0, 0, 0);
        for b in &mut self.batches {
            let edits = &self.edits[b.range.clone()];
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
            } else if edits.is_empty() {
                skipped += 1;
                continue;
            } else {
                patched += edits.len();
                host.bridge
                    .sync_matrix_edits(b.id, b.slot, b.count, edits)?
            };
            instances += b.count;
            total += bytes;
            host.bytes += bytes;
        }
        Ok([total, patched, skipped, instances])
    }
}

pub(super) fn bind(
    api: &Object<'_>,
    tree: Rc<RefCell<State>>,
    host: HostRef,
) -> rquickjs::Result<()> {
    let store = RefCell::new(List::default());
    api.set(
        "executeWorld",
        Func::from(move |count: u32, packet: TypedArray<f64>| {
            let error = |msg: &str| Exception::throw_message(packet.ctx(), msg);
            let mut list = store
                .try_borrow_mut()
                .map_err(|_| error("Reentrant world submission"))?;
            let mut submit = || -> rquickjs::Result<Option<Vec<usize>>> {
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
                Ok(Some(
                    list.submit(&mut host).map_err(|e| error(&e))?.to_vec(),
                ))
            };
            let result = submit();
            if !matches!(result, Ok(Some(_))) {
                list.batches.clear();
            }
            result
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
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
        list.prepare(2, &[]).unwrap();
        list.prepare(2, &b).unwrap();
        assert_eq!(list.colors.len(), 3);
        assert!(list.prepare(2, &[b, a].concat()).is_err());
        list.prepare(0, &[]).unwrap();
        assert!(list.batches.is_empty());
        assert!(list.prepare(1, &[]).is_err());
    }
}
