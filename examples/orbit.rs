#[path = "common/orbit.rs"]
mod orbit;
use tide3d::prelude::*;

fn main() -> AppResult {
    let app = orbit::system(65_536);
    app.run(|app, time| {
        orbit::orbit(app, time.elapsed * 0.085, 0.32, 1., time.aspect);
    })
}
