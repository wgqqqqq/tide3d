//! Resolve changed draw groups against the current Rust tree. The SDK tracks
//! references and tints. No JS matrix arrays are read or materialized here.
use super::render::State;
use crate::Host;
use crate::bridge_profile::Uploads as Func;
use rquickjs::{Exception, Object, TypedArray};
use std::{
    cell::RefCell,
    rc::{Rc, Weak},
};

struct Patch {
    id: u32,
    slot: u32,
    count: usize,
    range: std::ops::Range<usize>,
}

#[derive(Default)]
struct Streams {
    matrices: Vec<f32>,
    edits: Vec<(usize, [f32; 16])>,
    patches: Vec<Patch>,
    colors: Vec<f32>,
    draws: Vec<(u32, u32, usize, usize)>,
}

fn word(n: f64) -> Result<u32, &'static str> {
    if n == n as u32 as f64 {
        Ok(n as u32)
    } else {
        Err("Invalid instance field")
    }
}

impl Streams {
    // Check and resolve the entire packet before writing any GPU resources.
    fn prepare(
        &mut self,
        mut rows: &[f64],
        mut world: impl FnMut(u32) -> Option<[f64; 16]>,
    ) -> Result<bool, &'static str> {
        self.matrices.clear();
        self.patches.clear();
        self.edits.clear();
        self.colors.clear();
        self.draws.clear();
        while !rows.is_empty() {
            let Some((&[batch, slot, count], rest)) = rows.split_first_chunk::<3>() else {
                return Err("Incomplete instance header");
            };
            let (batch, slot) = (word(batch)?, word(slot)?);
            // Negative count identifies a fixed-layout matrix patch. Offsets
            // are ordered within the existing draw, IDs refer to this tree.
            if count < 0. {
                let n = word(-count)? as usize;
                let (&len, rest) = rest.split_first().ok_or("Missing matrix edit count")?;
                let len = word(len)? as usize;
                if slot >= tide3d::lighting::MAX_MATERIALS as u32
                    || len == 0
                    || len > n
                    || len > rest.len() / 2
                {
                    return Err("Invalid matrix edit count");
                }
                let first = self.edits.len();
                let (items, next) = rest.split_at(len * 2);
                let mut lower = 0;
                for &[offset, id] in items.as_chunks::<2>().0 {
                    let at = word(offset)? as usize;
                    if at < lower || at >= n {
                        return Err("Invalid matrix edit offset");
                    }
                    let Some(matrix) = world(word(id)?) else {
                        return Ok(false);
                    };
                    self.edits.push((at, matrix.map(|v| v as f32)));
                    lower = at + 1;
                }
                self.patches.push(Patch {
                    id: batch,
                    slot,
                    count: n,
                    range: first..self.edits.len(),
                });
                rows = next;
                continue;
            }
            let n = word(count)? as usize;
            if slot >= tide3d::lighting::MAX_MATERIALS as u32 || n == 0 || n > rest.len() / 4 {
                return Err("Invalid instance run");
            }
            let first = self.matrices.len() / 16;
            let (items, next) = rest.split_at(n * 4);
            for &[id, r, g, b] in items.as_chunks::<4>().0 {
                let Some(matrix) = world(word(id)?) else {
                    return Ok(false);
                };
                self.matrices.extend(matrix.map(|x| x as f32));
                self.colors.extend([r as f32, g as f32, b as f32]);
            }
            self.draws.push((batch, slot, first, first + n));
            rows = next;
        }
        Ok(true)
    }
}

pub(super) fn bind(
    api: &Object<'_>,
    tree: Rc<RefCell<State>>,
    host: Weak<RefCell<Host>>,
) -> rquickjs::Result<()> {
    let scratch = RefCell::new(Streams::default());
    api.set("matrixPatches", true)?;
    api.set(
        "syncInstances",
        Func::from(move |packet: TypedArray<f64>| {
            let err = |msg: &str| Exception::throw_message(packet.ctx(), msg);
            if packet.as_raw().is_none() {
                return Err(err("Detached instance packet"));
            }
            let state = tree
                .try_borrow()
                .map_err(|_| err("Reentrant instance update"))?;
            let s = &state.scanner;
            let mut streams = scratch
                .try_borrow_mut()
                .map_err(|_| err("Instance packet already in use"))?;
            if !streams
                .prepare(packet.as_ref(), |id| {
                    s.slot(id).and_then(|slot| s.world().world(slot).copied())
                })
                .map_err(err)?
            {
                return Ok::<_, rquickjs::Error>(None);
            }
            let host = host.upgrade().ok_or_else(|| err("Expired scene"))?;
            let mut host = host.try_borrow_mut().map_err(|_| err("Reentrant draw"))?;
            let mut written = 0;
            for &(id, slot, from, end) in &streams.draws {
                let bytes = host
                    .bridge
                    .sync(
                        id,
                        slot,
                        &[],
                        &streams.matrices[from * 16..end * 16],
                        &streams.colors[from * 3..end * 3],
                    )
                    .map_err(|e| err(&e))?;
                host.bytes += bytes;
                written += bytes;
            }
            for p in &streams.patches {
                let bytes = host
                    .bridge
                    .sync_matrix_edits(p.id, p.slot, p.count, &streams.edits[p.range.clone()])
                    .map_err(|e| err(&e))?;
                host.bytes += bytes;
                written += bytes;
            }
            Ok(Some(written))
        }),
    )
}

#[test]
fn resolve_multi_draw_and_reject_partial_or_outdated_runs() {
    let mut out = Streams::default();
    let world = |id: u32| (id < 10).then_some([id as f64; 16]);
    let two = [
        41., 3., 2., 2., 1., 0., 0., 6., 0., 1., 0., 42., 2., 1., 7., 0., 0., 1.,
    ];
    assert!(out.prepare(&two, world).unwrap());
    assert_eq!(out.draws, [(41, 3, 0, 2), (42, 2, 2, 3)]);
    assert_eq!(out.colors, [1., 0., 0., 0., 1., 0., 0., 0., 1.]);
    assert_eq!(out.matrices[32], 7.);
    assert!(!out.prepare(&[1., 0., 1., 10., 1., 1., 1.], world).unwrap());
    for bad in [
        &two[..4],
        &two[..17],
        &[1., 0., 0.],
        &[1., 0., 1., 2.5, 1., 1., 1.],
        &[0., 256., 1., 2., 1., 1., 1.],
    ] {
        assert!(out.prepare(bad, world).is_err());
    }
}

#[test]
fn decode_matrix_edits_alongside_replacements() {
    let mut out = Streams::default();
    let world = |id: u32| (id < 10).then_some([id as f64; 16]);
    let packet = [4., 1., -6., 2., 0., 7., 4., 3., 8., 0., 1., 2., 1., 0., 1.];
    assert!(out.prepare(&packet, world).unwrap());
    assert_eq!(out.draws, [(8, 0, 0, 1)]);
    assert_eq!(out.edits, [(0, [7.; 16]), (4, [3.; 16])]);
    assert_eq!(out.patches[0].range, 0..2);
    assert!(!out.prepare(&[4., 1., -5., 1., 4., 10.], world).unwrap());
    for bad in [
        &packet[..3],
        &packet[..7],
        &[1., 1., -2., 2., 1., 3., 1., 2.],
        &[1., 0., -4., 1., 4., 2.],
        &[1., 0., -4., 0.],
    ] {
        assert!(out.prepare(bad, world).is_err());
    }
}
