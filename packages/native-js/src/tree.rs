//! One stateful native transform tree per SceneSync. Application JS owns the
//! object graph and local TRS. Only edited slots and recomputed matrices cross.
use rquickjs::{Ctx, Exception, Object, TypedArray, function::Func};
use std::cell::RefCell;
use tide3d::transform_tree::{Transform, TransformTree};

pub(crate) fn bind(api: &Object<'_>) -> rquickjs::Result<()> {
    api.set("createTransformTree", Func::from(create))
}

fn create<'js>(ctx: Ctx<'js>) -> rquickjs::Result<Object<'js>> {
    let api = Object::new(ctx)?;
    let tree = RefCell::new(TransformTree::default());
    api.set(
        "update",
        Func::from(move |count: u32, input: TypedArray<'js, f64>| {
            let ctx = input.ctx().clone();
            let fail = |reason: &str| Exception::throw_message(&ctx, reason);
            if input.as_raw().is_none() {
                return Err(fail("Detached tree input"));
            }
            let data: &[f64] = input.as_ref();
            let (rows, tail) = data.as_chunks::<12>();
            if !tail.is_empty() || rows.len() > count as usize {
                return Err(fail("Invalid tree packet"));
            }
            let mut changes = Vec::with_capacity(rows.len());
            for &[slot, p, x, y, z, qx, qy, qz, qw, sx, sy, sz] in rows {
                if slot != slot as u32 as f64 || (p != -1. && p != p as u32 as f64) {
                    return Err(fail("Invalid tree slot"));
                }
                changes.push((
                    slot as usize,
                    Transform {
                        parent: (p != -1.).then_some(p as usize),
                        translation: [x, y, z],
                        quaternion: [qx, qy, qz, qw],
                        scale: [sx, sy, sz],
                    },
                ));
            }
            let mut state = tree.borrow_mut();
            state.update(count as usize, &changes).map_err(fail)?;
            let mut result = Vec::with_capacity(state.changed().len() * 33);
            for &slot in state.changed() {
                result.push(slot as f64);
                result.extend_from_slice(state.local(slot).unwrap());
                result.extend_from_slice(state.world(slot).unwrap());
            }
            TypedArray::new(ctx, result)
        }),
    )?;
    Ok(api)
}

#[test]
fn quickjs_sparse_updates() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        assert!(
            ctx.eval::<bool, _>(
                r#"
            const tree=createTransformTree();
            const row=(i,p,x)=>[i,p,x,0,0,0,0,0,1,1,1,1];
            const a=tree.update(2,new Float64Array([...row(0,-1,2),...row(1,0,4)]));
            const b=tree.update(2,new Float64Array());
            const c=tree.update(2,new Float64Array(row(0,-1,5)));
            let caught=false;
            try { tree.update(2,new Float64Array(row(0,1,2))); } catch { caught=true; }
            a.length===66 && a[62]===6 && !b.length && c[62]===9 && caught
        "#
            )
            .unwrap()
        );
    });
}
