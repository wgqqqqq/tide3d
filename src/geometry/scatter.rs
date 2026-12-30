//! Compile a static population once. The caller interns its own compatible
//! cell, geometry, material and draw flags into a key. Stable encounter order
//! ensures equal input produces the same instance slots on every host.
use crate::transform_tree::Transform;
use std::collections::HashMap;

/// Input rows are [key, translation xyz, quaternion xyzw, scale xyz, linear rgb].
/// Output runs are [first source index, count, count x 16 matrices, count x 3
/// tints]. A singleton has only the header and retains its original object.
/// No renderer handles, engine objects or borrowed inputs survive this call.
pub fn compile_scatter(input: &[f64]) -> Result<Vec<f32>, &'static str> {
    let (rows, tail) = input.as_chunks::<14>();
    if !tail.is_empty() || rows.len() > 1 << 24 {
        return Err("Invalid static population");
    }
    let mut keys = HashMap::new();
    let mut groups = Vec::<Vec<usize>>::new();
    for (i, row) in rows.iter().enumerate() {
        let key = row[0] as u32;
        if f64::from(key) != row[0]
            || !row.iter().all(|v| v.is_finite())
            || row[8..11].iter().any(|&s| s <= 0.)
            || row[11..].iter().any(|v| !(0.0..=1.).contains(v))
        {
            return Err("Invalid static transform or tint");
        }
        let id = keys.entry(key).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[*id].push(i);
    }
    let mut out = Vec::with_capacity(groups.len() * 2 + rows.len() * 19);
    for ids in groups {
        out.extend([ids[0] as f32, ids.len() as f32]);
        if ids.len() == 1 {
            continue;
        }
        for &index in &ids {
            let r = rows[index];
            let transform = Transform {
                parent: None,
                translation: [r[1], r[2], r[3]],
                quaternion: [r[4], r[5], r[6], r[7]],
                scale: [r[8], r[9], r[10]],
            };
            let matrix = transform.local().map(|v| v as f32);
            if !matrix.iter().all(|v| v.is_finite()) {
                return Err("Static matrix out of range");
            }
            out.extend(matrix);
        }
        for index in ids {
            out.extend(rows[index][11..].iter().map(|&v| v as f32));
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_slots_and_separate_channels() {
        let mut rows = [[7., 2., 3., 4., 0., 0., 0., 1., 2., 3., 4., 1., 0., 0.]; 3];
        rows[1][0] = 5.;
        rows[2][1] = -9.;
        rows[2][11] = 0.5;
        let out = compile_scatter(rows.as_flattened()).unwrap();
        assert_eq!(out.len(), 42);
        assert_eq!(&out[..2], &[0., 2.]);
        assert_eq!(out[2], 2.);
        assert_eq!(out[2 + 16 + 12], -9.);
        assert_eq!(&out[34..], &[1., 0., 0., 0.5, 0., 0., 1., 1.]);
        rows[2][1] = f64::INFINITY;
        assert!(compile_scatter(rows.as_flattened()).is_err());
        assert!(compile_scatter(&[1.]).is_err());
    }
}
