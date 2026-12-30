//! The regular draw's palette is retained on the host. A row has exactly the
//! eight values used by render_three. Sparse packets prefix each row with its
//! destination slot, in order. No references into the JS heap survive the call.
use crate::Host;
use crate::bridge_profile::Draw as Func;
use rquickjs::{Ctx, Exception, Object, TypedArray};
use std::{cell::RefCell, rc::Rc};
use tide3d::lighting::MAX_MATERIALS;

fn apply(palette: &mut Vec<f32>, count: f64, edits: &[f32]) -> Result<(), &'static str> {
    let len = count as usize;
    let (rows, tail) = edits.as_chunks::<9>();
    if len > MAX_MATERIALS || count != len as f64 || !tail.is_empty() || rows.len() > len {
        return Err("Invalid material packet");
    }
    // Validate first, including every new slot. Neither a malformed tail nor
    // an incomplete expansion can leave a later frame with a partial palette.
    let mut existing = palette.len() / 8;
    let mut next = 0;
    for row in rows {
        let i = row[0] as usize;
        if row[0] != i as f32 || i < next || i >= len || i > existing {
            return Err("Invalid material edit slot");
        }
        if !row[1..].iter().all(|n| n.is_finite()) {
            return Err("Invalid material values");
        }
        next = i + 1;
        existing = existing.max(next);
    }
    if len > existing {
        return Err("Missing material row");
    }
    palette.resize(8 * len, 0.);
    for row in rows {
        let start = row[0] as usize * 8;
        palette[start..start + 8].copy_from_slice(&row[1..]);
    }
    Ok(())
}

pub(super) fn bind(api: &Object<'_>, host: &Rc<RefCell<Host>>) -> rquickjs::Result<()> {
    // Warm uploads live on the device but are not part of the next presented
    // frame. Never let a warm submission replace a pending native view.
    let state = host.clone();
    let mut suspended = None;
    api.set(
        "warming",
        Func::from(rquickjs::function::MutFn::new(
            move |ctx: Ctx, active: bool| {
                let mut host = state.borrow_mut();
                if active {
                    if suspended.is_some() || host.pending {
                        return Err(Exception::throw_message(
                            &ctx,
                            "Cannot warm while a submission is pending",
                        ));
                    }
                    suspended = Some((host.uploads, host.bytes));
                } else if let Some((uploads, bytes)) = suspended.take() {
                    host.uploads = uploads;
                    host.bytes = bytes;
                }
                Ok::<_, rquickjs::Error>(())
            },
        )),
    )?;
    let state = host.clone();
    api.set(
        "prewarm_pipelines",
        Func::from(
            move |ctx: Ctx, view: TypedArray<f32>, palette: TypedArray<f32>| {
                if view.as_raw().is_none() || palette.as_raw().is_none() {
                    return Err(Exception::throw_message(&ctx, "Detached prewarm packet"));
                }
                let mut host = state.borrow_mut();
                let format = host.passes.format();
                let (made, resident) = host
                    .bridge
                    .prewarm_pipelines(format, view.as_ref(), palette.as_ref())
                    .map_err(|e| Exception::throw_message(&ctx, &e))?;
                Ok::<_, rquickjs::Error>(vec![made, resident])
            },
        ),
    )?;
    // The palette and view stay in Host. A different render submission
    // invalidates every old ticket, even when both views use the same slots.
    let state = host.clone();
    api.set(
        "retained_view",
        Func::from(move || state.borrow().view_revision as f64),
    )?;
    let state = host.clone();
    api.set(
        "render_retained",
        Func::from(move |ctx: Ctx, revision: f64| {
            let err = |message: &str| Exception::throw_message(&ctx, message);
            let mut host = state.try_borrow_mut().map_err(|_| err("Reentrant draw"))?;
            if host.pending {
                return Err(err("Only one render per native frame is supported"));
            }
            if host.view.is_empty() || revision != host.view_revision as f64 {
                return Ok(false);
            }
            host.passes.use_scene();
            host.pending = true;
            Ok(true)
        }),
    )?;
    let state = host.clone();
    api.set(
        "render_materials",
        crate::bridge_profile::Materials::from(
            move |ctx: Ctx, view: TypedArray<f32>, count: f64, edits: TypedArray<f32>| {
                let err = |message: &str| Exception::throw_message(&ctx, message);
                if view.as_raw().is_none() || edits.as_raw().is_none() {
                    return Err(err("Detached material submission"));
                }
                let mut host = state.try_borrow_mut().map_err(|_| err("Reentrant draw"))?;
                if host.pending {
                    return Err(err("Only one render per native frame is supported"));
                }
                apply(&mut host.palette, count, edits.as_ref()).map_err(err)?;
                host.passes.use_scene();
                host.view.clear();
                host.view.extend_from_slice(view.as_ref());
                host.view_revision += 1;
                host.pending = true;
                Ok(true)
            },
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sparse_replacements_growth_and_truncation() {
        let mut palette = vec![1.; 24];
        let mut edits = [2.; 18];
        edits[0] = 1.;
        edits[9] = 3.;
        apply(&mut palette, 4., &edits).unwrap();
        assert_eq!(palette, [[1.; 8], [2.; 8], [1.; 8], [2.; 8]].concat());
        apply(&mut palette, 2., &[]).unwrap();
        assert_eq!(palette, [[1.; 8], [2.; 8]].concat());
        apply(&mut palette, 0., &[]).unwrap();
        assert!(palette.is_empty());
    }

    #[test]
    fn reject_missing_reordered_and_invalid_edits_before_commit() {
        let original = vec![3.; 16];
        let mut palette = original.clone();
        let mut malformed = vec![2.; 18];
        malformed[0] = 0.;
        for (n, packet) in [
            (3., &[][..]),
            (3., &malformed[..8]),
            (3., &malformed[..9]),
            (4., &malformed[..]),
            (2., &malformed[..]),
            (2., &[0.; 18]),
            (2., &[0.5; 9]),
            (2., &[-1.; 9]),
            (f64::NAN, &[]),
            (0.5, &[]),
            (256., &[]),
        ] {
            assert!(apply(&mut palette, n, packet).is_err());
            assert_eq!(palette, original);
        }
        malformed[0] = 1.;
        malformed[9] = 0.;
        assert!(apply(&mut palette, 2., &malformed).is_err());
        malformed[9] = 2.;
        malformed[17] = f32::NAN;
        assert!(apply(&mut palette, 3., &malformed).is_err());
        assert_eq!(palette, original);
    }
}
