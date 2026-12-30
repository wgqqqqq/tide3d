//! The regular draw's palette is retained on the host. A row has exactly the
//! eight values used by render_three. Sparse packets prefix each row with its
//! destination slot, in order. No references into the JS heap survive the call.
use crate::Host;
use crate::bridge_profile::Draw as Func;
use rquickjs::{Ctx, Exception, Object, TypedArray};
use std::{cell::RefCell, rc::Rc};
use tide3d_three::materials::apply;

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
