//! Run `node tools/compare/prepare.mjs` after a web build to prepare geometry.
#[path = "common/advanced.rs"]
mod advanced;
#[path = "common/instancing_scatter.rs"]
mod scene;

fn main() -> tide3d::AppResult {
    let source = std::fs::read("target/compare/instancing_scatter.glb")
        .map_err(|_| "Prepare geometry with cargo tide compare first")?;
    let flower = std::fs::read("target/compare/Flower.glb").map_err(|e| e.to_string())?;
    let (app, mut field) = scene::create(&source, &flower)?;
    app.run(move |app, t| field.frame(app, (t.elapsed * 60.) as u32))
}
