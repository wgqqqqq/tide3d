//! A topology upload has one byte per slot (kind << 1 | visible) plus an
//! optional 32-bit layer mask. Subsequent packets contain only visibility
//! words (slot << 1 | visible) and [slot, mask] pairs. Rust owns no JS values.
use super::render::State;
use crate::bridge_profile::Tree as Func;
use rquickjs::{Array, Exception, Object, Result, TypedArray, function::Opt};
use std::{cell::RefCell, rc::Rc};
use tide3d::render_world::{SceneEntry, SceneIndex};

pub(super) struct Index {
    scene: SceneIndex,
    kinds: Vec<u8>,
    selected: Vec<u32>,
    scratch: Vec<u32>,
}

// The SDK retains the object list independently of lights and sky. Compare
// source slots in order, returning [old object index, slot << 1 | insert].
// A changed light or sky requires a fresh view. Bound JS array edits even
// when an entire subtree or camera layer switches at once.
fn object_changes(old: &[u32], new: &[u32], kinds: &[u8]) -> Option<Vec<u32>> {
    if old.len() < 16 || kinds.len() > (u32::MAX >> 1) as usize {
        return None;
    }
    let limit = (old.len() / 4).min(16);
    let (mut i, mut j, mut rank) = (0, 0, 0);
    let mut changes = Vec::new();
    while i < old.len() || j < new.len() {
        let a = old.get(i).copied().unwrap_or(u32::MAX);
        let b = new.get(j).copied().unwrap_or(u32::MAX);
        let draw = kinds[a.min(b) as usize] == 1;
        if a != b {
            if !draw || changes.len() == limit * 2 {
                return None;
            }
            changes.extend([rank, (a.min(b) << 1) | u32::from(b < a)]);
        }
        if a <= b {
            i += 1;
            rank += u32::from(draw);
        }
        if b <= a {
            j += 1;
        }
    }
    Some(changes)
}

