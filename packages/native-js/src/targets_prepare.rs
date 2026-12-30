//! The native single-draw path uses the same compact packet as other passes.
//! Nothing here owns JS objects or delays writes past a live uniform getter.
use crate::bridge_profile::Draw as Func;
use rquickjs::{Array, Function, Object, Result, TypedArray, Value, function::This};
use std::cell::Cell;
use tide3d::transform_tree::Matrix;

fn read(array: &Array<'_>) -> Result<Option<Matrix>> {
    if array.len() != 16 {
        return Ok(None);
    }
    let mut out = [0.; 16];
    for (i, v) in out.iter_mut().enumerate() {
        let Some(number) = array.get::<Value>(i)?.as_number() else {
            return Ok(None);
        };
        *v = number;
    }
    Ok(Some(out))
}

fn matches(array: &Array<'_>, expected: &Matrix) -> Result<bool> {
    if array.len() != 16 {
        return Ok(false);
    }
    for (i, v) in expected.iter().enumerate() {
        if array.get::<Value>(i)?.as_number().map(f64::to_bits) != Some(v.to_bits()) {
            return Ok(false);
        }
    }
    Ok(true)
}

// The SDK limits this to unparented auto-updating cameras without children
// or a pivot. The exact three.js implementation still handles changes,
// including the scale removal in Camera.updateMatrixWorld.
#[derive(Clone, Copy)]
struct Camera {
    pose: [u64; 10],
    world: Matrix,
    inverse: Matrix,
}

fn pose(camera: &Object<'_>) -> Result<Option<[u64; 10]>> {
    let mut bits = [0; 10];
    let mut i = 0;
    for (name, components) in [
        ("position", &["x", "y", "z"][..]),
        ("scale", &["x", "y", "z"][..]),
        ("quaternion", &["_x", "_y", "_z", "_w"][..]),
    ] {
        let vector: Object = camera.get(name)?;
        for &component in components {
            let Some(value) = vector.get::<_, Value>(component)?.as_number() else {
                return Ok(None);
            };
            bits[i] = value.to_bits();
            i += 1;
        }
    }
    Ok(Some(bits))
}

pub(super) fn bind<'js>(api: &Object<'js>) -> Result<()> {
    let last = Cell::new(None::<Camera>);
    api.set(
        "target_camera",
        Func::from(
            move |camera: Object<'js>,
                  update: Function<'js>,
                  local: Array<'js>,
                  world: Array<'js>,
                  inverse: Array<'js>|
                  -> Result<bool> {
                let pose = pose(&camera)?;
                if let Some(previous) = last.get()
                    && Some(previous.pose) == pose
                    && matches(&local, &previous.world)?
                    && matches(&world, &previous.world)?
                    && matches(&inverse, &previous.inverse)?
                {
                    return Ok(true);
                }
                last.set(None);
                update.call::<_, ()>((This(camera),))?;
                if let (Some(pose), Some(world), Some(inverse)) =
                    (pose, read(&world)?, read(&inverse)?)
                {
                    last.set(Some(Camera {
                        pose,
                        world,
                        inverse,
                    }));
                }
                Ok(false)
            },
        ),
    )?;
    api.set("target_matrices", Func::from(prepare))
}

// Match Matrix4.multiplyMatrices and Matrix3.getNormalMatrix in JS:
// column-major f64, inverse transpose, singular normal matrix becomes zero.
// The float conversion belongs exclusively to the GPU copy.
fn derive(view: &Matrix, model: &Matrix) -> (Matrix, [f64; 9]) {
    let mv: Matrix = std::array::from_fn(|i| {
        let row = i % 4;
        let col = i - row;
        view[row] * model[col]
            + view[row + 4] * model[col + 1]
            + view[row + 8] * model[col + 2]
            + view[row + 12] * model[col + 3]
    });
    let [a, b, c, _, d, e, f, _, g, h, i, ..] = mv;
    let x = i * e - f * h;
    let y = f * g - i * d;
    let z = h * d - e * g;
    let det = a * x + b * y + c * z;
    if det == 0. {
        return (mv, [0.; 9]);
    }
    let inv = 1. / det;
    let normal = [
        x,
        y,
        z,
        c * h - i * b,
        i * a - c * g,
        b * g - h * a,
        f * b - c * e,
        c * d - f * a,
        e * a - b * d,
    ]
    .map(|v| v * inv);
    (mv, normal)
}

