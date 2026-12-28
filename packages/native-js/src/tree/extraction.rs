//! Initial flags use one byte per transform (visible, renderable). Later
//! updates use one u32 per edit (slot << 1 | visible). No retained JS values.
use super::render::State;
use rquickjs::{Exception, Object, Result, TypedArray, function::Func};
use std::{cell::RefCell, rc::Rc};
use tide3d::render_world::{SceneEntry, SceneIndex};

pub(super) fn bind<'js>(api: &Object<'js>, state: Rc<RefCell<State>>) -> Result<()> {
    api.set(
        "extract",
        Func::from(
            move |flags: TypedArray<'js, u8>, edits: TypedArray<'js, u32>| {
                let ctx = flags.ctx().clone();
                let invalid = |msg: &str| Exception::throw_message(&ctx, msg);
                let mut state = state
                    .try_borrow_mut()
                    .map_err(|_| invalid("Reentrant scene extraction"))?;
                if flags.as_raw().is_none() || edits.as_raw().is_none() {
                    return Err(invalid("Detached visibility data"));
                }
                let initial: &[u8] = flags.as_ref();
                let delta: &[u32] = edits.as_ref();
                if !initial.is_empty() {
                    let poses = state
                        .scanner
                        .poses()
                        .ok_or_else(|| invalid("No committed tree"))?;
                    if initial.len() != poses.len()
                        || !delta.is_empty()
                        || initial.iter().any(|&v| v > 3)
                    {
                        return Err(invalid("Invalid visibility flags"));
                    }
                    let entries = poses.iter().zip(initial).map(|(pose, flags)| SceneEntry {
                        parent: pose.parent,
                        visible: flags & 1 != 0,
                        candidate: flags & 2 != 0,
                    });
                    state.scene = Some(SceneIndex::new(entries).map_err(invalid)?);
                } else {
                    let scene = state
                        .scene
                        .as_mut()
                        .ok_or_else(|| invalid("Missing scene index"))?;
                    let changes: Vec<_> = delta
                        .iter()
                        .map(|&v| ((v >> 1) as usize, v & 1 != 0))
                        .collect();
                    scene.update(&changes).map_err(invalid)?;
                }
                let scene = state.scene.as_ref().unwrap();
                let output = Object::new(ctx.clone())?;
                output.set("visited", scene.visible_count())?;
                output.set("slots", TypedArray::new(ctx, scene.candidates().to_vec())?)?;
                Ok(output)
            },
        ),
    )
}
