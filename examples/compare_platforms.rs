//! Native desktop leg of the fixed-resolution four-host comparison.
#[path = "common/platform_run.rs"]
mod platform;
use std::{fs, path::Path};
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let complex = std::env::var("TIDE_COMPLEX").as_deref() == Ok("1");
    let (root, names) = if complex {
        ("target/complex/macos", platform::complex::NAMES)
    } else {
        ("target/platforms/macos", platform::NAMES)
    };
    let out = Path::new(root);
    fs::create_dir_all(out)?;
    let host = platform::capture::Host::new()?;
    for name in names {
        let mut scene = platform::Demo::load(name, |asset| {
            let path = if asset == "sponza.glb" {
                Path::new("target/architecture/scene.glb").to_owned()
            } else {
                Path::new("target/compare").join(asset)
            };
            fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))
        })?;
        let mut replay =
            platform::Replay::new(&std::env::var("TIDE_SWEEP").unwrap_or_else(|_| "0".into()))?;
        while !replay.pass(&mut scene, &host.device, &host.queue, || {}, out)? {}
        println!("{} complete", scene.name);
    }
    Ok(())
}
