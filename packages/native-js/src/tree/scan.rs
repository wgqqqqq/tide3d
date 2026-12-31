//! The native host can visit the actual QuickJS object graph synchronously.
//! JS references live only for this call. All persistent state is Rust data.
use rquickjs::{Array, Atom, Exception, Function, Object, Result, Value};
use std::{cell::Cell, collections::HashMap, rc::Rc};
use tide3d::transform_tree::{Transform, TransformTree};
use tide3d_three::behavior;

#[derive(Default)]
pub(super) struct Scanner {
    tree: TransformTree,
    ids: Vec<Option<u32>>,
    immutable_id: Vec<bool>,
    slots: HashMap<u32, usize>,
    topology: u64,
    stamps: Vec<[u64; 2]>,
    pending: Vec<[Option<Rc<Deferred>>; 2]>,
    flushed: Rc<Cell<usize>>,
    ready: bool,
    previous: Vec<Transform>,
    // Traversal-ordered (slot, pose handle). A link never keeps its graph alive.
    // Each scanner compares its own last publication, so a second renderer or
    // several simulation steps between draws cannot consume another view's edits.
    links: Vec<(usize, u32)>,
    link_revisions: Vec<u64>,
    edits: Vec<(usize, Transform)>,
    work: Vec<usize>,
    marks: Vec<u64>,
    js_touched: Vec<u64>,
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
        let words = n.div_ceil(64);
        self.js_touched.resize(words, 0);
        self.js_touched.fill(0);
        for index in dirty.iter::<usize>() {
            let i = index?;
            if i >= n {
                return Ok(None);
            }
            self.js_touched[i / 64] |= 1u64 << (i % 64);
            self.work.push(i);
        }
        schedule(&mut self.work, &mut self.marks, n);
        let mut trs = None;
        // Both sources are in slot order. A public matrix update can touch a
        // linked slot too. Publish that matrix but never read its JS local TRS.
        let mut dirty_slots = self.work.iter().copied().peekable();
        let mut pose_changed = 0;
        let mut link_idx = 0;
        let resolved = behavior::with_poses(|poses| -> Result<bool> {
            loop {
                let next = dirty_slots.peek().copied().unwrap_or(n);
                if let Some(&(i, handle)) =
                    self.links.get(link_idx).filter(|&&(slot, _)| slot <= next)
                {
                    let slot_idx = link_idx;
                    link_idx += 1;
                    dirty_slots.next_if_eq(&i);
                    let Some((mut pose, rev)) = poses.get(handle) else {
                        return Ok(false);
                    };
                    if rev != self.link_revisions[slot_idx] {
                        self.link_revisions[slot_idx] = rev;
                        pose.parent = self.previous[i].parent;
                        if !same(&pose, &self.previous[i]) {
                            self.edits.push((i, pose));
                            pose_changed += 1;
                        }
                    }
                } else if let Some(i) = dirty_slots.next() {
                    let fields = match &trs {
                        Some(f) => f,
                        None => trs.insert(LocalFields::new(&ctx)?),
                    };
                    let node: Object = nodes.get(i)?;
                    let pose = fields.read(&node, self.previous[i].parent)?;
                    if !same(&pose, &self.previous[i]) {
                        if !finite(&pose) {
                            return Ok(false);
                        }
                        self.edits.push((i, pose));
                    }
                } else {
                    break;
                }
            }
            Ok(true)
        })?;
        if !resolved {
            return Ok(None);
        }
        for slot in exposed.iter::<usize>() {
            let slot = slot?;
            if slot >= n {
                return Ok(None);
            }
            self.js_touched[slot / 64] |= 1u64 << (slot % 64);
            self.work.push(slot);
        }
        self.tree
            .update_with_changes(n, &self.edits)
            .map_err(|e| Exception::throw_message(&ctx, e))?;
        for &(i, pose) in &self.edits {
            self.previous[i] = pose;
        }
        self.work.extend_from_slice(self.tree.changed());
        let dense = schedule(&mut self.work, &mut self.marks, n);
        let mut js_access: Option<(
            Atom<'js>,
            Atom<'js>,
            Atom<'js>,
            Atom<'js>,
            MatrixAccess<'js>,
        )> = None;
        let mut totals = Totals {
            // The tree compared these elements before replacing its matrices.
            checks: 16 * (self.edits.len() + self.tree.changed().len()),
            ..Default::default()
        };
        for &i in &self.work {
            let changes = self.tree.matrix_changes(i).unwrap();
            let pending = &mut self.pending[i];
            // A node with a non-writable, non-configurable id, no JS-side
            // dirty/exposed touch, and both matrices already deferred can
            // coalesce completely in Rust with zero QuickJS API calls.
            if self.immutable_id[i]
                && (self.js_touched[i / 64] & (1u64 << (i % 64))) == 0
                && let [Some(local_cell), Some(world_cell)] = pending
                && local_cell.is_active()
                && world_cell.is_active()
            {
                local_cell.merge(self.tree.local(i).unwrap(), changes.local);
                world_cell.merge(self.tree.world(i).unwrap(), changes.world);
                totals.deferred +=
                    (changes.local.count_ones() + changes.world.count_ones()) as usize;
                continue;
            }
            let (id, needs, local, world, matrices) = match &js_access {
                Some(a) => a,
                None => js_access.insert((
                    Atom::from_str(ctx.clone(), "id")?,
                    Atom::from_str(ctx.clone(), "matrixWorldNeedsUpdate")?,
                    Atom::from_str(ctx.clone(), "matrix")?,
                    Atom::from_str(ctx.clone(), "matrixWorld")?,
                    MatrixAccess::new(&ctx)?,
                )),
            };
            let node: Object = nodes.get(i)?;
            if self.ids[i].map(f64::from) != node.get::<_, Value>(id.clone())?.as_number() {
                return Ok(None);
            }
            let tags = &mut self.stamps[i];
            for (j, (key, expected, mask)) in [
                (local, self.tree.local(i).unwrap(), changes.local),
                (world, self.tree.world(i).unwrap(), changes.world),
            ]
            .into_iter()
            .enumerate()
            {
                // A pending cell belongs to this private Array until any
                // consumer reads or replaces it. Coalesce unobserved frames
                // entirely in Rust, even if the dirty element set changes.
                if let Some(cell) = &pending[j]
                    && cell.merge(expected, mask)
                {
                    totals.deferred += mask.count_ones() as usize;
                    continue;
                }
                pending[j] = None;
                // Public writes can run arbitrary setters. Reacquire the
                // world storage after reconciling the local matrix.
                let Some(storage) = matrices.storage(&node.get(key.clone())?)? else {
                    return Ok(None);
                };
                if mask != 0
                    && tags[j] != 0
                    && storage.1 == Some(tags[j])
                    && let Some(cell) = Deferred::install(
                        &storage.0,
                        &matrices.pull,
                        &self.flushed,
                        expected,
                        mask,
                    )?
                {
                    pending[j] = Some(cell);
                    totals.deferred += mask.count_ones() as usize;
                    tags[j] = next_serial(&storage.0, &matrices.stamp)?;
                } else {
                    totals.reconcile(expected, mask, &mut tags[j], storage, &matrices.stamp)?;
                }
            }
            if node.get::<_, Value>(needs.clone())?.as_bool() != Some(false) {
                node.set(needs.clone(), false)?;
            }
        }
        let out = Object::new(ctx)?;
        self.summarize(&out, totals, self.work.len(), pose_changed)?;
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

