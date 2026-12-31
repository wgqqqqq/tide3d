//! Shared TransformBatch and behavior graph instruction triples.
use tide3d::TransformOp;

pub(crate) fn index(n: f64, limit: usize) -> Result<usize, &'static str> {
    if (0.0..limit as f64).contains(&n) && n.fract() == 0. {
        Ok(n as usize)
    } else {
        Err("Invalid transform index")
    }
}

pub(crate) fn decode(stream: &[f64], limit: usize) -> Result<Vec<TransformOp>, &'static str> {
    use TransformOp::*;
    let (instructions, rest) = stream.as_chunks::<3>();
    if !rest.is_empty() || instructions.is_empty() || instructions.len() > limit {
        return Err("Invalid scalar instruction count");
    }
    let index = |n| index(n, limit);
    let mut ops = Vec::with_capacity(instructions.len());
    for &[code, a, b] in instructions {
        ops.push(match (code, a, b) {
            (0., _, 0.) => Constant(a),
            (1., 0., 0.) => Time,
            (2., _, 0.) => Input(index(a)?),
            (3., _, _) => Add(index(a)?, index(b)?),
            (4., _, _) => Sub(index(a)?, index(b)?),
            (5., _, _) => Mul(index(a)?, index(b)?),
            (6., _, _) => Div(index(a)?, index(b)?),
            (7., _, 0.) => Sin(index(a)?),
            (8., _, 0.) => Cos(index(a)?),
            (9., _, 0.) => Neg(index(a)?),
            (10., _, _) => Min(index(a)?, index(b)?),
            (11., _, _) => Max(index(a)?, index(b)?),
            (12., _, 0.) => Sqrt(index(a)?),
            (13., _, 0.) => Abs(index(a)?),
            _ => return Err("Invalid transform instruction"),
        });
    }
    Ok(ops)
}
