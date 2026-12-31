use crate::bridge_profile::Simulation as Func;
use rquickjs::{Ctx, Exception, Object, TypedArray};
use std::{cell::RefCell, rc::Rc};
use tide3d_three::behavior::BehaviorGraph;

pub(super) fn create<'js>(
    ctx: Ctx<'js>,
    program: TypedArray<'js, f64>,
    outputs: TypedArray<'js, u32>,
) -> rquickjs::Result<Object<'js>> {
    if program.as_raw().is_none() || outputs.as_raw().is_none() {
        return Err(Exception::throw_message(&ctx, "Detached behavior program"));
    }
    let graph = BehaviorGraph::new(program.as_ref(), outputs.as_ref())
        .map_err(|e| Exception::throw_message(&ctx, e))?;
    let handle = Rc::new(RefCell::new(Some(graph)));
    let update = handle.clone();
    let out = Object::new(ctx)?;
    out.set(
        "update",
        Func::from(move |time: f64, inputs: TypedArray<'js, f64>| {
            let ctx = inputs.ctx();
            if inputs.as_raw().is_none() {
                return Err(Exception::throw_message(ctx, "Detached behavior inputs"));
            }
            let packet = update
                .borrow_mut()
                .as_mut()
                .ok_or_else(|| Exception::throw_message(ctx, "Behavior graph disposed"))?
                .update(time, inputs.as_ref())
                .map_err(|e| Exception::throw_message(ctx, &e))?;
            TypedArray::new(ctx.clone(), packet)
        }),
    )?;
    out.set(
        "free",
        Func::from(move || {
            handle.borrow_mut().take();
        }),
    )?;
    Ok(out)
}

#[test]
fn behavior_graph_quickjs_is_independent_retryable_and_disposable() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        super::bind(&ctx.globals()).unwrap();
        let ok = ctx
            .eval::<bool, _>(
                r#"
            const sim = createSimulation();
            const program = new Float64Array([1,1, 1,0,0, 2,0,0, 12,1,0, 3,0,2]);
            const outputs = new Uint32Array([3,2,0]);
            const a = sim.createBehaviorGraph(program, outputs);
            const b = sim.createBehaviorGraph(program, outputs);
            const step = (graph, time, input) => graph.update(time, new Float64Array([input]));
            const fails = fn => { try { fn(); return false; } catch { return true; } };
            program.fill(NaN);
            outputs.fill(99);
            const first = step(a, 1, 4);
            const invalid = fails(() => sim.createBehaviorGraph(program, outputs)) &&
                fails(() => step(a, 2, -1)) &&
                fails(() => a.update(2, new Float32Array([4])));
            const retry = step(a, 2, 4);
            const idle = step(a, 2, 4);
            a.free();
            a.free();
            invalid && first instanceof Float64Array &&
                first.join() === '1,4,3,0,3,1,2,2,1' &&
                retry.join() === '1,2,2,0,4,2,2' && idle.join() === '1,0,0' &&
                fails(() => step(a, 3, 4)) && step(b, 1, 4).join() === first.join()
        "#,
            )
            .unwrap();
        assert!(ok);
    });
}
