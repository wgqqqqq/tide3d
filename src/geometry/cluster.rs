//! Coarse static HLOD. Collapse a cluster of opaque parts to one colored
//! instance batch. No scene nodes, renderer, material IDs or GPU are required.

/// Each input row contains a center, three oriented half axes and a linear RGB
/// tint. The axes may be mirrored. Min size applies to the middle dimension,
/// preserving thin roofs but dropping wires. Always keep a representative.
/// For N retained boxes the output is N column-major 4x4 transforms followed
/// by N RGB tints. Draw one instanced cube spanning [-1, 1] on each axis.
/// A mirrored axis can be negated without changing the box. This keeps the
/// winding consistent across all instances in the same batch.
pub fn cluster_proxy(rows: &[f32], min_size: f32) -> Result<Vec<f32>, &'static str> {
    let (parts, tail) = rows.as_chunks::<15>();
    if parts.is_empty() || !tail.is_empty() || !min_size.is_finite() || min_size < 0.0 {
        return Err("Invalid static cluster or threshold");
    }
    let mut kept = Vec::new();
    let mut largest = (0., &parts[0], 1.);
    for row in parts {
        if !row.iter().all(|x| x.is_finite()) {
            return Err("Non-finite cluster input");
        }
        let [_, x, y, z, _] = vectors(row);
        let mut lengths = [dot(x, x), dot(y, y), dot(z, z)];
        lengths.sort_unstable_by(f32::total_cmp);
        let det = dot(x, cross(y, z));
        if !lengths[2].is_finite() || !det.is_finite() || det == 0. {
            return Err("Degenerate cluster axes");
        }
        let size = lengths[1].sqrt() * 2.;
        if size > largest.0 {
            largest = (size, row, det.signum());
        }
        if size >= min_size {
            kept.push((row, det.signum()));
        }
    }
    if kept.is_empty() {
        kept.push((largest.1, largest.2));
    }
    let count = kept.len();
    let mut result = vec![0.; count * 19];
    let (matrices, colors) = result.split_at_mut(count * 16);
    for (i, (row, sign)) in kept.into_iter().enumerate() {
        let [center, x, y, z, rgb] = vectors(row);
        let matrix = &mut matrices[i * 16..][..16];
        for k in 0..3 {
            let extent = x[k].abs() + y[k].abs() + z[k].abs();
            if !(center[k].abs() + extent).is_finite() {
                return Err("Cluster outside supported range");
            }
            matrix[k] = x[k] * sign;
            matrix[4 + k] = y[k];
            matrix[8 + k] = z[k];
            matrix[12 + k] = center[k];
        }
        matrix[15] = 1.;
        colors[i * 3..][..3].copy_from_slice(&rgb);
    }
    Ok(result)
}

fn vectors(row: &[f32; 15]) -> [[f32; 3]; 5] {
    std::array::from_fn(|i| [row[3 * i], row[3 * i + 1], row[3 * i + 2]])
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross([x, y, z]: [f32; 3], [u, v, w]: [f32; 3]) -> [f32; 3] {
    [y * w - z * v, z * u - x * w, x * v - y * u]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_dominant_silhouette_winding_and_tint() {
        let roof = [
            5., 1., 0., -2., 0., 0., 0., 0.01, 0., 0., 0., 1., 0.5, 0., 1.,
        ];
        let wire = [
            1., 0., 0., 0.01, 0., 0., 0., 0.01, 0., 0., 0., 3., 0., 0., 0.,
        ];
        let rows = [wire, roof].concat();
        let v = cluster_proxy(&rows, 0.5).unwrap();
        assert_eq!(v.len(), 19);
        assert_eq!(cluster_proxy(&rows, 100.).unwrap(), v);
        assert_eq!(&v[..4], &[2., 0., 0., 0.]);
        assert_eq!(&v[12..16], &[5., 1., 0., 1.]);
        assert_eq!(&v[16..], &[0.5, 0., 1.]);
        let both = cluster_proxy(&rows, 0.).unwrap();
        assert_eq!(both.len(), 38);
        assert_eq!(&both[16..32], &v[..16]);
        assert_eq!(&both[32..35], &wire[12..]);
        assert_eq!(&both[35..], &v[16..]);
        assert!(cluster_proxy(&[0.; 15], 0.).is_err());
        assert!(cluster_proxy(&rows[1..], 0.).is_err());
        assert!(cluster_proxy(&rows, f32::NAN).is_err());
    }
}
