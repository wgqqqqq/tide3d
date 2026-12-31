//! View validation shares the transform scanner with executeWorld. Keep a
//! single list per tree, replace it on a layout change and send just the
//! changed camera and optional shadow planes on subsequent frames.
use super::render::State;
use crate::bridge_profile::Validation as Func;
use rquickjs::{Exception, IntoJs, Object, TypedArray, function::Opt};
use std::{cell::RefCell, rc::Rc};
use tide3d::{
    render_world::{FrameIndex, FrameMember},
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

// The scanner changes its topology number whenever its id-to-slot map
// changes. Resolve exactly once per layout and topology. FrameMember::id
// is then a local slot, while the original ids remain available to rebind.
#[derive(Default)]
struct Layout {
    ids: Vec<u32>,
    members: Vec<FrameMember>,
    bound: Option<u64>,
}

impl Layout {
    fn replace(&mut self, rows: &[f64]) -> Option<()> {
        self.bound = None;
        self.ids.clear();
        self.members.clear();
        let (packet, tail) = rows.as_chunks::<6>();
        if !tail.is_empty() || packet.len() > (u32::MAX >> 1) as usize {
            return None;
        }
        for &row in packet {
            let Some(member) = decode(row) else {
                self.ids.clear();
                self.members.clear();
                return None;
            };
            self.ids.push(member.id);
            self.members.push(member);
        }
        Some(())
    }

    fn resolve(
        &mut self,
        topology: Option<u64>,
        mut slot: impl FnMut(u32) -> Option<usize>,
    ) -> Option<&mut [FrameMember]> {
        let generation = topology?;
        if self.members.is_empty() {
            return None;
        }
        if self.bound != Some(generation) {
            // Failed lookups (including duplicate ids) must not expose
            // partially rebound slots, even if the old mapping returns.
            self.bound = None;
            for (member, &id) in self.members.iter_mut().zip(&self.ids) {
                member.id = u32::try_from(slot(id)?).ok()?;
            }
            self.bound = Some(generation);
        }
        Some(&mut self.members)
    }
}

pub(super) fn bind<'js>(api: &Object<'js>, tree: Rc<RefCell<State>>) -> rquickjs::Result<()> {
    api.set("retainedPlanes", true)?;
    let layout = RefCell::new((Layout::default(), FrameIndex::default()));
    api.set(
        "matchesFrame",
        Func::from(
            move |planes: TypedArray<'js, f64>, rows: TypedArray<'js, f64>, sparse: Opt<bool>| {
                let error = || Exception::throw_message(planes.ctx(), "Invalid frame layout");
                if planes.as_raw().is_none() || rows.as_raw().is_none() {
                    return Err(error());
                }
                let data: &[f64] = planes.as_ref();
                if !matches!(data.len(), 0 | 24 | 48) {
                    return Err(error());
                }
                let (views, _): (&[Planes], _) = data.as_chunks::<4>().0.as_chunks::<6>();
                let rows: &[f64] = rows.as_ref();
                let mut layout = layout.try_borrow_mut().map_err(|_| error())?;
                let (layout, index) = &mut *layout;
                if !rows.is_empty() {
                    if views.is_empty() {
                        return false.into_js(planes.ctx());
                    }
                    index.reset();
                    layout.replace(rows).ok_or_else(error)?;
                }
                let state = tree.try_borrow().map_err(|_| error())?;
                let s = &state.scanner;
                if layout.bound != s.topology() {
                    index.reset();
                }
                let ctx = planes.ctx();
                let Some(members) = layout.resolve(s.topology(), |id| s.slot(id)) else {
                    return false.into_js(ctx);
                };
                // Legacy callers expect a strict boolean. Bound both the return
                // payload and the amount of JS work on abrupt camera changes.
                let budget = if sparse.0 == Some(true) {
                    (members.len() / 4).clamp(1, 256)
                } else {
                    0
                };
                // Layout replacement and topology edits reset the index above.
                let Some(changes) =
                    index.update_bound(members, &state.world, s.world(), views, budget)
                else {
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
            const reuse = () => matchesFrame(empty, empty, true);
            const cold = reuse();
            const legacy = matchesFrame(planes, rows);
            const rejected = reuse();
            const mirror = check();
            const stable = reuse();
            const invalid = matchesFrame(empty, rows, true);
            planes.set([1,0,0,-2]);
            const exit = check();
            const hidden = reuse();
            planes[3] = 0;
            const enter = check();
            retainedPlanes && !cold && !rejected && !invalid &&
                legacy === false && mirror instanceof Uint32Array && mirror.length === 1 &&
                mirror[0] === 1 && stable === true && exit[0] === 0 && hidden === true &&
                enter[0] === 1 && check() === true
        "#
            )
            .unwrap()
        );
    });
}

#[test]
fn frame_slots_rebind_on_reorder_and_never_reuse_partial_or_replaced_layouts() {
    let mut layout = Layout::default();
    let rows = [12., 0., 0., 0., 1., 13., 49., 0., 0., 0., 1., 13.];
    layout.replace(&rows).unwrap();
    let bind = |id| Some(if id == 12 { 2 } else { 7 });
    let ids = |members: &mut [FrameMember]| [members[0].id, members[1].id];
    assert_eq!(ids(layout.resolve(Some(1), bind).unwrap()), [2, 7]);
    assert_eq!(
        ids(layout
            .resolve(Some(1), |_| panic!("redundant lookup"))
            .unwrap()),
        [2, 7]
    );
    assert!(layout.resolve(None, bind).is_none());
    assert!(
        layout
            .resolve(Some(2), |id| (id == 12).then_some(4))
            .is_none()
    );
    assert_eq!(ids(layout.resolve(Some(1), bind).unwrap()), [2, 7]);
    assert_eq!(
        ids(layout.resolve(Some(3), |id| Some(9 - bind(id)?)).unwrap()),
        [7, 2]
    );
    layout.replace(&rows[..6]).unwrap();
    assert_eq!(layout.resolve(Some(3), bind).unwrap()[0].id, 2);
    assert!(layout.replace(&rows[..7]).is_none());
    assert!(layout.resolve(Some(3), bind).is_none());
}
