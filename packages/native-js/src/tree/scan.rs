//! The native host can visit the actual QuickJS object graph synchronously.
//! JS references live only for this call. All persistent state is Rust data.
use rquickjs::{Array, Atom, Exception, Function, Object, Result, Value};
use std::{cell::Cell, collections::HashMap};
use tide3d::transform_tree::{Transform, TransformTree};

#[derive(Default)]
pub(super) struct Scanner {
    tree: TransformTree,
    ids: Vec<Option<u32>>,
    slots: HashMap<u32, usize>,
    topology: u64,
    stamps: Vec<[u64; 2]>,
    ready: bool,
    previous: Vec<Transform>,
    edits: Vec<(usize, Transform)>,
    work: Vec<usize>,
    marks: Vec<u64>,
}

// Short edit lists are cheaper to sort directly. At higher occupancy
// deduplicate and emit slots in traversal order with one reusable bitset.
// Both paths preserve the tree's ordered-delta contract.
fn schedule(work: &mut Vec<usize>, marks: &mut Vec<u64>, slots: usize) -> bool {
    let words = slots.div_ceil(64);
    if work.len() < 32 || work.len() < words {
        if !work.is_sorted() {
            work.sort_unstable();
        }
        work.dedup();
        return false;
    }
    marks.resize(words, 0);
    for &i in work.iter() {
        marks[i / 64] |= 1u64 << (i % 64);
    }
    work.clear();
    for (i, word) in marks.iter_mut().enumerate() {
        while *word != 0 {
            work.push(64 * i + word.trailing_zeros() as usize);
            *word &= *word - 1;
        }
    }
    true
}

fn same(a: &Transform, b: &Transform) -> bool {
    a.parent == b.parent
        && a.translation.map(f64::to_bits) == b.translation.map(f64::to_bits)
        && a.scale.map(f64::to_bits) == b.scale.map(f64::to_bits)
        && a.quaternion.map(f64::to_bits) == b.quaternion.map(f64::to_bits)
}

// Retained arrays can have been edited directly, swapped, or updated by an
// intervening world query. Never replace them, even for a newly assigned slot.
fn restore(array: &Array<'_>, expected: &[f64; 16]) -> Result<usize> {
    let mut written = 0;
    for (i, &value) in expected.iter().enumerate() {
        if array.get::<Value>(i)?.as_number().map(f64::to_bits) != Some(value.to_bits()) {
            array.set(i, value)?;
            written += 1;
        }
    }
    Ok(written)
}

// A matrix still private to the native bundle can be reused until its first
// public read. A renderer, pass or second scene may have written it since our
// own last frame. Stamps belong to the thread hosting this QuickJS runtime.
thread_local! {
    static SERIAL: Cell<u64> = const { Cell::new(0) };
}

impl Scanner {
    pub(super) fn poses(&self) -> Option<&[Transform]> {
        self.ready.then_some(&self.previous)
    }

    pub(super) fn world(&self) -> &TransformTree {
        &self.tree
    }

    pub(super) fn topology(&self) -> Option<u64> {
        self.ready.then_some(self.topology)
    }

    pub(super) fn slot(&self, id: u32) -> Option<usize> {
        if !self.ready {
            return None;
        }
        self.slots.get(&id).copied().filter(|&s| s != usize::MAX)
    }

