//! One retained palette per live SDK batch. Resolve current matrix values
//! synchronously, including external skeletons and edits to bind inverses.
use crate::Host;
use crate::bridge_profile::Uploads as Func;
use rquickjs::{Array, Atom, Ctx, Exception, Function, Object, Result, TypedArray, Value};
use std::{cell::RefCell, rc::Weak};
use tide3d::transform_tree::{Matrix, skin_matrix};

pub(crate) fn bind<'js>(api: &Object<'js>, host: Weak<RefCell<Host>>) -> Result<()> {
    api.set(
        "createSkinPalette",
        Func::from(move |ctx: Ctx<'js>, id: u32| palette(ctx, id, host.clone())),
    )
}

#[derive(Default)]
struct Stream {
    committed: Vec<f32>,
    scratch: Vec<f32>,
}

fn palette<'js>(ctx: Ctx<'js>, id: u32, host: Weak<RefCell<Host>>) -> Result<Function<'js>> {
    let data = RefCell::new(Stream::default());
    Func::function(
        ctx,
        move |rest: TypedArray<'js, f32>,
              bones: Array<'js>,
              inverses: Array<'js>,
              inverse: Object<'js>,
              bind: Object<'js>|
              -> Result<Option<bool>> {
            let ctx = rest.ctx();
            let fail = |msg: &str| Exception::throw_message(ctx, msg);
            let mut stream = data
                .try_borrow_mut()
                .map_err(|_| fail("Reentrant skin update"))?;
            let world = Atom::from_str(ctx.clone(), "matrixWorld")?;
            let storage = Atom::from_str(ctx.clone(), "__tideMatrixStorage")?;
            let elements = Atom::from_str(ctx.clone(), "elements")?;
            let read = |m: Object<'js>| -> Result<Option<Matrix>> {
                let array = match m.get::<_, Value>(storage.clone())?.into_array() {
                    Some(a) => a,
                    None => match m.get::<_, Value>(elements.clone())?.into_array() {
                        Some(a) => a,
                        None => return Ok(None),
                    },
                };
                if array.len() != 16 {
                    return Ok(None);
                }
                let mut result = [0.; 16];
                for (i, v) in result.iter_mut().enumerate() {
                    let Some(x) = array.get::<Value>(i)?.as_number() else {
                        return Ok(None);
                    };
                    *v = x;
                }
                Ok(Some(result))
            };
            let (Some(left), Some(right)) = (read(inverse)?, read(bind)?) else {
                return Ok(None);
            };
            let n = bones.len();
            if n == 0 || n != inverses.len() {
                return Ok(None);
            }
            stream.scratch.clear();
            for i in 0..n {
                let bone: Object = bones.get(i)?;
                let Some(matrix) = read(bone.get(world.clone())?)? else {
                    return Ok(None);
                };
                let Some(offset) = read(inverses.get(i)?)? else {
                    return Ok(None);
                };
                stream
                    .scratch
                    .extend(skin_matrix(&left, &matrix, &offset, &right));
            }
            // A JS getter above may have detached the rest buffer.
            if rest.as_raw().is_none() {
                return Err(fail("Detached skin buffer"));
            }
            if rest.is_empty() && stream.committed == stream.scratch {
                return Ok(Some(false));
            }
            let host = host.upgrade().ok_or_else(|| fail("Expired skin host"))?;
            let mut host = host.try_borrow_mut().map_err(|_| fail("Reentrant draw"))?;
            host.bridge
                .pose(id, rest.as_ref(), &stream.scratch)
                .map_err(|e| fail(&e))?;
            let Stream { committed, scratch } = &mut *stream;
            std::mem::swap(committed, scratch);
            Ok(Some(true))
        },
    )
}
