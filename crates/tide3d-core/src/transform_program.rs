//! Affine instance transforms evaluated from immutable rows and absolute time.
use crate::{Instance, Mat4};
use std::array::from_fn;

/// One scalar operation. `Input` selects a column of the current row. All other
/// indices select earlier operations in the same program, starting at zero.
#[derive(Clone, Copy, Debug)]
pub enum TransformOp {
    Constant(f64),
    Time,
    Input(usize),
    Add(usize, usize),
    Sub(usize, usize),
    Mul(usize, usize),
    Div(usize, usize),
    Sin(usize),
    Cos(usize),
    Neg(usize),
    Min(usize, usize),
    Max(usize, usize),
    Sqrt(usize),
    Abs(usize),
}

impl TransformOp {
    /// Verify the topological order and optionally index reverse edges.
    /// Returns the minimum input width.
    pub(crate) fn validate(
        ops: &[Self],
        outputs: &[usize],
        mut link: impl FnMut(usize, usize),
    ) -> Result<usize, &'static str> {
        use TransformOp::*;
        let mut width = 0;
        for (i, &op) in ops.iter().enumerate() {
            match op {
                Constant(x) if x.is_finite() => {}
                Time => {}
                Input(column) => {
                    width = width.max(column.checked_add(1).ok_or("Invalid transform column")?);
                }
                Add(a, b) | Sub(a, b) | Mul(a, b) | Div(a, b) | Min(a, b) | Max(a, b)
                    if a < i && b < i =>
                {
                    link(a, i);
                    if b != a {
                        link(b, i);
                    }
                }
                Sin(a) | Cos(a) | Neg(a) | Sqrt(a) | Abs(a) if a < i => link(a, i),
                _ => return Err("Expected finite constants and backward transform references"),
            }
        }
        if outputs.iter().any(|&i| i >= ops.len()) {
            return Err("Invalid transform output");
        }
        Ok(width)
    }

    // A retained behavior graph evaluates one lane at a time. Matrix batches
    // evaluate a block of rows with the same f64 operations and signed zeros.
    #[inline]
    pub(crate) fn evaluate<const N: usize>(
        self,
        r: &[[f64; N]],
        time: f64,
        input: impl FnOnce(usize) -> [f64; N],
    ) -> [f64; N] {
        use TransformOp::*;
        match self {
            Constant(x) => [x; N],
            Time => [time; N],
            Input(c) => input(c),
            Add(a, b) => from_fn(|k| r[a][k] + r[b][k]),
            Sub(a, b) => from_fn(|k| r[a][k] - r[b][k]),
            Mul(a, b) => from_fn(|k| r[a][k] * r[b][k]),
            Div(a, b) => from_fn(|k| r[a][k] / r[b][k]),
            Sin(a) => r[a].map(f64::sin),
            Cos(a) => r[a].map(f64::cos),
            Neg(a) => r[a].map(|v| -v),
            Min(a, b) => from_fn(|k| minimum(r[a][k], r[b][k])),
            Max(a, b) => from_fn(|k| -minimum(-r[a][k], -r[b][k])),
            Sqrt(a) => r[a].map(f64::sqrt),
            Abs(a) => r[a].map(f64::abs),
        }
    }
}

// Amortize opcode dispatch over several instances while keeping registers
// local to a small block. The last block repeats its final row in unused lanes.
const LANES: usize = 8;
type Block = [f64; LANES];

/// A validated scalar DAG and one immutable row per instance. The only mutable
/// storage is scratch space, so evaluating a previous time needs no rewind.
///
/// ```
/// use tide3d_core::{TransformOp::*, TransformProgram};
/// // One input column per instance. Translate each point along X over time.
/// let mut program = TransformProgram::new(
///     vec![Constant(1.), Constant(0.), Input(0), Time, Add(2, 3)],
///     [0,1,1,4, 1,0,1,1, 1,1,0,1],
///     2, vec![0., 3.],
/// )?;
/// let mut instances = Vec::new();
/// program.write_instances(&mut instances, 0.5, [255; 4], None)?;
/// assert_eq!(instances[1].matrix[12], 3.5);
/// # Ok::<(), &'static str>(())
/// ```
pub struct TransformProgram {
    ops: Vec<TransformOp>,
    outputs: [usize; 12],
    count: usize,
    width: usize,
    attributes: Vec<f64>,
    registers: Vec<Block>,
}

