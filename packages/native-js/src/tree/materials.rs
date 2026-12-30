//! Game.render checks the full transform order, not the visible draw list.
//! JS owns the weak per-game plans. Rust retains no JS handles across calls.
use rquickjs::{
    Array, Atom, Coerced, FromJs, Function, Object, Result, Value,
    function::{Flat, Opt, This},
};
use std::collections::{HashMap, VecDeque};

// Parent writes retire the transform owner, but editing children[] in place
// can change first-use order without a notification. Bail before reading any
// material or issuing any ID if the public walk no longer matches the slots.
fn ordered<'js>(
    nodes: &Array<'js>,
    traversal: &Value<'js>,
) -> Result<Option<VecDeque<Object<'js>>>> {
    let ctx = nodes.ctx();
    let children = Atom::from_str(ctx.clone(), "children")?;
    let traverse = Atom::from_str(ctx.clone(), "traverse")?;
    let length = Atom::from_str(ctx.clone(), "length")?;
    let count = nodes.len();
    // Pending DFS stack at the front, verified slots at the back. The two
    // never overlap: together they hold at most one entry per transform.
    let mut order = VecDeque::with_capacity(count);
    for slot in 0..count {
        let node: Object = nodes.get(slot)?;
        if (slot > 0 && (order.len() == slot || order.pop_front().as_ref() != Some(&node)))
            || node.get::<_, Value>(traverse.clone())? != *traversal
        {
            return Ok(None);
        }
        let Some(list) = node.get::<_, Value>(children.clone())?.into_array() else {
            return Ok(None);
        };
        let size = list.as_object().get::<_, u32>(length.clone())? as usize;
        if size > count - order.len() - 1 {
            return Ok(None);
        }
        for i in (0..size).rev() {
            let Some(child) = list.get::<Value>(i)?.into_object() else {
                return Ok(None);
            };
            order.push_front(child);
        }
        order.push_back(node);
    }
    Ok(Some(order))
}

pub(super) fn preflight<'js>(
    nodes: Array<'js>,
    traversal: Value<'js>,
    known: bool,
    Flat((ids, has, identify)): Flat<(Object<'js>, Function<'js>, Function<'js>)>,
    report: Function<'js>,
    Opt(plan): Opt<Object<'js>>,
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

    let previous = if known && let Some(plan) = &plan {
        plan.get::<_, Option<Array>>("bindings")?
    } else {
        None
    };
    let mut uses = MaterialUses::new(previous);
    for node in order {
        // Node identities are stable for this entire order. Material bindings,
        // individual array slots and scalar fields can change on every draw.
        if !known {
            register(&node)?;
        }
        let mut check = |value: Value<'js>| -> Result<()> {
            match uses.visit(&value)? {
                Visit::Repeat => return Ok(()),
                Visit::New => register(&value)?,
                Visit::Known => {}
            }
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
    if let Some(plan) = plan {
        uses.publish(plan)?;
    }
    Ok(true)
}

enum Visit {
    Repeat,
    Known,
    New,
}

// Flatten scalar and array bindings in public traversal order. First uses
// contain the actual material, repeats point at their first use. A matching
// prefix needs neither a hash table nor WeakMap callbacks. Always read the
// fields from the live first owner, even if a previous draw also failed.
struct MaterialUses<'js> {
    previous: Option<Array<'js>>,
    length: usize,
    cursor: usize,
    seen: HashMap<Value<'js>, usize>,
    replacement: Option<Array<'js>>,
}

impl<'js> MaterialUses<'js> {
    fn new(previous: Option<Array<'js>>) -> Self {
        Self {
            length: previous.as_ref().map_or(0, Array::len),
            previous,
            cursor: 0,
            seen: HashMap::new(),
            replacement: None,
        }
    }

    fn visit(&mut self, value: &Value<'js>) -> Result<Visit> {
        let i = self.cursor;
        self.cursor += 1;
        // Numeric array members must reach JS identity, even when the
        // number happens to equal a repeat marker.
        if self.replacement.is_none()
            && i < self.length
            && value.is_object()
            && let Some(previous) = &self.previous
        {
            let entry = previous.get::<Value>(i)?;
            if entry == *value {
                return Ok(Visit::Known);
            }
            if let Some(index) = entry.as_number()
                && previous.get::<Value>(index as usize)? == *value
            {
                return Ok(Visit::Repeat);
            }
        }

        // A replacement, insertion or deletion may change every later first
        // owner. Rebuild from the matching prefix without re-reading getters.
        let next = self.rebuild(value.ctx(), i)?;
        let first = *self.seen.entry(value.clone()).or_insert(i);
        if first == i {
            next.set(i, value.clone())?;
            Ok(Visit::New)
        } else {
            next.set(i, first)?;
            Ok(Visit::Repeat)
        }
    }