    fn summarize(
        &self,
        out: &Object<'_>,
        totals: Totals,
        scanned: usize,
        pose_changed: usize,
    ) -> Result<()> {
        if !self.links.is_empty() {
            out.set("poseResolved", self.links.len())?;
            out.set("poseChanged", pose_changed)?;
        }
        out.set("nodes", self.previous.len())?;
        out.set("scanned", scanned)?;
        out.set("updates", self.tree.changed().len())?;
        out.set("visited", self.tree.visited())?;
        out.set("edits", self.edits.len())?;
        out.set("writes", totals.written)?;
        out.set("deferred", totals.deferred)?;
        out.set("flushed", self.flushed.take())?;
        out.set("reads", totals.reads)?;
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
        // A rejected delta or throwing setter may leave the tree ahead of
        // *any* JS array, including rows not yet visited at the point of
        // failure. No element mask can bridge that missed publication.
        if !self.ready {
            self.stamps.clear();
        }
        self.ready = false;
        let ctx = scene.ctx().clone();
        let atom = |name| Atom::from_str(ctx.clone(), name);
        let world_update = atom("updateMatrixWorld")?;
        let update = atom("updateMatrix")?;
        let auto = atom("matrixAutoUpdate")?;
        let auto_world = atom("matrixWorldAutoUpdate")?;
        let pivot = atom("pivot")?;
        let trs = LocalFields::new(&ctx)?;
        let link = atom("__tidePose")?;
        let children = atom("children")?;
        let parent = atom("parent")?;
        let length = atom("length")?;
        if !scene.get::<_, Value>(parent.clone())?.is_null() {
            return Ok(None);
        }
        let id = atom("id")?;
        let object_ctor: Object = ctx.globals().get("Object")?;
        let get_descriptor: Function = object_ctor.get("getOwnPropertyDescriptor")?;
        let writable_atom = atom("writable")?;
        let configurable_atom = atom("configurable")?;
        let matrices = MatrixAccess::new(&ctx)?;
        let matrix = atom("matrix")?;
        let world = atom("matrixWorld")?;
        let needs = atom("matrixWorldNeedsUpdate")?;
        let get = |obj: &Object<'js>, k: &Atom<'js>| obj.get::<_, Value>(k.clone());
        self.links.clear();
        self.link_revisions.clear();
        let mut pose_changed = 0;
        let mut pending = vec![(scene, None)];
        let mut ids = Vec::with_capacity(self.ids.len());
        let mut immutable_id = Vec::with_capacity(self.ids.len());
        let mut nodes = Vec::with_capacity(self.previous.len());
        let deferred = Array::new(ctx.clone())?;
        let mut count = 0;
        // The built-in skin path has the same TRS update as Object3D, plus a
        // bind inverse. Collect only these meshes for the SDK post-pass.
        let skins = Array::new(ctx.clone())?;
        let mut nskins = 0;
        self.edits.clear();
        let scanned = behavior::with_poses(|poses| -> Result<bool> {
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
                        return Ok(false);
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
                let node_id = get(&node, &id)?
                    .as_number()
                    .filter(|n| *n == *n as u32 as f64)
                    .map(|n| n as u32);
                ids.push(node_id);
                let locked = if node_id.is_some() {
                    let desc: Value = get_descriptor.call((node.clone(), "id"))?;
                    desc.into_object().is_some_and(|d| {
                        d.get::<_, Value>(writable_atom.clone())
                            .ok()
                            .and_then(|v| v.as_bool())
                            == Some(false)
                            && d.get::<_, Value>(configurable_atom.clone())
                                .ok()
                                .and_then(|v| v.as_bool())
                                == Some(false)
                    })
                } else {
                    false
                };
                immutable_id.push(locked);
                // Attach/detach invalidates the SDK's owner, so every traversal
                // (including a reparent with unchanged ids) rebinds by slot.
                let handle = get(&node, &link)?.as_number();
                let pose = if let Some(key) = handle {
                    let id = key as u32;
                    if id == 0 || key != id as f64 {
                        return Ok(false);
                    }
                    let Some((mut pose, rev)) = poses.get(id) else {
                        return Ok(false);
                    };
                    self.links.push((slot, id));
                    self.link_revisions.push(rev);
                    pose.parent = up;
                    pose
                } else {
                    trs.read(&node, up)?
                };
                if !self.previous.get(slot).is_some_and(|old| same(old, &pose)) {
                    if !finite(&pose) {
                        return Ok(false);
                    }
                    self.edits.push((slot, pose));
                    pose_changed += usize::from(handle.is_some());
                }
                let local = node.get::<_, Object>(matrix.clone())?;
                let global = node.get::<_, Object>(world.clone())?;
                let (Some(a), Some(b)) = (matrices.storage(&local)?, matrices.storage(&global)?)
                else {
                    return Ok(false);
                };
                let list: Array = node.get(children.clone())?;
                let len = list.as_object().get::<_, u32>(length.clone())? as usize;
                for index in (0..len).rev() {
                    let child: Object = list.get(index)?;
                    if get(&child, &parent)?.as_object() != Some(&node) {
                        return Ok(false);
                    }
                    pending.push((child, Some(slot)));
                }
                nodes.push((node, a, b));
            }
            Ok(true)
        })?;
        if !scanned {
            return Ok(None);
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
        self.immutable_id = immutable_id;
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
        // A full capture has read every surviving matrix. Removed matrices
        // retain their own last snapshot through the host callback alone.
        self.pending.clear();
        self.pending.resize_with(n, Default::default);
        self.stamps.resize(n, [0; 2]);
        for &slot in self.tree.changed() {
            self.stamps[slot] = [0; 2];
        }
        let mut totals = Totals::default();
        let slots = retain.then(|| Array::new(ctx.clone())).transpose()?;
        // Public array callbacks can change the storage or serial of any
        // later matrix after preflight. Reacquire from that point onward.
        let mut refresh = false;
        for (i, (node, mut local, mut global)) in nodes.into_iter().enumerate() {
            if refresh {
                let Some(current) = matrices.storage(&node.get(matrix.clone())?)? else {
                    return Ok(None);
                };
                local = current;
            }
            refresh |= local.1.is_none();
            let tags = &mut self.stamps[i];
            // A full scan already revoked both tags for recomputed nodes.
            totals.reconcile(
                self.tree.local(i).unwrap(),
                0,
                &mut tags[0],
                local,
                &matrices.stamp,
            )?;
            if refresh {
                let Some(current) = matrices.storage(&node.get(world.clone())?)? else {
                    return Ok(None);
                };
                global = current;
            }
            refresh |= global.1.is_none();
            totals.reconcile(
                self.tree.world(i).unwrap(),
                0,
                &mut tags[1],
                global,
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
        self.summarize(&out, totals, n, pose_changed)?;
        out.set("skins", skins)?;
        if let Some(slots) = slots {
            out.set("slots", slots)?;
        }
        out.set("branches", deferred)?;
        self.ready = true;
        Ok(Some(out))
    }
}

fn finite(pose: &Transform) -> bool {
    pose.translation
        .iter()
        .chain(&pose.quaternion)
        .chain(&pose.scale)
        .all(|n| n.is_finite())
}

// A graph-owned pose bypasses every public component accessor, even on the
// first draw. Ordinary objects retain the same numeric validation in both paths.
struct LocalFields<'js> {
    position: Atom<'js>,
    rotation: Atom<'js>,
    scale: Atom<'js>,
    xyz: [Atom<'js>; 3],
    xyzw: [Atom<'js>; 4],
}

impl<'js> LocalFields<'js> {
    fn new(ctx: &rquickjs::Ctx<'js>) -> Result<Self> {
        let atom = |name| Atom::from_str(ctx.clone(), name);
        Ok(Self {
            position: atom("position")?,
            rotation: atom("quaternion")?,
            scale: atom("scale")?,
            xyz: [atom("x")?, atom("y")?, atom("z")?],
            xyzw: [atom("_x")?, atom("_y")?, atom("_z")?, atom("_w")?],
        })
    }

    fn read(&self, node: &Object<'js>, parent: Option<usize>) -> Result<Transform> {
        let number = |obj: &Object<'js>, key: &Atom<'js>| {
            Ok::<_, rquickjs::Error>(
                obj.get::<_, Value>(key.clone())?
                    .as_number()
                    .unwrap_or(f64::NAN),
            )
        };
        let [x, y, z] = &self.xyz;
        let vector = |v: &Object<'js>| {
            Ok::<_, rquickjs::Error>([number(v, x)?, number(v, y)?, number(v, z)?])
        };
        let [qx, qy, qz, qw] = &self.xyzw;
        let q: Object = node.get(self.rotation.clone())?;
        Ok(Transform {
            parent,
            translation: vector(&node.get(self.position.clone())?)?,
            scale: vector(&node.get(self.scale.clone())?)?,
            quaternion: [
                number(&q, qx)?,
                number(&q, qy)?,
                number(&q, qz)?,
                number(&q, qw)?,
            ],
        })
    }
}

struct MatrixAccess<'js> {
    private: Atom<'js>,
    stamp: Atom<'js>,
    pull: Atom<'js>,
    elements: Atom<'js>,
}

type Storage<'js> = (Array<'js>, Option<u64>);

