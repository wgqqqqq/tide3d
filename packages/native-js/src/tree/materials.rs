//! Game.render checks the full transform order, not the visible draw list.
//! JS keeps weak game identities. Neither nodes nor materials survive a call.
use rquickjs::{Array, Atom, Coerced, FromJs, Function, Object, Result, Value, function::This};
use std::collections::HashSet;

// Parent writes retire the transform owner, but editing children[] in place
// can change first-use order without a notification. Bail before reading any
// material or issuing any ID if the public walk no longer matches the slots.
fn ordered<'js>(nodes: &Array<'js>, traversal: &Value<'js>) -> Result<Option<Vec<Object<'js>>>> {
    let ctx = nodes.ctx();
    let children = Atom::from_str(ctx.clone(), "children")?;
    let traverse = Atom::from_str(ctx.clone(), "traverse")?;
    let length = Atom::from_str(ctx.clone(), "length")?;
    let count = nodes.len();
    let mut order = Vec::with_capacity(count);
    let mut stack = Vec::new();
    for slot in 0..count {
        let node: Object = nodes.get(slot)?;
        if (slot > 0 && stack.pop().as_ref() != Some(node.as_value()))
            || node.get::<_, Value>(traverse.clone())? != *traversal
        {
            return Ok(None);
        }
        let Some(list) = node.get::<_, Value>(children.clone())?.into_array() else {
            return Ok(None);
        };
        let size = list.as_object().get::<_, u32>(length.clone())? as usize;
        if size > count - slot - 1 - stack.len() {
            return Ok(None);
        }
        for i in (0..size).rev() {
            stack.push(list.get::<Value>(i)?);
        }
        order.push(node);
    }
    Ok(Some(order))
}

pub(super) fn preflight<'js>(
    nodes: Array<'js>,
    traversal: Value<'js>,
    known: bool,
    ids: Object<'js>,
    has: Function<'js>,
    identify: Function<'js>,
    report: Function<'js>,
) -> Result<bool> {
    let Some(order) = ordered(&nodes, &traversal)? else {
        return Ok(false);
    };
    let ctx = nodes.ctx();
    let atom = |name| Atom::from_str(ctx.clone(), name);
    let binding = atom("material")?;
    let length = atom("length")?;
    let fields = ["roughness", "metalness", "opacity"];
    let keys = [atom(fields[0])?, atom(fields[1])?, atom(fields[2])?];
    let register = |object: &Value<'js>| -> Result<()> {
        if !has.call::<_, bool>((This(ids.clone()), object.clone()))? {
            identify.call::<_, ()>((object.clone(),))?;
        }
        Ok(())
    };

    let mut seen = HashSet::new();
    for node in order {
        // Node identities are stable for this entire order. Material bindings,
        // individual array slots and scalar fields can change on every draw.
        if !known {
            register(&node)?;
        }
        let mut check = |value: Value<'js>| -> Result<()> {
            if !seen.insert(value.clone()) {
                return Ok(());
            }
            register(&value)?;
            let Some(material) = value.into_object() else {
                // Malformed array members are rejected by JS identity above.
                return Ok(());
            };
            for (key, name) in keys.iter().zip(fields) {
                let field = material.get::<_, Value>(key.clone())?;
                if !field.is_undefined()
                    && !field.as_number().is_some_and(|n| (0.0..=1.0).contains(&n))
                {
                    report.call::<_, ()>((material.clone(), node.clone(), name, field))?;
                }
            }
            Ok(())
        };
        let value = node.get::<_, Value>(binding.clone())?;
        if let Some(array) = value.as_array() {
            let mut i = 0;
            while i < array.as_object().get::<_, u32>(length.clone())? as usize {
                check(array.get(i)?)?;
                i += 1;
            }
        } else if value.is_object() || Coerced::<bool>::from_js(ctx, value.clone())?.0 {
            check(value)?;
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::preflight;
    use rquickjs::{Context, Runtime, function::Func};

    #[test]
    fn checks_hidden_shared_and_unversioned_materials_in_first_use_order() {
        let runtime = Runtime::new().unwrap();
        let context = Context::full(&runtime).unwrap();
        context.with(|ctx| {
            ctx.globals().set("batch", Func::from(preflight)).unwrap();
            assert!(
                ctx.eval::<bool, _>(
                    r#"
                const traverse = () => {};
                const ids = new WeakMap(), registered = [], issues = [];
                const identify = o => { ids.set(o, registered.length); registered.push(o); };
                let reads = 0;
                const shared = { get opacity() { reads++; return -0.5; } };
                const old = { roughness: 1, metalness: 0 };
                const nested = { traverse, children: [], material: [shared, old, shared] };
                const hidden = { traverse, children: [nested], visible: false };
                const other = { traverse, children: [], material: shared };
                const root = { traverse, children: [hidden, other] };
                const slots = [root, hidden, nested, other];
                const run = known => batch(slots, traverse, known, ids, ids.has, identify,
                    (m, o, k, v) => issues.push([ids.get(m), ids.get(o), k, String(v)]));
                if (!run(false) || reads !== 1 || registered.length !== 6 ||
                    [root, hidden, nested, shared, old, other].some((o, i) => registered[i] !== o))
                    throw Error('first use');
                const replacement = {roughness: NaN, metalness: '1', opacity: Infinity};
                nested.material[0] = replacement;
                nested.material[2] = old;
                other.material = old;
                if (!run(true) || reads !== 1 || registered[6] !== replacement)
                    throw Error('replacement');
                const expected = [[3, 2, 'opacity', '-0.5'], [6, 2, 'roughness', 'NaN'],
                    [6, 2, 'metalness', '1'], [6, 2, 'opacity', 'Infinity']];
                JSON.stringify(issues) === JSON.stringify(expected)
            "#
                )
                .unwrap()
            );
        });
    }

    #[test]
    fn rejects_stale_orders_before_material_reads_and_propagates_getter_errors() {
        let runtime = Runtime::new().unwrap();
        let context = Context::full(&runtime).unwrap();
        context.with(|ctx| {
            ctx.globals().set("batch", Func::from(preflight)).unwrap();
            assert!(ctx.eval::<bool, _>(r#"
                const traverse = () => {};
                const ids = new WeakMap();
                let reads = 0;
                const a = { traverse, children: [], get material() { reads++; throw Error('read'); } };
                const b = { traverse, children: [] };
                const root = { traverse, children: [b, a] };
                const slots = [root, a, b];
                const run = () => batch(slots, traverse, true, ids, ids.has, traverse, traverse);
                if (run()) throw Error('reordered');
                root.children.reverse();
                b.traverse = () => {};
                if (run()) throw Error('override');
                b.traverse = traverse;
                b.children.push({});
                if (run() || reads) throw Error('new child');
                b.children.length = 0;
                let thrown;
                try { run(); } catch (e) { thrown = e.message; }
                thrown === 'read' && reads === 1
            "#).unwrap());
        });
    }
}