    fn rebuild(&mut self, ctx: &rquickjs::Ctx<'js>, prefix: usize) -> Result<Array<'js>> {
        if let Some(next) = &self.replacement {
            return Ok(next.clone());
        }
        let next = Array::new(ctx.clone())?;
        if let Some(previous) = &self.previous {
            for i in 0..prefix {
                let entry = previous.get::<Value>(i)?;
                if entry.is_object() {
                    self.seen.insert(entry.clone(), i);
                }
                next.set(i, entry)?;
            }
        }
        self.replacement = Some(next.clone());
        Ok(next)
    }

    fn publish(mut self, plan: Object<'js>) -> Result<()> {
        if self.cursor < self.length && self.replacement.is_none() {
            self.rebuild(plan.ctx(), self.cursor)?;
        }
        if let Some(next) = self.replacement {
            plan.set("bindings", next)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::preflight;
    use rquickjs::{CatchResultExt, Context, Runtime, function::Func};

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
    fn reuses_first_uses_but_reads_live_bindings_fields_and_owners() {
        let runtime = Runtime::new().unwrap();
        let context = Context::full(&runtime).unwrap();
        context.with(|ctx| {
            ctx.globals().set("batch", Func::from(preflight)).unwrap();
            assert!(ctx.eval::<bool, _>(r#"
                const traverse = () => {};
                const ids = new WeakMap(), plan = {}, issues = [];
                let probes = 0, fields = 0, bindings = 0, id = 0;
                function has(o) { probes++; return this.has(o); }
                function identify(o) { ids.set(o, ++id); }
                const a = { get opacity() { fields++; return 1; } };
                const b = { roughness: 1 };
                const materials = [a, a, b];
                const hidden = { traverse, children: [], visible: false,
                    get material() { bindings++; return materials; } };
                const tail = { traverse, children: [], material: b };
                const root = { traverse, children: [hidden, tail] };
                const nodes = [root, hidden, tail];
                function run(known = true) {
                    probes = fields = bindings = issues.length = 0;
                    return batch(nodes, traverse, known, ids, has, identify,
                        (m, o, k, v) => issues.push([m, o, k, v]), plan);
                }
                if (!run(false) || probes !== 5 || fields !== 1 || bindings !== 1)
                    throw Error('enrol');
                const original = plan.bindings;
                b.roughness = -1;
                if (!run() || probes || fields !== 1 || bindings !== 1 ||
                    issues.length !== 1 || issues[0][1] !== hidden || plan.bindings !== original)
                    throw Error('stable');
                // Same flattened sequence, different first owner.
                materials.pop();
                tail.material = [b, b];
                if (!run() || probes || issues[0][1] !== tail || plan.bindings !== original)
                    throw Error('moved');
                root.children.reverse();
                if (run() || fields || probes || bindings) throw Error('stale order');
                root.children.reverse();

                // No incomplete binding list may survive a late error.
                for (const invalid of [0, null, { get opacity() { throw Error('read'); } }]) {
                    materials[1] = invalid;
                    let thrown = false;
                    try { run(); } catch (e) { thrown = e instanceof TypeError || e.message === 'read'; }
                    if (!thrown || fields !== 1 || bindings !== 1 || plan.bindings !== original)
                        throw Error('rollback');
                }
                materials[1] = a;
                if (!run() || probes || issues[0][1] !== tail) throw Error('recover');

                // A changed suffix may introduce an earlier owner for b.
                materials[1] = b;
                tail.material[1] = a;
                if (!run() || fields !== 1 || bindings !== 1 || issues.length !== 1 ||
                    issues[0][1] !== hidden || plan.bindings === original)
                    throw Error('replace');
                tail.material = undefined;
                if (!run() || probes || plan.bindings.length !== 2) throw Error('truncate');
                hidden.visible = true;
                delete b.roughness;
                run() && !probes && !issues.length && fields === 1
            "#).catch(&ctx).unwrap());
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