    // The SDK owns references to the original JS objects. The native owner
    // retains only topology, local TRS, matrix versions and numeric worklists.
    // Check the dirty inputs before committing. A stale or unsupported view
    // always asks the SDK for a full scan.
    pub(super) fn delta<'js>(
        &mut self,
        nodes: Array<'js>,
        dirty: Array<'js>,
        exposed: Array<'js>,
    ) -> Result<Option<Object<'js>>> {
        let ctx = nodes.ctx().clone();
        if !self.ready || nodes.len() != self.previous.len() {
            return Ok(None);
        }
        self.ready = false;
        self.edits.clear();
        self.work.clear();
        let n = self.previous.len();
        let atom = |name| Atom::from_str(ctx.clone(), name);
        let id = atom("id")?;
        let pos = atom("position")?;
        let quat = atom("quaternion")?;
        let scale = atom("scale")?;
        let (x, y, z) = (atom("x")?, atom("y")?, atom("z")?);
        let (qx, qy, qz, qw) = (atom("_x")?, atom("_y")?, atom("_z")?, atom("_w")?);
        let number = |obj: &Object<'js>, k: &Atom<'js>| {
            Ok::<_, rquickjs::Error>(
                obj.get::<_, Value>(k.clone())?
                    .as_number()
                    .unwrap_or(f64::NAN),
            )
        };
        let xyz = |v: &Object<'js>| {
            Ok::<_, rquickjs::Error>([number(v, &x)?, number(v, &y)?, number(v, &z)?])
        };
        for index in dirty.iter::<usize>() {
            let i = index?;
            if i >= n {
                return Ok(None);
            }
            self.work.push(i);
        }
        schedule(&mut self.work, &mut self.marks, n);
        for &i in &self.work {
            let node: Object = nodes.get(i)?;
            let q: Object = node.get(quat.clone())?;
            let pose = Transform {
                parent: self.previous[i].parent,
                translation: xyz(&node.get(pos.clone())?)?,
                scale: xyz(&node.get(scale.clone())?)?,
                quaternion: [
                    number(&q, &qx)?,
                    number(&q, &qy)?,
                    number(&q, &qz)?,
                    number(&q, &qw)?,
                ],
            };
            if !same(&pose, &self.previous[i]) {
                if !pose
                    .translation
                    .iter()
                    .chain(&pose.scale)
                    .chain(&pose.quaternion)
                    .all(|n| n.is_finite())
                {
                    return Ok(None);
                }
                self.edits.push((i, pose));
            }
        }
        for slot in exposed.iter::<usize>() {
            let slot = slot?;
            if slot >= n {
                return Ok(None);
            }
            self.work.push(slot);
        }
        self.tree
            .update(n, &self.edits)
            .map_err(|e| Exception::throw_message(&ctx, e))?;
        for &(i, pose) in &self.edits {
            self.previous[i] = pose;
            self.stamps[i][0] = 0;
        }
        // An ancestor edit leaves the descendant's local pose intact.
        // Reconcile still checks exposed arrays and invalidated JS stamps.
        for &i in self.tree.changed() {
            self.stamps[i][1] = 0;
            self.work.push(i);
        }
        let dense = schedule(&mut self.work, &mut self.marks, n);
        let matrices = MatrixAccess::new(&ctx)?;
        let needs = atom("matrixWorldNeedsUpdate")?;
        let local = atom("matrix")?;
        let world = atom("matrixWorld")?;
        let mut totals = Totals::default();
        for &i in &self.work {
            let node: Object = nodes.get(i)?;
            if self.ids[i].map(f64::from) != node.get::<_, Value>(id.clone())?.as_number() {
                return Ok(None);
            }
            let (Some(a), Some(b)) = (
                matrices.storage(&node.get(local.clone())?)?,
                matrices.storage(&node.get(world.clone())?)?,
            ) else {
                return Ok(None);
            };
            totals.reconcile(&self.tree, i, &mut self.stamps[i], [a, b], &matrices.stamp)?;
            if node.get::<_, Value>(needs.clone())?.as_bool() != Some(false) {
                node.set(needs.clone(), false)?;
            }
        }
        let out = Object::new(ctx)?;
        self.summarize(&out, totals, self.work.len())?;
        out.set(
            "schedule",
            if self.work.is_empty() {
                "idle"
            } else if dense {
                "bitset"
            } else {
                "sparse"
            },
        )?;
        self.ready = true;
        Ok(Some(out))
    }

    fn summarize(&self, out: &Object<'_>, totals: Totals, scanned: usize) -> Result<()> {
        out.set("nodes", self.previous.len())?;
        out.set("scanned", scanned)?;
        out.set("updates", self.tree.changed().len())?;
        out.set("visited", self.tree.visited())?;
        out.set("edits", self.edits.len())?;
        out.set("writes", totals.written)?;
        out.set("checks", totals.checks)
    }

    pub(super) fn scan<'js>(
        &mut self,
        scene: Object<'js>,
        ordinary: Value<'js>,
        compose: Value<'js>,
        validate: Function<'js>,
        skin: Option<Value<'js>>,
        retain: bool,
    ) -> Result<Option<Object<'js>>> {
        self.ready = false;
        let ctx = scene.ctx().clone();
        let atom = |name| Atom::from_str(ctx.clone(), name);
        let world_update = atom("updateMatrixWorld")?;
        let update = atom("updateMatrix")?;
        let auto = atom("matrixAutoUpdate")?;
        let auto_world = atom("matrixWorldAutoUpdate")?;
        let pivot = atom("pivot")?;
        let pos = atom("position")?;
        let quat = atom("quaternion")?;
        let scale = atom("scale")?;
        let children = atom("children")?;
        let parent = atom("parent")?;
        let length = atom("length")?;
        if !scene.get::<_, Value>(parent.clone())?.is_null() {
            return Ok(None);
        }
        let id = atom("id")?;
        let matrices = MatrixAccess::new(&ctx)?;
        let matrix = atom("matrix")?;
        let world = atom("matrixWorld")?;
        let needs = atom("matrixWorldNeedsUpdate")?;
        let (x, y, z) = (atom("x")?, atom("y")?, atom("z")?);
        let (qx, qy, qz, qw) = (atom("_x")?, atom("_y")?, atom("_z")?, atom("_w")?);
        let get = |obj: &Object<'js>, k: &Atom<'js>| obj.get::<_, Value>(k.clone());
        let number = |obj: &Object<'js>, k: &Atom<'js>| {
            Ok::<_, rquickjs::Error>(get(obj, k)?.as_number().unwrap_or(f64::NAN))
        };
        let xyz = |obj: &Object<'js>| {
            Ok::<_, rquickjs::Error>([number(obj, &x)?, number(obj, &y)?, number(obj, &z)?])
        };
        let mut pending = vec![(scene, None)];
        let mut ids = Vec::with_capacity(self.ids.len());
        let mut nodes = Vec::with_capacity(self.previous.len());
        let deferred = Array::new(ctx.clone())?;
        let mut count = 0;
        // The built-in skin path has the same TRS update as Object3D, plus a
        // bind inverse. Collect only these meshes for the SDK post-pass.
        let skins = Array::new(ctx.clone())?;
        let mut nskins = 0;
        self.edits.clear();
        while let Some((node, up)) = pending.pop() {
            let method = get(&node, &world_update)?;
            let is_skin = skin
                .as_ref()
                .is_some_and(|s| s.is_function() && *s == method);
            if (method != ordinary && !is_skin)
                || get(&node, &update)? != compose
                || get(&node, &auto)?.as_bool() != Some(true)
                || get(&node, &auto_world)?.as_bool() != Some(true)
                || !get(&node, &pivot)?.is_null()
            {
                if up.is_none() {
                    return Ok(None);
                }
                deferred.set(count, node)?;
                count += 1;
                continue;
            }
            if is_skin {
                skins.set(nskins, node.clone())?;
                nskins += 1;
            }
            let slot = nodes.len();
            ids.push(
                get(&node, &id)?
                    .as_number()
                    .filter(|n| *n == *n as u32 as f64)
                    .map(|n| n as u32),
            );
            let p: Object = node.get(pos.clone())?;
            let q: Object = node.get(quat.clone())?;
            let s: Object = node.get(scale.clone())?;
            let pose = Transform {
                parent: up,
                translation: xyz(&p)?,
                quaternion: [
                    number(&q, &qx)?,
                    number(&q, &qy)?,
                    number(&q, &qz)?,
                    number(&q, &qw)?,
                ],
                scale: xyz(&s)?,
            };
            if !self.previous.get(slot).is_some_and(|old| same(old, &pose)) {
                if !pose
                    .translation
                    .iter()
                    .chain(&pose.quaternion)
                    .chain(&pose.scale)
                    .all(|n| n.is_finite())
                {
                    return Ok(None);
                }
                self.edits.push((slot, pose));
            }
            let local = node.get::<_, Object>(matrix.clone())?;
            let global = node.get::<_, Object>(world.clone())?;
            let (Some(a), Some(b)) = (matrices.storage(&local)?, matrices.storage(&global)?) else {
                return Ok(None);
            };
            let list: Array = node.get(children.clone())?;
            let len = list.as_object().get::<_, u32>(length.clone())? as usize;
            for index in (0..len).rev() {
                let child: Object = list.get(index)?;
                if get(&child, &parent)?.as_object() != Some(&node) {
                    return Ok(None);
                }
                pending.push((child, Some(slot)));
            }
            nodes.push((node, a, b));
        }
        // User overrides can depend on traversal order. Validate all deferred
        // subtrees before writing a single matrix, or rerun the whole JS path.
        if (count > 0 || nskins > 0)
            && !validate.call::<_, bool>((deferred.clone(), skins.clone()))?
        {
            return Ok(None);
        }
        let n = nodes.len();
        self.tree
            .update(n, &self.edits)
            .map_err(|e| Exception::throw_message(&ctx, e))?;
        self.previous.resize(n, Transform::default());
        for &(slot, pose) in &self.edits {
            self.previous[slot] = pose;
        }
        if ids != self.ids {
            self.topology = self.topology.wrapping_add(1);
            self.ids = ids;
            self.slots.clear();
            for (slot, id) in self.ids.iter().enumerate() {
                if let Some(key) = id {
                    self.slots
                        .entry(*key)
                        .and_modify(|s| *s = usize::MAX)
                        .or_insert(slot);
                }
            }
        }
        self.stamps.resize(n, [0; 2]);
        for &slot in self.tree.changed() {
            self.stamps[slot] = [0; 2];
        }
        let mut totals = Totals::default();
        let slots = retain.then(|| Array::new(ctx.clone())).transpose()?;
        for (i, (node, local, world)) in nodes.into_iter().enumerate() {
            totals.reconcile(
                &self.tree,
                i,
                &mut self.stamps[i],
                [local, world],
                &matrices.stamp,
            )?;
            if let Some(list) = &slots {
                list.set(i, node.clone())?;
            }
            if get(&node, &needs)?.as_bool() != Some(false) {
                node.set(needs.clone(), false)?;
            }
        }
        let out = Object::new(ctx)?;
        self.summarize(&out, totals, n)?;
        out.set("skins", skins)?;
        if let Some(slots) = slots {
            out.set("slots", slots)?;
        }
        out.set("branches", deferred)?;
        self.ready = true;
        Ok(Some(out))
    }
}

