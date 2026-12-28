//! One retained view for a native scanner. The SDK submits only edited local
//! bounds. The scanner resolves object identity afresh after each traversal.
use super::scan::Scanner;
use rquickjs::{Exception, Object, Result, TypedArray};
use tide3d::{
    render_world::{Candidate, RenderWorld},
    visibility::Planes,
};

#[derive(Default)]
pub(super) struct State {
    pub scanner: Scanner,
    pub world: RenderWorld,
    pub scene: Option<tide3d::render_world::SceneIndex>,
    changes: Vec<(usize, Candidate)>,
}

impl State {
    pub fn cull<'js>(
        &mut self,
        planes: TypedArray<'js, f64>,
        count: u32,
        edits: TypedArray<'js, f64>,
        view: u32,
    ) -> Result<Object<'js>> {
        let ctx = planes.ctx().clone();
        let invalid = || Exception::throw_message(&ctx, "Invalid render world delta");
        if planes.as_raw().is_none() || edits.as_raw().is_none() {
            return Err(invalid());
        }
        let p: &[f64] = planes.as_ref();
        let e: &[f64] = edits.as_ref();
        let (rows, tail) = e.as_chunks::<7>();
        if !matches!(p.len(), 24 | 48) || !tail.is_empty() || rows.len() > count as usize {
            return Err(invalid());
        }
        let (sets, _): (&[Planes], _) = p.as_chunks::<4>().0.as_chunks::<6>();
        self.changes.clear();
        for &[index, id, x, y, z, r, casts] in rows {
            if index as u32 as f64 != index || id as u32 as f64 != id || !matches!(casts, 0.0 | 1.0)
            {
                return Err(invalid());
            }
            self.changes.push((
                index as usize,
                Candidate {
                    id: id as u32,
                    sphere: [x, y, z, r],
                    casts_shadow: casts != 0.,
                },
            ));
        }
        self.world.use_view(view as usize).map_err(|_| invalid())?;
        self.world
            .update(count as usize, &self.changes)
            .map_err(|_| invalid())?;
        let s = &self.scanner;
        let result = self
            .world
            .select(s.world(), |id| s.slot(id), &sets[0], sets.get(1));
        let out = Object::new(ctx.clone())?;
        out.set("transformed", result.transformed)?;
        out.set("unresolved", result.unresolved)?;
        out.set("mask", TypedArray::new(ctx, result.mask)?)?;
        Ok(out)
    }
}
