//! Trusted game bundles can be simulated in QuickJS without a GPU or a window.
use super::{drain_jobs, simulation, track_rejections};
use crate::bridge_profile::Other as Func;
use rquickjs::{CatchResultExt, Context, Object, Runtime};
use std::time::Instant;

pub(super) fn bind(
    api: &Object<'_>,
    host: std::rc::Weak<std::cell::RefCell<super::Host>>,
) -> rquickjs::Result<()> {
    simulation::bind_renderer(api, host)?;
    super::geometry::bind(api)?;
    let start = Instant::now();
    api.set(
        "clock",
        crate::bridge_profile::Clock::from(move || start.elapsed().as_secs_f64() * 1000.),
    )
}

/// Run a trusted logic entry. The same driver and simulation binding are used
/// for rendered frames. Assets and text can initialize without a renderer.
pub fn simulate(source: &str) -> Result<serde_json::Value, String> {
    simulate_with_storage(source, None)
}

/// Opt in to the same disk checkpoints as a live game. Ordinary simulations
/// stay independent of both the user's saves and the process environment.
pub fn simulate_with_storage(
    source: &str,
    storage_dir: Option<std::path::PathBuf>,
) -> Result<serde_json::Value, String> {
    simulate_with_host(source, storage_dir, None)
}

/// Headless logic simulation with optional disk checkpoints and external asset pack.
pub fn simulate_with_host(
    source: &str,
    storage_dir: Option<std::path::PathBuf>,
    asset_pack: Option<std::sync::Arc<tide3d::asset_pack::AssetPackReader>>,
) -> Result<serde_json::Value, String> {
    let runtime = Runtime::new().map_err(|e| e.to_string())?;
    runtime.set_memory_limit(256 << 20);
    let rejected = track_rejections(&runtime);
    let context = Context::full(&runtime).map_err(|e| e.to_string())?;
    context.with(|ctx| {
        let setup = || -> rquickjs::Result<()> {
            let api = Object::new(ctx.clone())?;
            bind(&api, Default::default())?;
            // Model loading and UI setup can gate gameplay even in a logic run.
            super::canvas::bind(&api)?;
            super::image::bind(&api, Default::default())?;
            super::audio::silent(&api)?;
            api.set("decodeGLBImage", Func::from(super::decode_embedded_image))?;
            ctx.globals().set("__native", api)?;
            if let Some(dir) = storage_dir {
                super::storage::bind(&ctx, dir)?;
            }
            if let Some(pack) = asset_pack {
                super::asset_pack::bind(&ctx, pack)?;
            }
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
        const first = __tideHost.connect(), second = __tideHost.connect();
        if (first.render || second.render) throw Error("unexpected GPU lease");
        first.free();
        second.free();
        if (globalThis.__tideStorage) throw Error("unexpected storage");
        if (typeof __native.addFont !== "function" || typeof __native.decodeGLBImage !== "function")
            throw Error("missing asset bindings");
        let rejected = false;
        try { __tideHost.decodeGLBImage(new Uint8Array(4), "image/png", 1024); }
        catch (e) { rejected = true; }
        if (!rejected) throw Error("corrupt image accepted");
        const world = __tideHost.createSimulation();
        Promise.resolve().then(() => globalThis.__tideReplayProbe =
            Array.from(world.submit(new Float32Array([2,0]))));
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