impl<'js> MatrixAccess<'js> {
    fn new(ctx: &rquickjs::Ctx<'js>) -> Result<Self> {
        Ok(Self {
            private: Atom::from_str(ctx.clone(), "__tideMatrixStorage")?,
            stamp: Atom::from_str(ctx.clone(), "__tideMatrixStamp")?,
            pull: Atom::from_str(ctx.clone(), "__tidePull")?,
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

fn next_serial<'js>(array: &Array<'js>, stamp: &Atom<'js>) -> Result<u64> {
    let next = SERIAL.with(|s| {
        let n = s.get() + 1;
        s.set(n);
        n
    });
    array.as_object().set(stamp.clone(), next as f64)?;
    Ok(next)
}

// The Array owns its pending values, never a JS object, scanner or tree index.
// A held Matrix4 therefore remains readable after detachment and slot reuse.
// Reading from a matrix setter must also work while the scanner is borrowed.
struct Deferred {
    values: Cell<[f64; 16]>,
    mask: Cell<u16>,
}

impl Deferred {
    fn is_active(&self) -> bool {
        self.mask.get() != 0
    }

    fn merge(&self, values: &[f64; 16], mask: u16) -> bool {
        let before = self.mask.get();
        if before == 0 {
            return false;
        }
        if mask != 0 {
            self.values.set(*values);
            self.mask.set(before | mask);
        }
        true
    }

    fn install<'js>(
        array: &Array<'js>,
        pull: &Atom<'js>,
        flushed: &Rc<Cell<usize>>,
        values: &[f64; 16],
        mask: u16,
    ) -> Result<Option<Rc<Self>>> {
        // null opts into a first deferral. Ordinary arrays have no such
        // field, and a consumed array uses false to stay on the eager path.
        if !array.as_object().get::<_, Value>(pull.clone())?.is_null() {
            return Ok(None);
        }
        let cell = Rc::new(Self {
            values: Cell::new(*values),
            mask: Cell::new(mask),
        });
        let copy = cell.clone();
        let flushed = flushed.clone();
        let callback = crate::bridge_profile::Tree::function(
            array.ctx().clone(),
            move |target: Array<'js>| -> Result<()> {
                let values = copy.values.get();
                let mut mask = copy.mask.get();
                let count = mask.count_ones() as usize;
                while mask != 0 {
                    let i = mask.trailing_zeros() as usize;
                    target.set(i, values[i])?;
                    mask &= mask - 1;
                }
                copy.mask.set(0);
                flushed.set(flushed.get() + count);
                Ok(())
            },
        )?;
        array.as_object().set(pull.clone(), callback)?;
        Ok(Some(cell))
    }
}

#[derive(Default)]
struct Totals {
    written: usize,
    deferred: usize,
    reads: usize,
    checks: usize,
}

impl Totals {
    fn reconcile<'js>(
        &mut self,
        expected: &[f64; 16],
        mut mask: u16,
        tag: &mut u64,
        (a, serial): Storage<'js>,
        stamp: &Atom<'js>,
    ) -> Result<()> {
        let retained = *tag != 0 && serial == Some(*tag);
        if retained && mask == 0 {
            return Ok(());
        }
        *tag = 0;
        if retained {
            // Only private storage with this exact serial is a known
            // copy of the previous matrix. Public reads permanently
            // revoke that guarantee, as do explicit writes and rebinds.
            while mask != 0 {
                let index = mask.trailing_zeros() as usize;
                a.set(index, expected[index])?;
                self.written += 1;
                mask &= mask - 1;
            }
        } else {
            self.checks += 16;
            self.reads += 16;
            self.written += restore(&a, expected)?;
        }
        if serial.is_some() {
            *tag = next_serial(&a, stamp)?;
        }
        Ok(())
    }
}

