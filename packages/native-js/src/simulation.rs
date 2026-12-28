//! QuickJS host adapter. Each JS game owns its own Rust world, even without a GPU.
use rquickjs::{Ctx, Exception, Object, TypedArray, function::Func};
use std::cell::RefCell;
use tide3d::simulation::Simulation;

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
