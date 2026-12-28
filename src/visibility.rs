//! Host-side coarse visibility before material evaluation and mesh uploads.
//! Preserves input order. Instanced draws retain their own GPU visibility path.

/// Inward-facing unit normals and plane constants, camera or shadow.
pub type Planes = [[f64; 4]; 6];

/// Test a local bounding sphere transformed by a column-major world matrix.
/// Keep a shadow caster when either volume sees it. Scaling by the longest
/// basis vector matches three.js Sphere.applyMatrix4 (including under shear).
pub fn visible(
    camera: &Planes,
    shadow: Option<&Planes>,
    [x, y, z, radius]: [f64; 4],
    world: &[f64; 16],
) -> bool {
    intersects(camera, shadow, world_sphere([x, y, z, radius], world))
}

pub(crate) fn world_sphere([x, y, z, radius]: [f64; 4], world: &[f64; 16]) -> [f64; 4] {
    let m = world;
    let w = 1. / (m[3] * x + m[7] * y + m[11] * z + m[15]);
    let transform = |i: usize| (m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12]) * w;
    let (cx, cy, cz) = (transform(0), transform(1), transform(2));
    let scale = |i: usize| m[i] * m[i] + m[i + 1] * m[i + 1] + m[i + 2] * m[i + 2];
    let radius = radius * scale(0).max(scale(4)).max(scale(8)).sqrt();
    [cx, cy, cz, radius]
}

pub(crate) fn intersects(
    camera: &Planes,
    shadow: Option<&Planes>,
    [cx, cy, cz, radius]: [f64; 4],
) -> bool {
    // Invalid or singular projective transforms must not falsely hide a draw.
    if !(cx.is_finite() && cy.is_finite() && cz.is_finite() && radius.is_finite()) {
        return true;
    }
    let intersects = |planes: &Planes| {
        !planes
            .iter()
            .any(|[a, b, c, d]| a * cx + b * cy + c * cz + d < -radius)
    };
    intersects(camera) || shadow.is_some_and(intersects)
}

/// Bulk form for tightly packed host streams, without per-object allocations.
/// Each row is `[center.xyz, radius, casts_shadow, column-major matrix]`.
/// Output contains one byte per row, 1 for retained rows, 0 for culled rows.
pub fn cull_spheres(camera: &Planes, shadow: Option<&Planes>, rows: &[[f64; 21]]) -> Vec<u8> {
    rows.iter()
        .map(|row| {
            let [x, y, z, r, casts, world @ ..] = row;
            let caster = if *casts != 0. { shadow } else { None };
            u8::from(visible(camera, caster, [*x, *y, *z, *r], world))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    const UNIT: Planes = [
        [1., 0., 0., 1.],
        [-1., 0., 0., 1.],
        [0., 1., 0., 1.],
        [0., -1., 0., 1.],
        [0., 0., 1., 1.],
        [0., 0., -1., 1.],
    ];
    fn row(x: f64) -> [f64; 21] {
        let mut r = [0.; 21];
        r[3] = 0.5;
        for k in [5, 10, 15, 20] {
            r[k] = 1.;
        }
        r[17] = x;
        r
    }
    #[test]
    fn camera_and_shadow_keep_order_and_tangencies() {
        let mut caster = row(7.);
        caster[4] = 1.;
        let mut shadow = UNIT;
        shadow[0][3] -= 7.;
        shadow[1][3] += 7.;
        let list = [row(-1.5), row(-1.5000000001), caster, row(7.), row(0.)];
        assert_eq!(cull_spheres(&UNIT, None, &list), [1, 0, 0, 0, 1]);
        assert_eq!(cull_spheres(&UNIT, Some(&shadow), &list), [1, 0, 1, 0, 1]);
        assert!(cull_spheres(&UNIT, None, &[]).is_empty());
    }
    #[test]
    fn center_rotation_nonuniform_scale_and_projective_division() {
        let mut r = row(4.);
        r[5] = 0.;
        r[6] = 1.;
        r[9] = -2.;
        r[10] = 0.;
        r[1] = 1.;
        assert_eq!(cull_spheres(&UNIT, None, &[r]), [1]);
        r[1] = 0.;
        assert_eq!(cull_spheres(&UNIT, None, &[r]), [0]);
        r[20] = 2.;
        assert_eq!(cull_spheres(&UNIT, None, &[r]), [1]);
    }
}