#[test]
fn private_masks_skip_element_reads_and_recover_after_a_partial_publication() {
    let runtime = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&runtime).unwrap();
    context.with(|ctx| {
        super::bind(&ctx.globals()).unwrap();
        let result: String = ctx
            .eval(
                r#"
            const tree = createTransformTree(), ordinary = () => {}, compose = () => {};
            let reads = 0;
            const matrix = () => ({ __tideMatrixStorage: new Proxy([], {
                get(a, key) {
                    if (/^\d+$/.test(key)) reads++;
                    return a[key];
                }
            }) });
            const node = (id, parent) => ({
                id, parent, children: [], pivot: null,
                updateMatrixWorld: ordinary, updateMatrix: compose,
                matrixAutoUpdate: true, matrixWorldAutoUpdate: true,
                position: {x:0,y:0,z:0}, scale: {x:1,y:1,z:1},
                quaternion: {_x:0,_y:0,_z:0,_w:1},
                matrix: matrix(), matrixWorld: matrix()
            });
            const a = node(1, null), b = node(2, a), c = node(3, b);
            a.children.push(b);
            b.children.push(c);
            const scan = () => tree.scan(a, ordinary, compose, () => true, null, true);
            const { slots } = scan();
            const out = [];
            const delta = (dirty, exposed = []) => {
                reads = 0;
                const s = tree.delta(slots, dirty, exposed);
                out.push([s.checks, s.reads, reads, s.writes]);
            };
            a.position.x = 2;
            delta([0]);
            const child = c.matrixWorld.__tideMatrixStorage;
            const serial = child.__tideMatrixStamp;
            a.position.x = 4;
            b.position.x = -2;
            delta([1, 0]);
            out.push(child.__tideMatrixStamp === serial && child[12] === 2);
            // Explicit Matrix4 writes revoke the private serial. A second
            // renderer can also publish a different serial in the meantime.
            child.__tideMatrixStamp = 0;
            child[1] = 42;
            c.position.x = 1;
            delta([2]);
            child.__tideMatrixStamp = serial;
            child[2] = 42;
            delta([], [2]);
            out.push(child[1] === 0 && child[2] === 0 && child[12] === 3);
            // An exposed array must keep its identity, even when an earlier
            // write throws and the last row never reaches reconciliation.
            const exposed = b.matrixWorld.elements = b.matrixWorld.__tideMatrixStorage;
            b.matrixWorld.__tideMatrixStorage = null;
            b.position.y = 2;
            exposed[0] = 4;
            delta([1], [1]);
            Object.defineProperty(exposed, 12, {
                configurable: true, get(){ return 2 }, set(){ throw Error('fail'); }
            });
            a.position.x = 9;
            let caught = false;
            try { tree.delta(slots, [0], [1]); } catch (e) { caught = e.message === 'fail'; }
            delete exposed[12];
            const repaired = scan();
            out.push(caught, repaired.reads, exposed === b.matrixWorld.elements,
                exposed[0] === 1 && exposed[12] === 7 && child[12] === 8);
            // The public local setter mimics a Matrix4.copy into a still
            // private world matrix during publication of a translation.
            const local = c.matrix.elements = c.matrix.__tideMatrixStorage;
            c.matrix.__tideMatrixStorage = null;
            let x = local[12];
            Object.defineProperty(local, 12, {
                get(){ return x },
                set(v){ x = v; child.__tideMatrixStamp = 0; child[0] = 2; }
            });
            c.position.x = 4;
            delta([2], [2]);
            out.push(child[0] === 1 && child[12] === 11);
            // A setter on an earlier node can invalidate a later
            // preflighted matrix with no transform edits of its own.
            Object.defineProperty(exposed, 0, {
                get(){ return 42 },
                set(v){ child.__tideMatrixStamp = 0; child[0] = 3; }
            });
            scan();
            out.push(child[0] === 1);
            JSON.stringify(out)
        "#,
            )
            .unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&result).unwrap(),
            serde_json::json!([
                [64, 0, 0, 4],
                [80, 0, 0, 3],
                true,
                [48, 16, 16, 3],
                [16, 16, 16, 1],
                true,
                [64, 16, 16, 4],
                true,
                96,
                true,
                true,
                [64, 32, 32, 3],
                true,
                true
            ])
        );
    });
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

