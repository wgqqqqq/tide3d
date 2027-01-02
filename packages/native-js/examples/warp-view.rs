//! Test the Windows GPU readback path with the same pinned software adapter
//! as tide-agent. Never package this harness as the standalone player.
#[cfg(windows)]
#[path = "../src/bin/tide-view.rs"]
mod player;
#[cfg(windows)]
#[path = "../src/bin/support/warp.rs"]
mod warp;

#[cfg(windows)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _warp = warp::load()?.ok_or("Build with a verified TIDE_CI_WARP_PATH")?;
    player::main()
}

#[cfg(not(windows))]
fn main() {}
