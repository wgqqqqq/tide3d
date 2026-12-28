//! Cross-check the browser port against native wgpu after cargo tide bench examples.
#[path = "common/advanced.rs"]
mod advanced;
#[path = "common/performance_renderbundle.rs"]
mod bundle;
#[path = "common/capture.rs"]
mod capture;
#[path = "common/lights_dynamic.rs"]
mod lights;
#[path = "common/instancing_scatter.rs"]
mod scatter;

use serde_json::json;
use std::{
    fs,
    io::{BufReader, BufWriter},
};
use tide3d::{prelude::*, wgpu as gpu};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 768,
    height: 512,
    depth_or_array_layers: 1,
};
const OUT: &str = "target/compare-results";

fn compare(path: &str, native: &[u8]) -> Result<f64> {
    let mut reader = png::Decoder::new(BufReader::new(fs::File::open(path)?)).read_info()?;
    let mut data = vec![0; reader.output_buffer_size().ok_or("Invalid screenshot")?];
    let frame = reader.next_frame(&mut data)?;
    assert_eq!((frame.width, frame.height), (SIZE.width, SIZE.height));
    assert_eq!(frame.bit_depth, png::BitDepth::Eight);
    let stride = match frame.color_type {
        png::ColorType::Rgb => 3,
        png::ColorType::Rgba => 4,
        _ => return Err("Expected RGB screenshot".into()),
    };
    let (pixels, tail) = native.as_chunks::<4>();
    assert!(tail.is_empty());
    assert_eq!(pixels.len() * stride, frame.buffer_size());
    let mut error = 0u64;
    for (a, b) in data[..frame.buffer_size()].chunks_exact(stride).zip(pixels) {
        for c in 0..3 {
            error += u64::from(a[c].abs_diff(b[c]));
        }
    }
    Ok(error as f64 / f64::from(3 * SIZE.width * SIZE.height))
}
fn main() -> Result<()> {
    let browser: serde_json::Value =
        serde_json::from_slice(&fs::read(format!("{OUT}/results.json"))?)?;
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read("target/compare/manifest.json")?)?;
    assert_eq!(
        browser["build"], manifest["build"],
        "Run cargo tide bench examples first"
    );
    let host = capture::Host::new()?;
    let mut view = SceneRenderer::new(&host.device);
    let mut frames = Vec::new();
    let mut verify =
        |name: &str, mut app: App, update: &mut dyn FnMut(&mut App, u32)| -> Result<()> {
            let scene = &browser["scenes"][name];
            let captures = scene["frames"]
                .as_array()
                .ok_or("Missing browser captures")?;
            assert_eq!(captures.len(), 3);
            for (i, f) in captures.iter().enumerate() {
                let tick = u32::try_from(f["tick"].as_u64().ok_or("Missing tick")?)?;
                update(&mut app, tick);
                let image = host.capture(&mut view, &mut app)?;
                assert_eq!(scene["rs"]["instances"], view.stats().instances);
                assert_eq!(scene["rs"]["draws"], view.stats().draw_calls);
                let path = if i == 0 {
                    format!("{OUT}/{name}")
                } else {
                    format!("{OUT}/{name}-{tick}")
                };
                let mae = compare(&format!("{path}-rs.png"), &image)?;
                let mut png = png::Encoder::new(
                    BufWriter::new(fs::File::create(format!("{path}-native.png"))?),
                    SIZE.width,
                    SIZE.height,
                );
                png.set_color(png::ColorType::Rgba);
                png.set_depth(png::BitDepth::Eight);
                png.write_header()?.write_image_data(&image)?;
                frames.push(json!({"scene":name,"tick":tick,"mae":mae}));
                assert!(mae < 3., "{name} tick {tick}, native vs web RGB MAE {mae}");
            }
            Ok(())
        };
    let asset = |name: &str| fs::read(format!("target/compare/{name}.glb"));
    let (app, mut field) = scatter::create(&asset("instancing_scatter")?, &asset("Flower")?)?;
    verify("instancing_scatter", app, &mut |app, tick| {
        field.frame(app, tick)
    })?;
    verify(
        "performance_renderbundle",
        bundle::create(&asset("performance_renderbundle")?)?,
        &mut bundle::frame,
    )?;
    let (app, lights) = lights::create(&asset("lights_dynamic")?)?;
    verify("lights_dynamic", app, &mut |app, tick| {
        lights.frame(app, tick)
    })?;
    let info = host.device.adapter_info();
    let report = json!({"adapter":info.name,"backend":format!("{:?}",info.backend),"build":browser["build"],"frames":frames});
    fs::write(
        format!("{OUT}/native.json"),
        serde_json::to_string_pretty(&report)? + "\n",
    )?;
    println!("{report}");
    Ok(())
}
