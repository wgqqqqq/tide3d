#[path = "common/lagoon.rs"]
mod lagoon;
use tide3d::prelude::*;

fn main() -> AppResult {
    App::launch(async {
        let (mut app, world) = lagoon::create("examples/data/reef.glb").await?;
        world.finish(&mut app, 0.10, 0.42, 3.9);
        app.run(move |app, time| world.update(app, time.elapsed, time.aspect, 0., 0., 1.))
    })
}
