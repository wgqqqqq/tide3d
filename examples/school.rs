//! cargo tide run desktop school
use tide3d::prelude::*;

fn main() -> AppResult {
    App::launch(async {
        let mut app = App::new();
        app.background = 0x07213c;
        app.camera = PerspectiveCamera::new(42., 0.1, 150.).at(0., 0., 25.);
        let fish = app
            .load_crowd("examples/data/reef.glb", 60, |i| {
                let u = i as f32;
                let (s, c) = (2.4 * u).sin_cos();
                let body = Instance::new(0xffb65d).at(
                    1.9 * u.sqrt() * c,
                    u.sqrt() * s,
                    3. * (u * 0.7).sin(),
                );
                (
                    body,
                    Playback {
                        offset: u * 0.17,
                        speed: 0.7 + 0.05 * (i % 11) as f32,
                    },
                )
            })
            .await?;
        app.run(move |app, time| {
            app.animation_time = time.elapsed;
            app.object(fish)
                .set_rotation(0., 0.42 * (time.elapsed * 0.6).sin(), 0.);
        })
    })
}