#[test]
fn graph_links_drive_retained_render_world_without_public_trs_reads() {
    let runtime = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&runtime).unwrap();
    context.with(|ctx| {
        super::bind(&ctx.globals()).unwrap();
        crate::simulation::bind_renderer(&ctx.globals(), Default::default()).unwrap();
        let result: String = ctx
            .eval(
                r#"
            const graph = createSimulation().createBehaviorGraph(
                new Float64Array([1,0, 1,0,0]), new Uint32Array([0]));
            const [id] = graph.configurePoses(new Float64Array([
                0,0,0, 0,0,0, 1,1,1, 0,0,0,1, 0,-1,-1, -1,-1,-1, -1,-1,-1
            ]));
            const step = time => graph.update(time, new Float64Array());
            const ordinary = () => {}, compose = () => {};
            function node(id, parent) {
                const n = {
                    id, parent, children: [], pivot: null,
                    updateMatrixWorld: ordinary, updateMatrix: compose,
                    matrixAutoUpdate: true, matrixWorldAutoUpdate: true,
                    position: {x:0,y:0,z:0}, scale: {x:1,y:1,z:1},
                    quaternion: {_x:0,_y:0,_z:0,_w:1},
                    matrix: {elements: []}, matrixWorld: {elements: []},
                };
                if (parent) parent.children.push(n);
                return n;
            }
            const root = node(1, null), driven = node(2, root), child = node(3, driven);
            driven.__tidePose = id;
            const fields = ['position', 'quaternion', 'scale'];
            const original = fields.map(key => driven[key]);
            for (const key of fields) Object.defineProperty(driven, key, {
                configurable:true, get() { throw Error('Unexpected JS TRS read'); }
            });
            const tree = createTransformTree(), second = createTransformTree();
            const scan = tree => tree.scan(root, ordinary, compose, () => true, null, true);
            const first = scan(tree), other = scan(second);
            const out = [[first.poseResolved, first.poseChanged]];
            const delta = (dirty = [], exposed = []) => tree.delta(first.slots, dirty, exposed);
            const planes = new Float64Array(24);
            planes.set([-1,0,0,1]);
            const cull = (rows = []) => tree.cull(planes, 1, new Float64Array(rows)).mask[0];
            out.push(cull([0,3,0,0,0,0.5,0]));
            // Two steps before a render. No JS dirties, including on a second scanner.
            step(2); step(4);
            const moved = delta();
            const mirror = second.delta(other.slots, [], []);
            out.push([moved.poseChanged, moved.edits, moved.updates,
                      mirror.poseChanged, child.matrixWorld.elements[12], cull()]);
            const idle = delta();
            out.push([idle.poseResolved, idle.poseChanged, idle.scanned, idle.writes]);
            // Dirty JS slots straddle the driven node. It can itself be touched
            // by a matrix query. A retained public local array also needs repair.
            root.position.x = -3;
            child.position.x = 1;
            step(1);
            const mixed = delta([2,0,1,1]);
            const local = driven.matrix.elements;
            local[12] = 91;
            const fixed = delta([], [1]);
            out.push([mixed.edits, mixed.poseChanged, child.matrixWorld.elements[12],
                      cull(), local[12], fixed.writes, fixed.poseChanged]);
            // Swap the parent and child, then drive the new leaf slot.
            root.children = [child]; child.parent = root;
            child.children = [driven]; driven.parent = child; driven.children = [];
            const swapped = scan(tree);
            step(9);
            const leaf = tree.delta(swapped.slots, [], []);
            out.push([leaf.poseChanged, leaf.updates, driven.matrixWorld.elements[12]]);
            // A dead graph can never be used by an old scanner. Releasing JS
            // ownership and rescanning the same topology restores normal edits.
            graph.free();
            out.push(!tree.delta(swapped.slots, [], []) && !scan(tree));
            delete driven.__tidePose;
            fields.forEach((key, i) => Object.defineProperty(driven, key, {value:original[i]}));
            const normal = scan(tree);
            driven.position.x = 3;
            const changed = tree.delta(normal.slots, [2], []);
            out.push([changed.edits, changed.poseResolved ?? 0, driven.matrixWorld.elements[12]]);
            JSON.stringify(out)
        "#,
            )
            .unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&result).unwrap(),
            serde_json::json!([
                [1, 1],
                1,
                [1, 1, 2, 1, 4, 2],
                [1, 0, 0, 0],
                [3, 1, -1, 1, 1, 1, 0],
                [1, 1, 7],
                true,
                [1, 0, 1]
            ])
        );
    });
}

