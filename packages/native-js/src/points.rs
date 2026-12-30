//! The first textured upload can use the ordinary canvas/image loader.
//! Once resident, packed vertices and indices stay on the native side.
use crate::Host;
use crate::bridge_profile::Uploads as Func;
use rquickjs::{Exception, Object, TypedArray};
use std::{
    cell::RefCell,
    rc::{Rc, Weak},
};
use tide3d::render_world::PointView;

pub(crate) fn bind<'js>(api: &Object<'js>, host: Weak<RefCell<Host>>) -> rquickjs::Result<()> {
    api.set(
        "preparePoints",
        Func::from(
            move |p: TypedArray<'js, f32>, settings: TypedArray<'js, f64>| {
                prepare(p, settings, host.clone())
            },
        ),
    )
}

fn prepare<'js>(
    p: TypedArray<'js, f32>,
    settings: TypedArray<'js, f64>,
    host: Weak<RefCell<Host>>,
) -> rquickjs::Result<Object<'js>> {
    let ctx = p.ctx().clone();
    let fail = || Exception::throw_message(&ctx, "Invalid point cloud");
    if p.as_raw().is_none() || settings.as_raw().is_none() {
        return Err(fail());
    }
    let config: &[f64] = settings.as_ref();
    if config.len() != 33 {
        return Err(fail());
    }
    let view = PointView {
        model_view: config[..16].try_into().unwrap(),
        uv: config[16..25].try_into().unwrap(),
        near: config[25],
        far: config[26],
        focal_y: config[27],
        height: config[28],
        size: config[29],
        perspective: config[30] != 0.,
        attenuate: config[31] != 0.,
        flip_y: config[32] != 0.,
    };
    let (data, indices) = view.expand(p.as_ref()).ok_or_else(fail)?;
    let out = Object::new(ctx)?;
    out.set("count", indices.len() / 6)?;
    let quads = Rc::new(RefCell::new(Some((data, indices))));
    let pending = quads.clone();
    out.set(
        "take",
        Func::from(move |ctx: rquickjs::Ctx<'js>| {
            let (v, i) = pending
                .take()
                .ok_or_else(|| Exception::throw_message(&ctx, "Consumed point cloud"))?;
            let out = Object::new(ctx.clone())?;
            out.set("data", TypedArray::new(ctx.clone(), v)?)?;
            out.set("indices", TypedArray::new(ctx, i)?)?;
            Ok::<_, rquickjs::Error>(out)
        }),
    )?;
    out.set(
        "upload",
        Func::from(move |ctx: rquickjs::Ctx<'js>, id: u32, map: u32| {
            let err = |s: &str| Exception::throw_message(&ctx, s);
            let (v, i) = quads.take().ok_or_else(|| err("Consumed point cloud"))?;
            let host = host.upgrade().ok_or_else(|| err("Expired renderer"))?;
            let mut host = host
                .try_borrow_mut()
                .map_err(|_| err("Reentrant point upload"))?;
            host.bridge
                .upload(id, &v, i, 0, 0, Vec::new(), map)
                .map_err(|e| err(&e))?;
            host.uploads += 1;
            Ok::<_, rquickjs::Error>(())
        }),
    )?;
    Ok(out)
}
