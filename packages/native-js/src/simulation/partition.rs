use crate::bridge_profile::Simulation as Func;
use rquickjs::{Ctx, Exception, Object, TypedArray};

pub(super) fn create<'js>(
    ctx: Ctx<'js>,
    config: TypedArray<'js, f64>,
    points: TypedArray<'js, f64>,
) -> rquickjs::Result<Object<'js>> {
    if config.as_raw().is_none() || points.as_raw().is_none() {
        return Err(Exception::throw_message(&ctx, "Detached partition data"));
    }
    let index = tide3d_three::partition::PartitionBatch::new(config.as_ref(), points.as_ref())
        .map_err(|e| Exception::throw_message(&ctx, e))?;
    let obj = Object::new(ctx)?;
    obj.set(
        "plan",
        Func::from(move |input: TypedArray<'js, f64>| {
            let ctx = input.ctx().clone();
            if input.as_raw().is_none() {
                return Err(Exception::throw_message(&ctx, "Detached partition view"));
            }
            let out = index
                .changes(input.as_ref())
                .map_err(|e| Exception::throw_message(&ctx, e))?;
            TypedArray::new(ctx, out)
        }),
    )?;
    Ok(obj)
}