fn prepare<'js>(
    view: Array<'js>,
    model: Array<'js>,
    model_view: Array<'js>,
    normal: Array<'js>,
) -> Result<Option<TypedArray<'js, f32>>> {
    let (Some(view), Some(model)) = (read(&view)?, read(&model)?) else {
        return Ok(None);
    };
    if model_view.len() != 16 || normal.len() != 9 {
        return Ok(None);
    }
    let (mv, n) = derive(&view, &model);
    for (i, &value) in mv.iter().enumerate() {
        model_view.set(i, value)?;
    }
    for (i, &value) in n.iter().enumerate() {
        normal.set(i, value)?;
    }
    let mut packed = [0f32; 41];
    packed[..16].copy_from_slice(&model.map(|v| v as f32));
    packed[16..32].copy_from_slice(&mv.map(|v| v as f32));
    packed[32..].copy_from_slice(&n.map(|v| v as f32));
    TypedArray::new_copy(model_view.ctx().clone(), packed).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(script: &str) {
        let runtime = rquickjs::Runtime::new().unwrap();
        let context = rquickjs::Context::full(&runtime).unwrap();
        context.with(|ctx| {
            bind(&ctx.globals()).unwrap();
            assert!(ctx.eval::<bool, _>(script).unwrap());
        });
    }

    #[test]
    fn camera_rechecks_inputs_and_each_exposed_array() {
        check(
            r#"
            const a = new Array(16), b = new Array(16), c = new Array(16);
            const camera = {
                position: {x:0, y:0, z:0}, scale: {x:1, y:1, z:1},
                quaternion: {_x:0, _y:0, _z:0, _w:1}
            };
            let calls = 0;
            function update() {
                calls++;
                a.fill(this.position.x);
                b.fill(this.position.x);
                c.fill(-this.position.x);
            }
            const step = () => target_camera(camera, update, a, b, c);
            const repair = array => {
                array[14] = 40;
                return !step() && step();
            };
            const ok = !step() && step() && repair(a) && repair(b) && repair(c);
            camera.position.x = -0;
            const signed = !step() && Object.is(b[14], -0);
            camera.quaternion._w = 0.99999999999;
            const changed = !step() && step();
            camera.scale.z = 5;
            ok && signed && changed && !step() && step() && calls === 7
        "#,
        );
    }

    #[test]
    fn precise_observable_matrices_and_rounded_compact_copy() {
        check(
            r#"
            const view = [0,1,0,0,-1,0,0,0,0,0,1,0,-2,5,1,1];
            const model = [2,0,0,0,1,3,0,0,2,4,-5,0,1,2,3,1];
            const mv = new Array(16), n = new Array(9);
            const prepare = () => target_matrices(view, model, mv, n);
            const packet = prepare();
            const expected = [0,2,0,0,-3,1,0,0,-4,2,-5,0,-4,6,4,1];
            const normal = [1/6,1/2,1/15,-1/3,-0,4/15,-0,0,-1/5];
            const ok = packet.length === 41 &&
                mv.every((v,i) => Object.is(v, expected[i])) &&
                n.every((v,i) => Object.is(v, normal[i])) &&
                [...model, ...mv, ...n].every((v,i) => Object.is(packet[i], Math.fround(v)));
            mv.fill(98);
            n.fill(98);
            model[0] = 0;
            model[12] = 1.0000000001;
            const singular = prepare();
            const updated = n.every(v => v === 0) && singular[29] === 6 &&
                mv[13] > 6 && packet[0] === 2 && singular[0] === 0;
            model[4] = 'custom';
            ok && updated && prepare() == null
        "#,
        );
    }
}
