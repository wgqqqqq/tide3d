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
    let configure = handle.clone();
    out.set(
        "configurePoses",
        Func::from(move |rows: TypedArray<'js, f64>| {
            let ctx = rows.ctx();
            if rows.as_raw().is_none() {
                return Err(Exception::throw_message(
                    ctx,
                    "Detached behavior pose layout",
                ));
            }
            let ids = configure
                .borrow_mut()
                .as_mut()
                .ok_or_else(|| Exception::throw_message(ctx, "Behavior graph disposed"))?
                .configure_poses(rows.as_ref())
                .map_err(|e| Exception::throw_message(ctx, e))?;
            TypedArray::new(ctx.clone(), ids)
        }),
    )?;
    let read = handle.clone();
    out.set(
        "readPose",
        Func::from(move |ctx: Ctx<'js>, id: f64| {
            let invalid = || Exception::throw_message(&ctx, "Invalid behavior pose handle");
            if id < 1. || id > f64::from(u32::MAX) || id.fract() != 0. {
                return Err(invalid());
            }
            let pose = read
                .borrow()
                .as_ref()
                .ok_or_else(|| Exception::throw_message(&ctx, "Behavior graph disposed"))?
                .read_pose(id as u32)
                .ok_or_else(invalid)?;
            TypedArray::new(ctx, pose.to_vec())
        }),
    )?;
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

#[test]
fn behavior_pose_handles_and_snapshots_follow_the_graph_lifetime() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    let released: u32 = context.with(|ctx| {
        super::bind(&ctx.globals()).unwrap();
        ctx.eval(r#"
        const sim = createSimulation();
        const graph = () => sim.createBehaviorGraph(
          new Float64Array([1,0, 1,0,0]), new Uint32Array([0,0])
        );
        const layout = new Float64Array([1,2,3, 0,0,0, 1,1,1, 0,0,0,1, 1,-1,-1, -1,-1,-1, -1,-1,-1]);
        const g = graph();
        const ids = g.configurePoses(layout);
        const id = ids[0];
        if (!(ids instanceof Uint32Array) || !id || g.readPose(id)[0] !== 1) throw Error("initial");
        const checkInvalid = f => { try { f(); } catch { return; } throw Error("accepted invalid call"); };
        for (const bad of [0, id+0.5, NaN, -1, id+4294967296, "1"]) checkInvalid(() => g.readPose(bad));
        checkInvalid(() => g.configurePoses(layout));
        const before = g.readPose(id);
        const packet = g.update(42, new Float64Array());
        if (packet.join() !== '2,1,2,1,0,42' || before[0] !== 1) throw Error("publication");
        const pose = g.readPose(id);
        if (!(pose instanceof Float64Array) || pose.length !== 13 || pose[0] !== 42) throw Error("read");
        pose[0] = 9;
        if (g.readPose(id)[0] !== 42) throw Error("mutation");
        g.free();
        checkInvalid(() => g.readPose(id));
        checkInvalid(() => g.configurePoses(layout));
        id
        "#).unwrap()
    });
    assert_eq!(tide3d_three::behavior::pose(released), None);
    let abandoned: u32 = context.with(|ctx| ctx.eval("graph().configurePoses(layout)[0]").unwrap());
    rt.run_gc();
    assert_ne!(abandoned, released);
    assert_eq!(tide3d_three::behavior::pose(abandoned), None);
}
