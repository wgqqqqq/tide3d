//! One native culling call per scene. Input views are borrowed only for the
//! duration of that call. JS keeps ownership of bounds and world matrices.
use crate::bridge_profile::Tree as Func;
use rquickjs::{Exception, Object, TypedArray};
use tide3d::visibility::{Planes, cull_spheres};

pub(crate) fn bind(api: &Object<'_>) -> rquickjs::Result<()> {
    api.set("cullSpheres", Func::from(cull))
}

fn cull<'js>(
    planes: TypedArray<'js, f64>,
    records: TypedArray<'js, f64>,
) -> rquickjs::Result<TypedArray<'js, u8>> {
    let ctx = planes.ctx().clone();
    let invalid = || Exception::throw_message(&ctx, "Invalid sphere visibility packet");
    if planes.as_raw().is_none() || records.as_raw().is_none() {
        return Err(invalid());
    }
    let data: &[f64] = planes.as_ref();
    let records: &[f64] = records.as_ref();
    let (rows, tail) = records.as_chunks::<21>();
    if !tail.is_empty() || !matches!(data.len(), 24 | 48) {
        return Err(invalid());
    }
    let (planes, _) = data.as_chunks::<4>();
    let (sets, _): (&[Planes], _) = planes.as_chunks::<6>();
    let mask = cull_spheres(&sets[0], sets.get(1), rows);
    TypedArray::new(ctx, mask)
}

#[test]
fn quickjs_visibility_views_and_invalid_lengths() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        assert!(
            ctx.eval::<bool, _>(
                r#"
          const planes=new Float64Array(24);
          planes[0]=-1; planes[3]=1;
          const data=new Float64Array(50);
          const rows=data.subarray(1,43);
          rows[20]=rows[41]=1;
          rows[17]=1;rows[38]=2;
          const mask=cullSpheres(planes,rows);
          let errors=0;
          try{cullSpheres(planes.subarray(0,23),rows)}catch(e){errors++}
          try{cullSpheres(planes,rows.subarray(1))}catch(e){errors++}
          mask instanceof Uint8Array && mask.length===2 && mask[0]===1 && mask[1]===0 && errors===2
        "#
            )
            .unwrap()
        );
    });
}
