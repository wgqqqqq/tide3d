//! Run `node tools/compare/prepare.mjs` after a web build to prepare geometry.
#[path = "common/advanced.rs"]
mod advanced;
#[path = "common/lights_dynamic.rs"]
mod scene;

fn main() -> tide3d::AppResult {
    let source = std::fs::read("target/compare/lights_dynamic.glb")
        .map_err(|_| "Prepare geometry with cargo tide compare first")?;
    let (app, lights) = scene::create(&source)?;
    app.run(move |app, t| lights.frame(app, (t.elapsed * 60.) as u32))
}