struct MatrixAccess<'js> {
    private: Atom<'js>,
    stamp: Atom<'js>,
    elements: Atom<'js>,
}

type Storage<'js> = (Array<'js>, Option<u64>);

impl<'js> MatrixAccess<'js> {
    fn new(ctx: &rquickjs::Ctx<'js>) -> Result<Self> {
        Ok(Self {
            private: Atom::from_str(ctx.clone(), "__tideMatrixStorage")?,
            stamp: Atom::from_str(ctx.clone(), "__tideMatrixStamp")?,
            elements: Atom::from_str(ctx.clone(), "elements")?,
        })
    }
    fn storage(&self, m: &Object<'js>) -> Result<Option<Storage<'js>>> {
        if let Some(a) = m.get::<_, Value>(self.private.clone())?.into_array() {
            let serial = a
                .as_object()
                .get::<_, Value>(self.stamp.clone())?
                .as_number()
                .unwrap_or(0.) as u64;
            return Ok(Some((a, Some(serial))));
        }
        Ok(m.get::<_, Value>(self.elements.clone())?
            .into_array()
            .map(|a| (a, None)))
    }
}

#[derive(Default)]
struct Totals {
    written: usize,
    checks: usize,
}

impl Totals {
    fn reconcile<'js>(
        &mut self,
        tree: &TransformTree,
        i: usize,
        stamps: &mut [u64; 2],
        arrays: [Storage<'js>; 2],
        stamp: &Atom<'js>,
    ) -> Result<()> {
        for (j, (a, serial)) in arrays.into_iter().enumerate() {
            let tag = &mut stamps[j];
            if *tag != 0 && serial == Some(*tag) {
                continue;
            }
            let expected = if j == 0 { tree.local(i) } else { tree.world(i) };
            *tag = 0;
            self.checks += 16usize;
            self.written += restore(&a, expected.unwrap())?;
            if serial.is_some() {
                let next = SERIAL.with(|s| {
                    let n = s.get() + 1;
                    s.set(n);
                    n
                });
                a.as_object().set(stamp.clone(), next as f64)?;
                *tag = next;
            }
        }

        Ok(())
    }
}

#[test]
fn adaptive_worklists_are_ordered_unique_and_reusable() {
    let mut marks = Vec::new();
    for slots in [3usize, 64, 65, 1024, 13001, 12, 65536] {
        for size in [0usize, 5, 31, 32, 65, 128, 4096] {
            let mut work: Vec<_> = (0..size).map(|j| (j * 41 + 7) % slots).rev().collect();
            let mut expected = work.clone();
            expected.sort_unstable();
            expected.dedup();
            let dense = schedule(&mut work, &mut marks, slots);
            assert_eq!(dense, size >= 32 && size >= slots.div_ceil(64));
            assert_eq!(work, expected);
            assert!(marks.iter().all(|&v| v == 0));
        }
    }
}
