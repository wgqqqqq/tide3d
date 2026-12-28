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
    stamps: Vec<[u64; 2]>,
    ready: bool,
    previous: Vec<Transform>,
    edits: Vec<(usize, Transform)>,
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
    pub(super) fn world(&self) -> &TransformTree {
        &self.tree
    }

    pub(super) fn slot(&self, id: u32) -> Option<usize> {
        if !self.ready {
            return None;
        }
        self.slots.get(&id).copied().filter(|&s| s != usize::MAX)
    }

    pub(super) fn scan<'js>(
        &mut self,
        scene: Object<'js>,
        ordinary: Value<'js>,
        compose: Value<'js>,
        validate: Function<'js>,
        skin: Option<Value<'js>>,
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
        let private = atom("__tideMatrixStorage")?;
        let stamp = atom("__tideMatrixStamp")?;
        let matrix = atom("matrix")?;
        let world = atom("matrixWorld")?;
        let elements = atom("elements")?;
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
        let storage = |m: &Object<'js>| -> Result<Option<(Array<'js>, Option<u64>)>> {
            if let Some(a) = get(m, &private)?.into_array() {
                let serial = get(a.as_object(), &stamp)?.as_number().unwrap_or(0.) as u64;
                return Ok(Some((a, Some(serial))));
            }
            Ok(get(m, &elements)?.into_array().map(|a| (a, None)))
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
            let (Some(a), Some(b)) = (storage(&local)?, storage(&global)?) else {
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
        let mut written = 0;
        let mut checks = 0;
        for (i, (node, local, world)) in nodes.into_iter().enumerate() {
            for (j, (a, serial)) in [local, world].into_iter().enumerate() {
                let tag = &mut self.stamps[i][j];
                if *tag != 0 && serial == Some(*tag) {
                    continue;
                }
                let expected = if j == 0 {
                    self.tree.local(i)
                } else {
                    self.tree.world(i)
                };
                *tag = 0;
                checks += 16usize;
                written += restore(&a, expected.unwrap())?;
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
            if get(&node, &needs)?.as_bool() != Some(false) {
                node.set(needs.clone(), false)?;
            }
        }
        let out = Object::new(ctx)?;
        out.set("nodes", n)?;
        out.set("skins", skins)?;
        out.set("updates", self.tree.changed().len())?;
        out.set("writes", written)?;
        out.set("checks", checks)?;
        out.set("edits", self.edits.len())?;
        out.set("visited", self.tree.visited())?;
        out.set("branches", deferred)?;
        self.ready = true;
        Ok(Some(out))
    }
}
