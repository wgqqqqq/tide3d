//! Native desktop leg of the fixed-resolution four-host comparison.
#[path = "common/platform_run.rs"]
mod platform;
use std::{fs, path::Path};
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let out = Path::new("target/platforms/macos");
    fs::create_dir_all(out)?;
    let host = platform::capture::Host::new()?;
    let mut demos = platform::Demo::load(|name| {
        fs::read(Path::new("target/compare").join(name)).map_err(|e| e.to_string())
    })?;
    for scene in &mut demos {
        let mut replay =
            platform::Replay::new(&std::env::var("TIDE_SWEEP").unwrap_or_else(|_| "0".into()))?;
        while !replay.pass(scene, &host.device, &host.queue, || {}, out)? {}
        println!("{} complete", scene.name);
    }
    Ok(())
}
