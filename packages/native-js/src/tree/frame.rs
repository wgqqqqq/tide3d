//! View validation shares the transform scanner with executeWorld. Keep a
//! single list per tree, replace it on a layout change and send just the
//! current camera and optional shadow planes on subsequent frames.
use super::render::State;
use crate::bridge_profile::Validation as Func;
use rquickjs::{Exception, IntoJs, Object, TypedArray, function::Opt};
use std::{cell::RefCell, rc::Rc};
use tide3d::{
    render_world::{FrameMember, update_frame},
    visibility::Planes,
};

fn decode([id, x, y, z, r, flags]: [f64; 6]) -> Option<FrameMember> {
    let bits = flags as u8;
    if id != id as u32 as f64 || flags != bits as f64 || bits > 31 {
        return None;
    }
    Some(FrameMember {
        id: id as u32,
        bounds: (bits & 1 != 0).then_some([x, y, z, r]),
        casts_shadow: bits & 2 != 0,
        selected: bits & 4 != 0,
        mirrored: (bits & 8 != 0).then_some(bits & 16 != 0),
    })
}

pub(super) fn bind<'js>(api: &Object<'js>, tree: Rc<RefCell<State>>) -> rquickjs::Result<()> {
    let members = RefCell::new(Vec::new());
    api.set(
        "matchesFrame",
        Func::from(
            move |planes: TypedArray<'js, f64>, rows: TypedArray<'js, f64>, sparse: Opt<bool>| {
                let error = || Exception::throw_message(planes.ctx(), "Invalid frame layout");
                if planes.as_raw().is_none() || rows.as_raw().is_none() {
                    return Err(error());
                }
                let data: &[f64] = planes.as_ref();
                if !matches!(data.len(), 24 | 48) {
                    return Err(error());
                }
                let (views, _): (&[Planes], _) = data.as_chunks::<4>().0.as_chunks::<6>();
                let rows: &[f64] = rows.as_ref();
                let mut members = members.try_borrow_mut().map_err(|_| error())?;
                if !rows.is_empty() {
                    let (packet, tail) = rows.as_chunks::<6>();
                    if !tail.is_empty() {
                        return Err(error());
                    }
                    members.clear();
                    for &row in packet {
                        let Some(m) = decode(row) else {
                            members.clear();
                            return Err(error());
                        };
                        members.push(m);
                    }
                }
                let state = tree.try_borrow().map_err(|_| error())?;
                let s = &state.scanner;
                let ctx = planes.ctx();
                if members.is_empty() || members.len() > (u32::MAX >> 1) as usize {
                    return false.into_js(ctx);
                }
                // Legacy callers expect a strict boolean. Bound both the return
                // payload and the amount of JS work on abrupt camera changes.
                let budget = if sparse.0 == Some(true) {
                    (members.len() / 4).clamp(1, 256)
                } else {
                    0
                };
                let Some(changes) = update_frame(
                    &mut members,
                    s.world(),
                    |id| s.slot(id),
                    &views[0],
                    views.get(1),
                    budget,
                ) else {
                    return false.into_js(ctx);
                };
                if changes.is_empty() {
                    return true.into_js(ctx);
                }
                // Packed in original membership order: index << 1 | selected.
                let edits: Vec<u32> = changes
                    .into_iter()
                    .map(|change| (change.index as u32) << 1 | u32::from(change.selected))
                    .collect();
                TypedArray::new(ctx.clone(), edits)?.into_js(ctx)
            },
        ),
    )
}

#[test]
fn sparse_bridge_advances_only_on_a_validated_delta() {
    let runtime = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&runtime).unwrap();
    context.with(|ctx| {
        let tree = Rc::new(RefCell::new(State::default()));
        let root: Object = ctx
            .eval(
                r#"({
            id: 12, parent: null, pivot: null, children: [],
            updateMatrixWorld() {}, updateMatrix() {},
            matrixAutoUpdate: true, matrixWorldAutoUpdate: true,
            position: {x:0,y:0,z:0}, scale: {x:-1,y:1,z:1},
            quaternion: {_x:0,_y:0,_z:0,_w:1},
            matrix: {elements: []}, matrixWorld: {elements: []},
        })"#,
            )
            .unwrap();
        tree.borrow_mut()
            .scanner
            .scan(
                root.clone(),
                root.get("updateMatrixWorld").unwrap(),
                root.get("updateMatrix").unwrap(),
                ctx.eval("() => true").unwrap(),
                None,
                false,
            )
            .unwrap()
            .unwrap();
        bind(&ctx.globals(), tree).unwrap();
        assert!(
            ctx.eval::<bool, _>(
                r#"
            const planes = new Float64Array(24);
            const rows = new Float64Array([12, 0, 0, 0, 0.1, 13]);
            const empty = new Float64Array(0);
            const check = () => matchesFrame(planes, empty, true);
            const legacy = matchesFrame(planes, rows);
            const mirror = check();
            const stable = check();
            planes.set([1,0,0,-2]);
            const exit = check();
            const hidden = check();
            planes[3] = 0;
            const enter = check();
            legacy === false && mirror instanceof Uint32Array && mirror.length === 1 &&
                mirror[0] === 1 && stable === true && exit[0] === 0 && hidden === true &&
                enter[0] === 1 && check() === true
        "#
            )
            .unwrap()
        );
    });
}