impl State {
    fn extract(
        &mut self,
        flags: &TypedArray<'_, u8>,
        edits: &TypedArray<'_, u32>,
        view: Option<(&TypedArray<'_, u32>, usize)>,
    ) -> Result<&mut Index> {
        let invalid = |msg: &str| Exception::throw_message(flags.ctx(), msg);
        if flags.as_raw().is_none()
            || edits.as_raw().is_none()
            || view.is_some_and(|(layers, _)| layers.as_raw().is_none())
        {
            return Err(invalid("Detached extraction data"));
        }
        let initial: &[u8] = flags.as_ref();
        let delta: &[u32] = edits.as_ref();
        let layers: &[u32] = view.map_or(&[], |(layers, _)| layers.as_ref());
        let poses = self
            .scanner
            .poses()
            .ok_or_else(|| invalid("No committed tree"))?;
        if view.is_some_and(|(_, len)| len != poses.len()) {
            return Err(invalid("Mismatched extraction slots"));
        }
        if !initial.is_empty() {
            let max_flag = if view.is_some() { 7 } else { 3 };
            if initial.len() != poses.len()
                || !delta.is_empty()
                || (view.is_some() && layers.len() != initial.len())
                || initial.iter().any(|&v| v > max_flag)
            {
                return Err(invalid("Invalid extraction flags"));
            }
            let entries = poses
                .iter()
                .zip(initial)
                .enumerate()
                .map(|(i, (pose, flags))| {
                    let entry = SceneEntry {
                        parent: pose.parent,
                        visible: flags & 1 != 0,
                        candidate: flags >> 1 != 0,
                    };
                    (entry, layers.get(i).copied().unwrap_or(u32::MAX))
                });
            self.scene = Some(Index {
                scene: SceneIndex::with_layers(entries).map_err(invalid)?,
                selected: Vec::new(),
                scratch: Vec::new(),
                kinds: if view.is_some() {
                    initial.iter().map(|v| v >> 1).collect()
                } else {
                    Vec::new()
                },
            });
        } else {
            let index = self
                .scene
                .as_mut()
                .ok_or_else(|| invalid("Missing scene index"))?;
            let (masks, tail) = layers.as_chunks::<2>();
            if !tail.is_empty() || view.is_some() == index.kinds.is_empty() {
                return Err(invalid("Invalid extraction delta"));
            }
            let changes: Vec<_> = delta
                .iter()
                .map(|&v| ((v >> 1) as usize, v & 1 != 0))
                .collect();
            index
                .scene
                .update_with_layers(&changes, masks)
                .map_err(invalid)?;
        }
        Ok(self.scene.as_mut().unwrap())
    }
}

pub(super) fn bind<'js>(api: &Object<'js>, state: Rc<RefCell<State>>) -> Result<()> {
    let legacy = state.clone();
    api.set(
        "extract",
        Func::from(
            move |flags: TypedArray<'js, u8>, edits: TypedArray<'js, u32>| {
                let ctx = flags.ctx().clone();
                let mut state = legacy
                    .try_borrow_mut()
                    .map_err(|_| Exception::throw_message(&ctx, "Reentrant scene extraction"))?;
                let scene = &state.extract(&flags, &edits, None)?.scene;
                let output = Object::new(ctx.clone())?;
                output.set("visited", scene.visible_count())?;
                output.set("slots", TypedArray::new(ctx, scene.candidates().to_vec())?)?;
                Result::Ok(output)
            },
        ),
    )?;
    api.set(
        "collect",
        Func::from(
            move |nodes: Array<'js>,
                  flags: TypedArray<'js, u8>,
                  edits: TypedArray<'js, u32>,
                  layers: TypedArray<'js, u32>,
                  mask: u32,
                  sparse: Opt<bool>| {
                let ctx = flags.ctx().clone();
                let mut state = state
                    .try_borrow_mut()
                    .map_err(|_| Exception::throw_message(&ctx, "Reentrant scene extraction"))?;
                let index = state.extract(&flags, &edits, Some((&layers, nodes.len())))?;
                let output = Object::new(ctx.clone())?;
                output.set("visited", index.scene.visible_count())?;
                output.set("candidates", index.scene.candidates().len())?;
                index.scratch.clear();
                index.scratch.extend(index.scene.candidates_for(mask));
                if flags.is_empty() && index.scratch == index.selected {
                    // Edits under a hidden parent or a layer change outside
                    // the camera mask need no remapping in QuickJS.
                    return Result::Ok(output);
                }
                if flags.is_empty()
                    && sparse.0 == Some(true)
                    && let Some(changes) =
                        object_changes(&index.selected, &index.scratch, &index.kinds)
                {
                    output.set("changes", TypedArray::new(ctx, changes)?)?;
                    std::mem::swap(&mut index.selected, &mut index.scratch);
                    return Result::Ok(output);
                }
                let objects = Array::new(ctx.clone())?;
                let lights = Array::new(ctx)?;
                let (mut meshes, mut lamps, mut skies) = (0, 0, 0);
                // Read references from the private slot array only. No property
                // reads on objects and no further JS loop to unpack the view.
                for &slot in &index.scratch {
                    let node: Object = nodes.get(slot as usize)?;
                    match index.kinds[slot as usize] {
                        1 => {
                            objects.set(meshes, node)?;
                            meshes += 1;
                        }
                        2 => {
                            lights.set(lamps, node)?;
                            lamps += 1;
                        }
                        3 => {
                            output.set("daylight", node)?;
                            skies += 1;
                        }
                        _ => unreachable!("invalid scene entry"),
                    }
                }
                output.set("objects", objects)?;
                output.set("lights", lights)?;
                output.set("skies", skies)?;
                std::mem::swap(&mut index.selected, &mut index.scratch);
                Result::Ok(output)
            },
        ),
    )
}

#[test]
fn ordered_draw_changes_use_old_ranks_and_leave_lights_out() {
    let mut kinds = [1; 32];
    kinds[1] = 2;
    kinds[2] = 3;
    let old: Vec<_> = (1..=20).collect();
    let mut new: Vec<_> = (0..=20).filter(|i| *i != 3 && *i != 12).collect();
    new.push(21);
    assert_eq!(
        object_changes(&old, &new, &kinds).unwrap(),
        [0, 1, 0, 6, 9, 24, 18, 43]
    );
    assert!(object_changes(&old, &old[1..], &kinds).is_none());
    assert!(object_changes(&old, &old[..10], &kinds).is_none());
    new.retain(|&i| i != 2);
    assert!(object_changes(&old, &new, &kinds).is_none());
}
