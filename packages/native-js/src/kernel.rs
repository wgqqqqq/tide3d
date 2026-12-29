//! A JS handle owns the resident state. The renderer never retains the JS object.
use crate::Host;
use rquickjs::{Ctx, Exception, Object, TypedArray, function::Func};
use std::{cell::RefCell, rc::Rc};

pub(super) fn bind<'js>(api: &Object<'js>, renderer: &Rc<RefCell<Host>>) -> rquickjs::Result<()> {
    let weak = Rc::downgrade(renderer);
    api.set(
        "create_kernel",
        Func::from(
            move |ctx: Ctx<'js>,
                  shader: String,
                  groups: u32,
                  state: TypedArray<'js, u32>,
                  data: TypedArray<'js, u32>,
                  control: TypedArray<'js, u32>,
                  words: u32| {
                let err = |e: &str| Exception::throw_message(&ctx, e);
                if [&state, &data, &control]
                    .iter()
                    .any(|a| a.as_raw().is_none())
                {
                    return Err(err("Detached kernel seed"));
                }
                let host = weak.upgrade().ok_or_else(|| err("Disposed renderer"))?;
                let mut h = host.borrow_mut();
                let buffers: [&[u32]; 3] = [state.as_ref(), data.as_ref(), control.as_ref()];
                let kernel = h
                    .bridge
                    .create_kernel(&shader, groups, buffers, words)
                    .map_err(|e| err(&e))?;
                h.bytes += buffers
                    .iter()
                    .map(|a| std::mem::size_of_val(*a))
                    .sum::<usize>();
                drop(h);
                let resource = Rc::new(RefCell::new(Some(kernel)));
                let result = Object::new(ctx.clone())?;
                let handle = resource.clone();
                let owner = weak.clone();
                result.set(
                    "submit",
                    Func::from(
                        move |ctx: Ctx, id: u32, slot: u32, count: u32, steps: u32| {
                            let err = |e: &str| Exception::throw_message(&ctx, e);
                            let host = owner.upgrade().ok_or_else(|| err("Disposed renderer"))?;
                            let mut h = host.borrow_mut();
                            let mut slot_ref = handle.borrow_mut();
                            let kernel = slot_ref.as_mut().ok_or_else(|| err("Disposed kernel"))?;
                            let size = h
                                .bridge
                                .run_kernel(kernel, id, slot, count, steps)
                                .map_err(|e| err(&e))?;
                            h.bytes += size;
                            Ok::<_, rquickjs::Error>(size)
                        },
                    ),
                )?;
                let handle = resource.clone();
                let owner = weak.clone();
                result.set(
                    "controls",
                    Func::from(move |ctx: Ctx, words: TypedArray<u32>| {
                        let err = |e: &str| Exception::throw_message(&ctx, e);
                        if words.as_raw().is_none() {
                            return Err(err("Detached kernel controls"));
                        }
                        let host = owner.upgrade().ok_or_else(|| err("Disposed renderer"))?;
                        let data: &[u32] = words.as_ref();
                        handle
                            .borrow()
                            .as_ref()
                            .ok_or_else(|| err("Disposed kernel"))?
                            .controls(data)
                            .map_err(|e| err(&e))?;
                        let mut h = host.borrow_mut();
                        h.bridge.kernel_control(std::mem::size_of_val(data));
                        h.bytes += std::mem::size_of_val(data);
                        Ok::<_, rquickjs::Error>(())
                    }),
                )?;
                let handle = resource.clone();
                let owner = weak.clone();
                result.set(
                    "read",
                    Func::from(move |ctx: Ctx<'js>| {
                        let err = |e: &str| Exception::throw_message(&ctx, e);
                        let host = owner.upgrade().ok_or_else(|| err("Disposed renderer"))?;
                        let words = handle
                            .borrow()
                            .as_ref()
                            .ok_or_else(|| err("Disposed kernel"))?
                            .read()
                            .map_err(|e| err(&e))?;
                        host.borrow_mut().bridge.kernel_observation(words.len() * 4);
                        TypedArray::new(ctx, words)
                    }),
                )?;
                result.set(
                    "free",
                    Func::from(move || {
                        resource.borrow_mut().take();
                    }),
                )?;
                Ok::<_, rquickjs::Error>(result)
            },
        ),
    )
}
