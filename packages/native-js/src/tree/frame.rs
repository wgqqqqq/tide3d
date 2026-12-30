//! View validation shares the transform scanner with executeWorld. Keep a
//! single list per tree, replace it on a layout change and send just the
//! current camera and optional shadow planes on subsequent frames.
use super::render::State;
use rquickjs::{Exception, Object, TypedArray, function::Func};
use std::{cell::RefCell, rc::Rc};
use tide3d::{
    render_world::{FrameMember, matches_frame},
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

pub(super) fn bind(api: &Object<'_>, tree: Rc<RefCell<State>>) -> rquickjs::Result<()> {
    let members = RefCell::new(Vec::new());
    api.set(
        "matchesFrame",
        Func::from(move |planes: TypedArray<f64>, rows: TypedArray<f64>| {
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
            Ok::<bool, rquickjs::Error>(
                !members.is_empty()
                    && matches_frame(
                        &members,
                        s.world(),
                        |id| s.slot(id),
                        &views[0],
                        views.get(1),
                    ),
            )
        }),
    )
}
