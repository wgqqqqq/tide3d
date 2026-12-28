//! Replay a prepared view on a native GPU without any script runtime.
#[cfg(not(target_arch = "wasm32"))]
#[path = "../src/packet_bench.rs"]
mod bench;

#[cfg(not(target_arch = "wasm32"))]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use std::{env, fs, path::PathBuf};
    use tide3d::wgpu as gpu;
    let mut args = env::args_os().skip(1);
    let input = PathBuf::from(args.next().ok_or("Expected a .tide packet")?);
    let dest = PathBuf::from(args.next().ok_or("Expected a result directory")?);
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&gpu::DeviceDescriptor {
        required_features: tide3d::driven::optional_features(&adapter),
        ..Default::default()
    }))?;
    bench::run(&device, &queue, fs::read(input)?, &dest, || {})?;
    Ok(())
}

#[cfg(target_arch = "wasm32")]
fn main() {}
