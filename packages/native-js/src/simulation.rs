//! QuickJS host adapter. Each JS game owns its own Rust world, even without a GPU.
use rquickjs::{Ctx, Exception, Object, TypedArray, function::Func};
use std::{cell::RefCell, rc::Rc};
use tide3d::{scene_state::SceneState, simulation::Simulation};

pub fn bind(api: &Object<'_>) -> rquickjs::Result<()> {
    api.set("createSimulation", Func::from(create))
}

fn create<'js>(ctx: Ctx<'js>) -> rquickjs::Result<Object<'js>> {
    let instance = Object::new(ctx)?;
    let simulation = RefCell::new(Simulation::default());
    instance.set(
        "submit",
        Func::from(move |input: TypedArray<'js, f32>| {
            let ctx = input.ctx().clone();
            if input.as_raw().is_none() {
                return Err(Exception::throw_message(
                    &ctx,
                    "TIDE_INVALID_BATCH detached input",
                ));
            }
            let result = simulation
                .borrow_mut()
                .submit(input.as_ref())
                .map_err(|e| Exception::throw_message(&ctx, &e.to_string()))?;
            TypedArray::new(ctx, result)
        }),
    )?;
    let scene = Rc::new(RefCell::new(SceneState::default()));
    let edits = scene.clone();
    instance.set(
        "syncScene",
        Func::from(move |input: TypedArray<'js, f32>| {
            let ctx = input.ctx();
            if input.as_raw().is_none() {
                return Err(Exception::throw_message(
                    ctx,
                    "TIDE_SCENE_BATCH detached input",
                ));
            }
            edits
                .borrow_mut()
                .sync_batch(input.as_ref())
                .map_err(|e| Exception::throw_message(ctx, &e.to_string()))
        }),
    )?;
    instance.set(
        "sceneSnapshot",
        Func::from(move |ctx: Ctx<'js>| TypedArray::new(ctx, scene.borrow().snapshot())),
    )?;
    Ok(instance)
}

#[test]
fn independent_headless_worlds_and_retry() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx
            .eval::<bool, _>(
                r#"
            const game = createSimulation();
            const start = game.submit(new Float32Array([1,0, 2,1,1, 0,0,0, 1,1,1]));
            let message;
            try { game.submit(new Float32Array([1,1, 7,1,2, 0,0,0, 0,0,0])); }
            catch (error) { message = error.message; }
            const batch = new Float32Array([0,1,1, 4,1,1, 60,0,0, 0,0,0]);
            const step = game.submit(batch.subarray(1));
            start instanceof Float32Array && start[7] === 0 && step[7] === 1 &&
                message.includes('TIDE_STALE_HANDLE') &&
                createSimulation().submit(new Float32Array([1,0]))[2] === 0
        "#,
            )
            .unwrap();
        assert!(passed);
    });
}

#[test]
fn scene_state_precedes_physics_and_keeps_queries_independent() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx
            .eval::<bool, _>(
                r#"
            const world = createSimulation();
            const row = (id, parent, x) => [1,id,parent,1, 1,0,0,0, 0,1,0,0, 0,0,1,0, x,0,0,1];
            world.syncScene(new Float32Array([1,0, ...row(1,2,5), ...row(2,0,-3)]));
            const initial = world.sceneSnapshot();
            world.submit(new Float32Array([1,0]));
            world.syncScene(new Float32Array([1,2, ...row(2,0,4)]));
            let rejected = false;
            try { world.syncScene(new Float32Array([1,3, ...row(2,1,5)])); }
            catch (err) { rejected = err.message.includes('TIDE_SCENE_CYCLE'); }
            const pose = world.sceneSnapshot();
            rejected && initial instanceof Float32Array && initial[18] === 2 &&
                pose[1] === 2 && pose[18] === 9 && createSimulation().sceneSnapshot()[2] === 0
        "#,
            )
            .unwrap();
        assert!(passed);
    });
}
