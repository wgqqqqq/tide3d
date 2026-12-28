//! Trusted game bundles can be simulated in QuickJS without a GPU or a window.
use super::{drain_jobs, simulation, track_rejections};
use rquickjs::{CatchResultExt, Context, Object, Runtime, function::Func};
use std::time::Instant;

pub(crate) fn bind(api: &Object<'_>) -> rquickjs::Result<()> {
    simulation::bind(api)?;
    super::geometry::bind(api)?;
    let start = Instant::now();
    api.set(
        "clock",
        Func::from(move || start.elapsed().as_secs_f64() * 1000.),
    )
}

/// Run a trusted logic entry. The same driver and simulation binding are used
/// for rendered frames. There is deliberately no renderer or image decoder.
pub fn simulate(source: &str) -> Result<serde_json::Value, String> {
    let runtime = Runtime::new().map_err(|e| e.to_string())?;
    runtime.set_memory_limit(256 << 20);
    let rejected = track_rejections(&runtime);
    let context = Context::full(&runtime).map_err(|e| e.to_string())?;
    context.with(|ctx| {
        let setup = || -> rquickjs::Result<()> {
            let api = Object::new(ctx.clone())?;
            bind(&api)?;
            ctx.globals().set("__native", api)?;
            ctx.eval::<(), _>(include_str!("host.js"))?;
            ctx.eval::<(), _>(source)
        };
        setup().catch(&ctx).map_err(|e| e.to_string())
    })?;
    drain_jobs(&runtime, &rejected)?;
    context.with(|ctx| {
        let json = ctx
            .eval::<String, _>("JSON.stringify(globalThis.__tideReplayProbe)")
            .catch(&ctx)
            .map_err(|e| e.to_string())?;
        serde_json::from_str(&json).map_err(|e| e.to_string())
    })
}

#[test]
fn logic_only_has_simulation_but_no_renderer() {
    let result = simulate(
        r#"
        if (__native.render) throw Error("unexpected GPU");
        const world = __tideHost.createSimulation();
        Promise.resolve().then(() => globalThis.__tideReplayProbe =
            Array.from(world.submit(new Float32Array([1,0]))));
    "#,
    )
    .unwrap();
    assert_eq!(result[1], 0.0);
    assert!(
        simulate("Promise.reject(Error('setup failed'))")
            .unwrap_err()
            .contains("setup failed")
    );
}

/// Snapshot extraction stays outside timed submissions and queue waits.
pub fn finish(scene: &crate::NativeScene) -> Result<serde_json::Value, String> {
    scene.call("__tideFinish", ())?;
    scene.probe()
}
