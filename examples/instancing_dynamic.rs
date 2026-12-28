#[path = "common/instancing_dynamic.rs"]
mod dynamic;
use tide3d::prelude::*;

fn main() -> AppResult {
    let file = std::fs::File::open("target/compare/edge3.jpg")
        .map_err(|e| format!("Run node tools/compare/prepare.mjs first ({e})"))?;
    let mut decoder = jpeg_decoder::Decoder::new(std::io::BufReader::new(file));
    let rgb = decoder.decode().map_err(|e| e.to_string())?;
    let info = decoder.info().ok_or("Invalid JPEG")?;
    if info.pixel_format != jpeg_decoder::PixelFormat::RGB24 {
        return Err("Expected RGB JPEG".into());
    }
    let (app, field) = dynamic::create(Texture {
        width: info.width.into(),
        height: info.height.into(),
        rgba: rgb
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|c| [c[0], c[1], c[2], 255])
            .collect(),
    });
    app.run(move |app, time| field.frame(app, time.elapsed))
}
