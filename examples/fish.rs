use tide3d::prelude::*;

fn main() -> AppResult {
    App::launch(async {
        let mut app = App::new();
        app.camera = PerspectiveCamera::new(42., 0.1, 100.).at(0., 0.3, 8.);
        app.add_light(SunLight::new(0xffeed5, 3.).from(-2., 3., 4.))?;
        let fish = app.load("examples/data/reef.glb").await?;
        app.run(move |app, time| {
            let t = time.elapsed;
            app.object(fish).set_rotation(0., 0.45 * t.sin(), 0.);
        })
    })
}
