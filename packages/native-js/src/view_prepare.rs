//! Prepare the GPU camera and the CPU culling planes from one f64 product.
//! The script still owns every public camera and light field.
use super::{Func, Matrix, product, read};
use rquickjs::{Array, Object, Result, Value};
use std::cell::Cell;

fn gpu(mut clip: Matrix, gl: bool) -> Matrix {
    if gl {
        for column in clip.as_chunks_mut::<4>().0 {
            column[2] = (column[2] + column[3]) * 0.5;
        }
    }
    clip
}

// r188 Frustum.setFromProjectionMatrix uses the original coordinate
// system. Converting to [0,1] first would change edge cases in f64.
fn planes(clip: &Matrix, gl: bool) -> [[f64; 4]; 6] {
    [
        (0, false),
        (0, true),
        (1, true),
        (1, false),
        (2, false),
        (2, true),
    ]
    .map(|(row, plus)| {
        let p: [f64; 4] = std::array::from_fn(|i| {
            let column = &clip[i * 4..];
            if !plus {
                column[3] - column[row]
            } else if row == 2 && !gl {
                column[2]
            } else {
                column[3] + column[row]
            }
        });
        let k = 1. / (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt();
        p.map(|v| v * k)
    })
}

fn prepare(
    projection: Array<'_>,
    inverse: Array<'_>,
    gl: bool,
    clip_out: Array<'_>,
    plane_out: Array<'_>,
) -> Result<Option<Vec<f64>>> {
    let (Some(projection), Some(inverse)) = (read(&projection)?, read(&inverse)?) else {
        return Ok(None);
    };
    let clip = product(&projection, &inverse);
    for (i, v) in clip.iter().enumerate() {
        clip_out.set(i, *v)?;
    }
    for (i, [x, y, z, w]) in planes(&clip, gl).into_iter().enumerate() {
        let plane: Object = plane_out.get(i)?;
        let n: Object = plane.get("normal")?;
        n.set("x", x)?;
        n.set("y", y)?;
        n.set("z", z)?;
        plane.set("constant", w)?;
    }
    Ok(Some(gpu(clip, gl).to_vec()))
}

// A single primary directional shadow is eligible. No references to JS
// resources survive the call. Include the *outputs* since camera matrices,
// the bias transform and each frustum plane are mutable via the public API.
#[derive(Clone, Copy, PartialEq)]
struct Shadow {
    scalars: [u64; 33],
    matrices: [[u64; 16]; 6],
    planes: [[u64; 4]; 6],
}

impl Shadow {
    fn capture(
        scalars: &Array<'_>,
        matrices: &Array<'_>,
        planes: &Array<'_>,
    ) -> Result<Option<Self>> {
        let mut snapshot = Self {
            scalars: [0; 33],
            matrices: [[0; 16]; 6],
            planes: [[0; 4]; 6],
        };
        if scalars.len() != snapshot.scalars.len() || matrices.len() != 6 || planes.len() != 6 {
            return Ok(None);
        }
        for (i, bits) in snapshot.scalars.iter_mut().enumerate() {
            let Some(v) = scalars.get::<Value>(i)?.as_number() else {
                return Ok(None);
            };
            *bits = v.to_bits();
        }
        for (i, values) in snapshot.matrices.iter_mut().enumerate() {
            let Some(a) = matrices.get::<Value>(i)?.into_array() else {
                return Ok(None);
            };
            let Some(matrix) = read(&a)? else {
                return Ok(None);
            };
            *values = matrix.map(f64::to_bits);
        }
        for (i, coords) in snapshot.planes.iter_mut().enumerate() {
            let p: Object = planes.get(i)?;
            let n: Object = p.get("normal")?;
            for (dst, (o, k)) in
                coords
                    .iter_mut()
                    .zip([(&n, "x"), (&n, "y"), (&n, "z"), (&p, "constant")])
            {
                let Some(v) = o.get::<_, Value>(k)?.as_number() else {
                    return Ok(None);
                };
                *dst = v.to_bits();
            }
        }
        Ok(Some(snapshot))
    }
}

pub(super) fn bind<'js>(api: &Object<'js>) -> Result<()> {
    api.set("prepare_view", Func::from(prepare))?;
    let last = Cell::new(None::<Shadow>);
    api.set(
        "shadow_projection",
        Func::from(
            move |scalars: Array<'js>,
                  matrices: Array<'js>,
                  planes: Array<'js>,
                  gl: bool,
                  publish: bool|
                  -> Result<Option<Vec<f64>>> {
                let snapshot = Shadow::capture(&scalars, &matrices, &planes)?;
                if publish {
                    last.set(snapshot);
                } else if snapshot != last.get() {
                    return Ok(None);
                }
                let Some(state) = snapshot else {
                    return Ok(None);
                };
                let projection = state.matrices[0].map(f64::from_bits);
                let inverse = state.matrices[1].map(f64::from_bits);
                Ok(Some(gpu(product(&projection, &inverse), gl).to_vec()))
            },
        ),
    )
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
    fn camera_keeps_original_clip_for_culling_and_converts_depth_for_gpu() {
        check(
            r#"
            const make = () => Array.from({length:6}, () => ({normal:{}}));
            const p = [2,0,0,0, 0,3,0,0, 0,0,4,0, 0,0,0,1];
            const v = [1,0,0,0, 0,1,0,0, 0,0,1,0, -1,0,0.125,1];
            const out = [], gl = make(), gpu = make();
            const a = prepare_view(p, v, true, out, gl);
            const b = prepare_view(p, v, false, out, gpu);
            const ok = a[10] === 2 && a[14] === .75 && a[12] === -2 &&
                b[10] === 4 && b[14] === .5 && out.every((x,i) => x === b[i]) &&
                gl[0].normal.x === -1 && gl[0].constant === 1.5 &&
                gl[5].constant === .375 && gpu[5].constant === .125;
            p[0] = 'custom';
            ok && prepare_view(p, v, true, out, gl) == null
        "#,
        );
    }

    #[test]
    fn shadow_rejects_changes_to_inputs_and_mutable_outputs() {
        check(
            r#"
            const fields = new Array(33).fill(1);
            const planes = Array.from({length:6}, () => ({normal:{x:0,y:1,z:0},constant:2}));
            const matrices = Array.from({length:6}, () => [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
            const stamp = (publish=false) => shadow_projection(fields, matrices, planes, true, publish);
            let ok = !stamp() && stamp(true)[10] === .5 && !!stamp();
            for (const array of [fields,...matrices]) {
              for (let i=0;i<array.length;i++) {
                array[i]++;
                ok &&= !stamp();
                array[i]--;
              }
            }
            planes[3].normal.x = -0;
            ok &&= !stamp();
            planes[3].normal.x = 0;
            planes[1].constant++;
            ok && !stamp() && !!stamp(true) && !!stamp()
        "#,
        );
    }
}
