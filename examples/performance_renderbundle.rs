//! Run `node tools/compare/prepare.mjs` after a web build to prepare geometry.
#[path = "common/advanced.rs"]
mod advanced;
#[path = "common/performance_renderbundle.rs"]
mod scene;

fn main() -> tide3d::AppResult {
    let source = std::fs::read("target/compare/performance_renderbundle.glb")
        .map_err(|_| "Prepare geometry with cargo tide compare first")?;
    let app = scene::create(&source)?;
    app.run(|app, t| scene::frame(app, (t.elapsed * 60.) as u32))
}
