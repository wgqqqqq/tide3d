//! Move with WASD, hold Shift to sprint, and press Space to jump.
use tide3d::prelude::*;

fn main() -> AppResult {
    let mut app = App::new();
    app.camera.eye = Vec3::new(0., 8., 13.);
    app.background = 0xa5ddec;
    app.shadows = true;
    app.add(Object::cube(0x65b477).at(0., -0.5, 0.).scale(10., 1., 10.));
    let cube = app.add(Object::cube(0xff7533).at(0., 0.5, 0.));
    let mut world = World::new([-4.5; 2], [4.5; 2]);
    let mut player = Character::new(world.spawn(Vec3::ZERO, Shape::Actor));
    app.run_fixed(move |app, _step| {
        if let Some(motion) = player.step(&mut world, &app.input) {
            let p = motion.position;
            app.object(cube).set_position(p.x, p.y + 0.5, p.z);
        }
    })
}
