#[path = "common/geometry_cube.rs"]
mod cube;
use tide3d::prelude::*;

fn main() -> AppResult {
    let bytes = std::fs::read("target/compare/crate.gif")
        .map_err(|e| format!("Run node tools/compare/prepare.mjs first ({e})"))?;
    let mut decoder = gif::DecodeOptions::new();
    decoder.set_color_output(gif::ColorOutput::RGBA);
    let mut reader = decoder.read_info(&bytes[..]).map_err(|e| e.to_string())?;
    let image = reader
        .read_next_frame()
        .map_err(|e| e.to_string())?
        .ok_or("Empty GIF")?;
    let (app, cube) = cube::create(Texture {
        width: image.width.into(),
        height: image.height.into(),
        rgba: image.buffer.to_vec(),
    });
    let mut tick = 0;
    app.run(move |app, _| {
        tick += 1;
        cube::frame(app, cube, tick);
    })
}