impl TransformProgram {
    /// `outputs` selects the first three rows of a 4x4 matrix in row-major
    /// order. The implicit last row is [0, 0, 0, 1]. Input rows are contiguous,
    /// with width determined by the largest input index plus one (or zero).
    pub fn new(
        ops: Vec<TransformOp>,
        outputs: [usize; 12],
        count: usize,
        attributes: Vec<f64>,
    ) -> Result<Self, &'static str> {
        let width = TransformOp::validate(&ops, &outputs, |_, _| {})?;
        if width.checked_mul(count) != Some(attributes.len())
            || !attributes.iter().all(|x| x.is_finite())
        {
            return Err("Invalid transform attributes");
        }
        Ok(Self {
            registers: vec![[0.; LANES]; ops.len()],
            ops,
            outputs,
            count,
            width,
            attributes,
        })
    }

    /// Replace the staging vector with packed instances. Evaluate at f64
    /// precision, round the local matrix once to f32, then compose the parent
    /// exactly as for a manually authored instance. Invalid results leave the
    /// staging vector empty. No scene or GPU state is modified by this call.
    pub fn write_instances(
        &mut self,
        output: &mut Vec<Instance>,
        time: f64,
        color: [u8; 4],
        parent: Option<Mat4>,
    ) -> Result<(), &'static str> {
        output.clear();
        if !time.is_finite() || parent.is_some_and(|p| !p.is_finite()) {
            return Err("Expected finite transform time and parent");
        }
        output
            .try_reserve(self.count)
            .map_err(|_| "Too many transform instances")?;
        let r = &mut self.registers;
        for start in (0..self.count).step_by(LANES) {
            let len = (self.count - start).min(LANES);
            for (i, &op) in self.ops.iter().enumerate() {
                r[i] = op.evaluate(r, time, |c| {
                    from_fn(|k| self.attributes[(start + k.min(len - 1)) * self.width + c])
                });
            }
            let components = self.outputs.map(|i| &r[i]);
            for k in 0..len {
                let [xx, xy, xz, x, yx, yy, yz, y, zx, zy, zz, z] =
                    components.map(|lane| lane[k] as f32);
                #[rustfmt::skip]
                let local = [
                    xx, yx, zx, 0.,
                    xy, yy, zy, 0.,
                    xz, yz, zz, 0.,
                     x,  y,  z, 1.,
                ];
                let mut instance = Instance {
                    matrix: local,
                    color,
                };
                if let Some(parent) = parent {
                    instance = instance.transformed(parent);
                }
                if !instance.matrix.iter().all(|v| v.is_finite()) {
                    output.clear();
                    return Err("Non-finite transform result");
                }
                output.push(instance);
            }
        }
        Ok(())
    }
}

// Preserve Math.min's NaN propagation and signed-zero ordering. f64::min
// ignores a lone NaN, which would silently hide invalid intermediate values.
fn minimum(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b || (a == b && a.is_sign_negative()) {
        a
    } else {
        b
    }
}

#[cfg(test)]
mod tests {
    use super::{TransformOp::*, *};
    use crate::Vec3;

    #[test]
    fn affine_rows_match_scalar_reference_at_arbitrary_times() {
        // A few complete blocks and a tail. Subtracting the common offset
        // catches early f32 rounding of either the attributes or expressions.
        let count = 2 * LANES + 3;
        let offset = 1e12;
        let rows: Vec<_> = (0..count)
            .flat_map(|i| [offset + 0.25 * i as f64, i as f64 - 7.])
            .collect();
        let mut p = TransformProgram::new(
            vec![
                Constant(0.),
                Constant(1.),
                Input(0),
                Input(1),
                Time,
                Constant(offset),
                Sub(2, 5),
                Add(6, 4),
                Sin(7),
                Cos(7),
                Neg(8),
                Mul(3, 4),
                Div(11, 7),
                Abs(3),
                Sqrt(13),
                Min(3, 1),
                Max(15, 0),
            ],
            [9, 10, 0, 12, 8, 9, 0, 14, 0, 0, 1, 16],
            count,
            rows,
        )
        .unwrap();
        let color = [255, 200, 100, 17];
        let root = Mat4::from_translation(Vec3::X) * Mat4::from_rotation_y(1.2);
        let mut packed = Vec::new();
        for time in [1.125, 5.5, -0.125, 1.125] {
            p.write_instances(&mut packed, time, color, Some(root))
                .unwrap();
            assert_eq!(packed.len(), count);
            for (i, instance) in packed.iter().enumerate() {
                let angle = 0.25 * i as f64 + time;
                let h = i as f64 - 7.;
                let s = angle.sin() as f32;
                let c = angle.cos() as f32;
                let local = Instance {
                    matrix: [
                        c,
                        s,
                        0.,
                        0.,
                        -s,
                        c,
                        0.,
                        0.,
                        0.,
                        0.,
                        1.,
                        0.,
                        (h * time / angle) as f32,
                        h.abs().sqrt() as f32,
                        h.clamp(0., 1.) as f32,
                        1.,
                    ],
                    color,
                };
                assert_eq!(*instance, local.transformed(root));
            }
        }
    }

    #[test]
    fn invalid_references_and_malformed_inputs_are_rejected_before_evaluation() {
        for op in [
            Add(0, 0),
            Sin(1),
            Constant(f64::INFINITY),
            Input(usize::MAX),
        ] {
            assert!(TransformProgram::new(vec![op], [0; 12], 1, vec![]).is_err());
        }
        assert!(TransformProgram::new(vec![Time], [1; 12], 2, vec![]).is_err());
        assert!(TransformProgram::new(vec![Input(1)], [0; 12], 2, vec![0.; 3]).is_err());
        assert!(TransformProgram::new(vec![Input(0)], [0; 12], 1, vec![f64::NAN]).is_err());
    }

    #[test]
    fn invalid_frames_cannot_publish_a_partial_vector_and_can_be_retried() {
        let mut p = TransformProgram::new(
            vec![Input(0), Time, Add(0, 1), Sqrt(2), Min(1, 3)],
            [4; 12],
            2,
            vec![1., -1.],
        )
        .unwrap();
        let mut packed = Vec::new();
        for time in [0.5, f64::NAN, f64::MAX, f64::INFINITY] {
            p.write_instances(&mut packed, 2., [255; 4], None).unwrap();
            assert_eq!(packed.len(), 2);
            assert!(
                p.write_instances(&mut packed, time, [255; 4], None)
                    .is_err()
            );
            assert!(packed.is_empty());
        }
        assert_eq!(minimum(0., -0.).to_bits(), (-0.0f64).to_bits());
    }
}
