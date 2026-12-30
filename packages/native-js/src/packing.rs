//! Interleave ordinary three.js attributes without calling getters per vertex.
use crate::bridge_profile::Uploads as Func;
use rquickjs::{Exception, Object, TypedArray};
use std::collections::HashMap;

fn channel(v: f32, gain: f64) -> u32 {
    (f64::from(v) * gain)
        .clamp(0.0, 1.0)
        .mul_add(65535.0, 0.5)
        .floor() as u32
}

fn interleave(
    positions: &[f32],
    normals: &[f32],
    colors: &[f32],
    uv: &[f32],
    source: &[u32],
    compact: bool,
    hdr: bool,
) -> Result<(Vec<f32>, Vec<u32>), &'static str> {
    let n = positions.len() / 3;
    if n == 0
        || n > 1_048_576
        || n * 3 != positions.len()
        || [normals, colors]
            .iter()
            .any(|a| !a.is_empty() && a.len() != n * 3)
        || (!uv.is_empty() && uv.len() != n * 2)
        || source.is_empty()
        || source.len() > 6_291_456
        || !source.len().is_multiple_of(3)
        || source.iter().any(|&i| i as usize >= n)
    {
        return Err("Invalid native vertex stream");
    }
    let mut data = Vec::with_capacity(8 * if compact { source.len().min(n) } else { n });
    let mut indices = Vec::with_capacity(source.len());
    let gain = if hdr { 0.25 } else { 1.0 };
    let mut push = |i: usize| -> Result<(), &'static str> {
        let k = i * 3;
        data.extend_from_slice(&positions[k..k + 3]);
        if normals.is_empty() || normals[k..k + 3] == [0.; 3] {
            data.extend_from_slice(&[0., 0., 1.]);
        } else {
            data.extend_from_slice(&normals[k..k + 3]);
        }
        if !colors.is_empty() {
            let rgb = &colors[k..k + 3];
            if !rgb.iter().all(|x| x.is_finite()) {
                return Err("Nonfinite vertex color");
            }
            let r = channel(rgb[0], gain);
            let g = channel(rgb[1], gain);
            let b = channel(rgb[2], gain);
            data.extend_from_slice(&[
                (r | ((b & 255) << 16)) as f32,
                (g | ((b >> 8) << 16)) as f32,
            ]);
        } else if !uv.is_empty() {
            data.extend_from_slice(&uv[i * 2..i * 2 + 2]);
        } else {
            data.extend_from_slice(&[0., 0.]);
        }
        Ok(())
    };
    if compact {
        let mut seen = HashMap::with_capacity(source.len().min(n));
        for &i in source {
            let next = seen.len() as u32;
            if let std::collections::hash_map::Entry::Vacant(e) = seen.entry(i) {
                e.insert(next);
                push(i as usize)?;
            }
            indices.push(seen[&i]);
        }
    } else {
        for i in 0..n {
            push(i)?;
        }
        indices.extend_from_slice(source);
    }
    Ok((data, indices))
}
fn pack<'js>(
    p: TypedArray<'js, f32>,
    n: TypedArray<'js, f32>,
    colors: TypedArray<'js, f32>,
    uv: TypedArray<'js, f32>,
    ix: TypedArray<'js, u32>,
    compact: bool,
    hdr: bool,
) -> rquickjs::Result<Object<'js>> {
    let ctx = p.ctx().clone();
    if p.as_raw().is_none()
        || n.as_raw().is_none()
        || colors.as_raw().is_none()
        || uv.as_raw().is_none()
        || ix.as_raw().is_none()
    {
        return Err(Exception::throw_message(&ctx, "Detached vertex stream"));
    }
    let (data, indices) = interleave(
        p.as_ref(),
        n.as_ref(),
        colors.as_ref(),
        uv.as_ref(),
        ix.as_ref(),
        compact,
        hdr,
    )
    .map_err(|e| Exception::throw_message(&ctx, e))?;
    let result = Object::new(ctx.clone())?;
    result.set("data", TypedArray::new(ctx.clone(), data)?)?;
    result.set("indices", TypedArray::new(ctx, indices)?)?;
    Ok(result)
}
pub(super) fn bind(api: &Object<'_>) -> rquickjs::Result<()> {
    api.set("packVertices", Func::from(pack))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compact_in_first_use_order_and_preserve_color_lanes() {
        let p = [1., 0., 0., 2., 0., 0., 3., 0., 0., 4., 0., 0.];
        let (v, i) = interleave(&p, &[], &[0.5; 12], &[], &[3, 0, 3], true, false).unwrap();
        assert_eq!(i, [0, 1, 0]);
        assert_eq!(&v[..8], &[4., 0., 0., 0., 0., 1., 32768., 8421376.]);
        assert_eq!(v[8], 1.);
        let (v, i) = interleave(&p, &[0.; 12], &[], &[0.75; 8], &[3, 0, 3], false, false).unwrap();
        assert_eq!(v.len(), 32);
        assert_eq!(i, [3, 0, 3]);
        assert_eq!(&v[5..8], &[1., 0.75, 0.75]);
        assert!(interleave(&p, &[], &[], &[], &[4, 1, 2], true, false).is_err());
        assert!(interleave(&p, &[], &[f32::NAN; 12], &[], &[0, 1, 2], false, false).is_err());
    }
}
