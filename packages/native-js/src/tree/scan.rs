//! The native host can visit the actual QuickJS object graph synchronously.
//! JS references live only for this call. All persistent state is Rust data.
use rquickjs::{Array, Atom, Exception, Function, Object, Result, Value};
use tide3d::transform_tree::{Transform, TransformTree};

#[derive(Default)]
pub(super) struct Scanner {
    tree: TransformTree,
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

impl Scanner {
    pub(super) fn scan<'js>(
        &mut self,
        scene: Object<'js>,
        ordinary: Value<'js>,
        compose: Value<'js>,
        validate: Function<'js>,
        skin: Option<Value<'js>>,
    ) -> Result<Option<Object<'js>>> {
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
        let mut pending = vec![(scene, None)];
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
            let (Some(a), Some(b)) = (
                get(&local, &elements)?.into_array(),
                get(&global, &elements)?.into_array(),
            ) else {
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
        let mut written = 0;
        for (i, (node, local, world)) in nodes.into_iter().enumerate() {
            written += restore(&local, self.tree.local(i).unwrap())?;
            written += restore(&world, self.tree.world(i).unwrap())?;
            if get(&node, &needs)?.as_bool() != Some(false) {
                node.set(needs.clone(), false)?;
            }
        }
        let out = Object::new(ctx)?;
        out.set("nodes", n)?;
        out.set("skins", skins)?;
        out.set("updates", self.tree.changed().len())?;
        out.set("writes", written)?;
        out.set("branches", deferred)?;
        Ok(Some(out))
    }
}
