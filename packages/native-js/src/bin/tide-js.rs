//! Run native JS bundles offscreen. Mobile applications call the same replay.
#[cfg(any(target_arch = "wasm32", target_os = "ios", target_os = "android"))]
fn main() {}

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use std::{env, fs, path::PathBuf};
    use tide3d::wgpu as gpu;
    let mut args = env::args().skip(1);
    let root = PathBuf::from(args.next().unwrap_or_else(|| "target/three-native".into()));
    let names: Vec<_> = args.collect();
    let instance = gpu::Instance::default();
    let adapter = pollster::block_on(instance.request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&gpu::DeviceDescriptor {
        required_features: tide3d::driven::optional_features(&adapter),
        ..Default::default()
    }))?;
    if root == std::path::Path::new("--record") {
        let [file, dir, width, height, limit] = names.as_slice() else {
            return Err("Usage: tide-js --record BUNDLE.js OUTPUT WIDTH HEIGHT MAX_FRAMES".into());
        };
        return tide3d_js::checkpoints::offscreen(
            &device,
            &queue,
            &fs::read_to_string(file)?,
            std::path::Path::new(dir),
            (width.parse()?, height.parse()?),
            limit.parse()?,
        );
    }
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(root.join("manifest.json"))?)?;
    let out = root.join("results").join(env::consts::OS);
    let mut ran = 0;
    for row in manifest["cases"]
        .as_array()
        .ok_or("Expected manifest cases")?
    {
        let name = row["name"].as_str().ok_or("Missing scene name")?;
        if !names.is_empty() && !names.iter().any(|s| s == name) {
            continue;
        }
        if !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return Err("Invalid case name".into());
        }
        let source = fs::read_to_string(root.join(format!("{name}.js")))?;
        tide3d_js::replay::run(&device, &queue, &source, &out, name, || {})
            .map_err(|e| format!("{name}: {e}"))?;
        ran += 1;
        let report: serde_json::Value =
            serde_json::from_slice(&fs::read(out.join(format!("{name}.json")))?)?;
        println!(
            "{name} - {} draws, {} instances, {:.3} ms CPU on {}",
            report["draws"],
            report["instances"],
            report["median"].as_f64().unwrap_or_default(),
            report["backend"]
        );
    }
    if ran == 0 {
        return Err("No matching scene".into());
    }
    Ok(())
}
