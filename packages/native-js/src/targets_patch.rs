//! Detect the changed rectangle on borrowed RGBA8 images, before the caller
//! publishes a new Source version. Empty and dense edits need no pixel copy.
use super::{Ctx, Exception, Func, Host, Object, Rc, RefCell, TypedArray};
use crate::bridge_profile::Canvas;

fn bounds(before: &[u32], after: &[u32], stride: usize) -> Option<[usize; 4]> {
    if before == after {
        return None;
    }
    let (mut x, mut y, mut end_x, mut end_y) = (stride, after.len() / stride, 0, 0);
    for (row, (a, b)) in before
        .chunks_exact(stride)
        .zip(after.chunks_exact(stride))
        .enumerate()
    {
        if a == b {
            continue;
        }
        y = y.min(row);
        end_y = row + 1;
        if let Some(i) = a[..x].iter().zip(b).position(|(u, v)| u != v) {
            x = i;
        }
        if let Some(i) = a[end_x..]
            .iter()
            .zip(&b[end_x..])
            .rposition(|(u, v)| u != v)
        {
            end_x += i + 1;
        }
    }
    Some([x, y, end_x - x, end_y - y])
}

fn diff<'js>(
    ctx: Ctx<'js>,
    before: TypedArray<'js, u32>,
    after: TypedArray<'js, u32>,
    width: u32,
) -> rquickjs::Result<Option<Object<'js>>> {
    let width = width as usize;
    if width == 0
        || after.as_raw().is_none()
        || before.as_raw().is_none()
        || before.len() != after.len()
        || !after.len().is_multiple_of(width)
        || after.len() > 262144
    {
        return Err(Exception::throw_message(&ctx, "Invalid pixel snapshots"));
    }
    let Some([x, y, w, h]) = bounds(before.as_ref(), after.as_ref(), width) else {
        return Ok(None);
    };
    // An empty descriptor tells JS to replace the whole image.
    let patch = Object::new(ctx.clone())?;
    if w * h < after.len() {
        let mut words = Vec::with_capacity(w * h);
        let pixels: &[u32] = after.as_ref();
        for row in y..y + h {
            let start = row * width + x;
            words.extend_from_slice(&pixels[start..start + w]);
        }
        patch.set("x", x)?;
        patch.set("y", y)?;
        patch.set("width", w)?;
        patch.set("pixels", TypedArray::new(ctx, words)?)?;
    }
    Ok(Some(patch))
}

// The SDK owns its bitmap font. Only the selected column bits cross the
// bridge, never a second copy of the atlas. Returning affected rows keeps
// the JS backing array stable without mutating a borrowed typed array.
fn text<'js>(
    ctx: Ctx<'js>,
    pixels: TypedArray<'js, u32>,
    line: TypedArray<'js, i32>,
    bits: TypedArray<'js, u8>,
) -> rquickjs::Result<TypedArray<'js, u32>> {
    if line.as_raw().is_none() {
        return Err(Exception::throw_message(&ctx, "Detached bitmap parameters"));
    }
    let &[stride, mut x, y, scale, gap, italic, word] = line.as_ref() as &[i32] else {
        return Err(Exception::throw_message(&ctx, "Invalid bitmap parameters"));
    };
    if pixels.as_raw().is_none()
        || bits.as_raw().is_none()
        || !(1..=4096).contains(&stride)
        || !(1..=128).contains(&scale)
        || !(0..=65536).contains(&gap)
        || x.unsigned_abs() > 65536
        || y.unsigned_abs() > 65536
        || pixels.len() > 262144
        || !pixels.len().is_multiple_of(stride as usize)
        || bits.len() > 5 * 4096
        || !bits.len().is_multiple_of(5)
    {
        return Err(Exception::throw_message(&ctx, "Invalid bitmap line"));
    }
    let first = y.max(0);
    let end = (pixels.len() as i32 / stride).min(y + 7 * scale);
    if first >= end || x >= stride {
        return TypedArray::new(ctx, Vec::new());
    }
    let source: &[u32] = pixels.as_ref();
    let mut rows = source[(first * stride) as usize..(end * stride) as usize].to_vec();
    let glyphs: &[u8] = bits.as_ref();
    for glyph in glyphs.as_chunks::<5>().0 {
        if x >= stride {
            break;
        }
        for j in 0..7 {
            let skew = if italic != 0 {
                ((6 - j) * scale + 2) / 4
            } else {
                0
            };
            let top = y + j * scale;
            for (i, &bits) in glyph.iter().enumerate() {
                if bits & (1 << j) == 0 {
                    continue;
                }
                let left = x + i as i32 * scale + skew;
                let right = (left + scale).min(stride);
                let left = left.max(0);
                if left >= right {
                    continue;
                }
                for row in top.max(first)..(top + scale).min(end) {
                    let offset = (row - first) * stride;
                    rows[(offset + left) as usize..(offset + right) as usize].fill(word as u32);
                }
            }
        }
        x += 5 * scale + gap;
    }
    TypedArray::new(ctx, rows)
}