#[test]
fn deferred_pose_nodes_with_immutable_id_coalesce_without_quickjs_property_reads() {
    let runtime = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&runtime).unwrap();
    context.with(|ctx| {
        super::bind(&ctx.globals()).unwrap();
        crate::simulation::bind_renderer(&ctx.globals(), Default::default()).unwrap();
        let result: String = ctx
            .eval(
                r#"
            const graph = createSimulation().createBehaviorGraph(
                new Float64Array([1,0, 1,0,0]), new Uint32Array([0]));
            const [poseId] = graph.configurePoses(new Float64Array([
                0,0,0, 0,0,0, 1,1,1, 0,0,0,1, 0,-1,-1, -1,-1,-1, -1,-1,-1
            ]));
            const ordinary = () => {}, compose = () => {};
            const privateMatrix = () => {
                const storage = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
                storage.__tidePull = null;
                return { __tideMatrixStorage: storage };
            };
            let needsReads = 0;
            function node(id, parent, watchNeeds = false) {
                const n = {
                    parent, children: [], pivot: null,
                    updateMatrixWorld: ordinary, updateMatrix: compose,
                    matrixAutoUpdate: true, matrixWorldAutoUpdate: true,
                    position: {x:0,y:0,z:0}, scale: {x:1,y:1,z:1},
                    quaternion: {_x:0,_y:0,_z:0,_w:1},
                    matrix: privateMatrix(), matrixWorld: privateMatrix(),
                };
                Object.defineProperty(n, 'id', { value: id });
                if (watchNeeds) {
                    let v = false;
                    Object.defineProperty(n, 'matrixWorldNeedsUpdate', {
                        configurable: true,
                        get() { needsReads++; return v; },
                        set(next) { v = next; },
                    });
                }
                if (parent) parent.children.push(n);
                return n;
            }
            const root = node(1, null), driven = node(2, root, true);
            driven.__tidePose = poseId;
            const tree = createTransformTree();
            const first = tree.scan(root, ordinary, compose, () => true, null, true);
            // Frame 1 installs Deferred callbacks on both private matrices.
            graph.update(2, new Float64Array());
            const install = tree.delta(first.slots, [], []);
            needsReads = 0;
            // Frame 2 and 3 coalesce purely in Rust without reading matrixWorldNeedsUpdate.
            graph.update(5, new Float64Array());
            const second = tree.delta(first.slots, [], []);
            graph.update(9, new Float64Array());
            const third = tree.delta(first.slots, [], []);
            const readsDuringFastPath = needsReads;
            // Flushing the deferred world matrix yields the latest coalesced value.
            const worldStorage = driven.matrixWorld.__tideMatrixStorage;
            worldStorage.__tidePull(worldStorage);
            const flushedX = worldStorage[12];
            // A subsequent delta notices the flushed matrix and reconciles normally.
            worldStorage.__tidePull = false;
            graph.update(12, new Float64Array());
            const afterFlush = tree.delta(first.slots, [], []);
            JSON.stringify([
                install.deferred, second.deferred, third.deferred,
                readsDuringFastPath, flushedX, worldStorage[12], afterFlush.writes > 0, needsReads > 0
            ])
        "#,
            )
            .unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&result).unwrap(),
            serde_json::json!([2, 2, 2, 0, 9, 12, true, true])
        );
    });
}
