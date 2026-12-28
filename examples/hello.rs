use tide3d::prelude::*;

fn main() -> AppResult {
    let mut app = App::new();
    let cube = app.add(Object::cube(0xff8844));
    app.run(move |app, time| {
        app.object(cube).rotate_y(time.delta);
    })
}