pub(super) fn bind(api: &Object<'_>, host: &Rc<RefCell<Host>>) -> rquickjs::Result<()> {
    api.set("pixelPatch", Canvas::from(diff))?;
    api.set("panelText", Canvas::from(text))?;
    let state = host.clone();
    api.set(
        "target_image_patch",
        Func::from(
            move |ctx: Ctx, id: u32, x: u32, y: u32, width: u32, pixels: TypedArray<u32>| {
                let fail = |s: &str| Exception::throw_message(&ctx, s);
                let data = pixels
                    .as_bytes()
                    .ok_or_else(|| fail("Detached pixel patch"))?;
                let mut host = state
                    .try_borrow_mut()
                    .map_err(|_| fail("Reentrant pixel patch"))?;
                if host.pending {
                    return Err(fail("Pixel patch after presentation"));
                }
                let p = &mut host.passes;
                let encoder = p
                    .offscreen
                    .get_or_insert_with(|| p.device.create_command_encoder(&Default::default()));
                p.targets
                    .patch_image(&p.device, encoder, [id, x, y, width], data)
                    .map_err(|e| fail(&e))
            },
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_rectangles_include_alpha_and_ignore_equal_rows() {
        let before = [1; 35];
        let mut after = before;
        assert_eq!(bounds(&before, &after, 7), None);
        after[9] = 0xff000001;
        assert_eq!(bounds(&before, &after, 7), Some([2, 1, 1, 1]));
        after[19] = 4;
        after[28] = 7;
        assert_eq!(bounds(&before, &after, 7), Some([0, 1, 6, 4]));
        after[6] = 9;
        assert_eq!(bounds(&before, &after, 7), Some([0, 0, 7, 5]));
    }

    #[test]
    fn raster_matches_bitmap_fill_clipping_skew_and_subarray_views() {
        let runtime = rquickjs::Runtime::new().unwrap();
        let context = rquickjs::Context::full(&runtime).unwrap();
        context.with(|ctx| {
            ctx.globals().set("text",Canvas::from(text)).unwrap();
            let ok:bool = ctx.eval(r#"
              const bits = new Uint8Array([127,14,252,32,55,10,44,13,7,70]);
              const before = new Uint32Array(401).fill(17).subarray(1);
              let same = true;
              for (const [x,y,s,g,f] of [[-2,-1,2,0,true],[0,0,1,2,false],[16,17,4,3,true],[-3,0,3,2,true],[0,-20,1,2,false]]) {
                const expected = before.slice(), actual = before.slice();
                const words = text(before,new Int32Array([20,x,y,s,g,+f,0xff123456]),bits);
                if (words.length) actual.set(words,Math.max(0,y)*20);
                for (let i=0;i<bits.length;i++) for (let j=0;j<7;j++) {
                    if (!(bits[i] & 1<<j)) continue;
                    const px = x+i*s+Math.floor(i/5)*g+(f ? Math.round((6-j)*s/4):0);
                    const py = y+j*s;
                    for(let yy=py;yy<py+s;yy++) for(let xx=px;xx<px+s;xx++)
                        if(xx>=0&&xx<20&&yy>=0&&yy<20) expected[yy*20+xx]=0xff123456;
                }
                same = same && actual.join()===expected.join() && before.every(v=>v===17);
              }
              same
            "#).unwrap();
            assert!(ok);
        });
    }

    #[test]
    fn sparse_packet_owns_tightly_packed_subarray_pixels() {
        let runtime = rquickjs::Runtime::new().unwrap();
        let context = rquickjs::Context::full(&runtime).unwrap();
        context.with(|ctx| {
            ctx.globals().set("patch", Func::from(diff)).unwrap();
            let ok: bool = ctx
                .eval(
                    r#"
              const a = new Uint32Array(16).subarray(2, 14);
              const b = a.slice();
              const same = patch(a,b,4) == null;
              b[5]=12; b[10]=34;
              const p = patch(a,b,4);
              b.fill(5);
              same && !patch(a,b,4).pixels && p.x===1 && p.y===1 && p.width===2
                && p.pixels.join() === '12,0,0,34'
            "#,
                )
                .unwrap();
            assert!(ok);
        });
    }
}
