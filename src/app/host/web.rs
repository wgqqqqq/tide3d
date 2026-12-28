use super::*;
use std::{cell::RefCell, rc::Rc};
use wasm_bindgen::{JsCast, prelude::*};
use web_sys::{HtmlCanvasElement, Window};

type Animation = Rc<RefCell<Option<Closure<dyn FnMut(f64)>>>>;

fn report(canvas: &HtmlCanvasElement, message: &str) {
    let _ = canvas.set_attribute("data-error", message);
    if let Some(label) = canvas
        .owner_document()
        .and_then(|d| d.get_element_by_id("error"))
    {
        label.set_text_content(Some(message));
    }
    web_sys::console::error_1(&message.into());
}
fn schedule(window: &Window, callback: &Animation) -> AppResult {
    let callback = callback.borrow();
    let handler = callback.as_ref().ok_or("No animation callback")?;
    window
        .request_animation_frame(handler.as_ref().unchecked_ref())
        .map_err(|e| format!("{e:?}"))?;
    Ok(())
}

// wgpu sets the canvas width/height attributes on configure. A bare canvas
// uses those as CSS dimensions, so the next frame would apply DPR again.
// Only pin an axis if its layout actually followed the backing store.
fn preserve_layout(canvas: &HtmlCanvasElement, before: (i32, i32)) -> AppResult {
    for (axis, original, current, backing) in [
        ("width", before.0, canvas.client_width(), canvas.width()),
        ("height", before.1, canvas.client_height(), canvas.height()),
    ] {
        if current != original && current as u32 == backing {
            canvas
                .style()
                .set_property(axis, &format!("{original}px"))
                .map_err(|e| format!("Cannot size canvas ({e:?})"))?;
        }
    }
    Ok(())
}

async fn start(
    window: Window,
    canvas: HtmlCanvasElement,
    mut app: App,
    mut update: impl FnMut(&mut App, Time) + 'static,
    animated: bool,
) -> AppResult {
    let instance = gpu::Instance::new(gpu::InstanceDescriptor {
        backends: gpu::Backends::BROWSER_WEBGPU,
        ..gpu::InstanceDescriptor::new_without_display_handle()
    });
    let source = instance
        .create_surface(gpu::SurfaceTarget::Canvas(canvas.clone()))
        .map_err(|e| e.to_string())?;
    let mut host = Surface::open(&instance, source).await?;
    let callback: Animation = Rc::new(RefCell::new(None));
    let next = callback.clone();
    let mut clock = Clock::default();
    let mut presented = None;
    let parent = window.clone();
    let output = canvas.clone();
    let mut draw = move |ms: f64| -> AppResult {
        // Static and hidden canvases can receive asynchronous GPU errors too.
        if let Some(message) = host.fault.get() {
            return Err(message.clone());
        }
        let ratio = window.device_pixel_ratio().min(2.);
        let css = (canvas.client_width(), canvas.client_height());
        let width = (f64::from(css.0) * ratio).round() as u32;
        let height = (f64::from(css.1) * ratio).round() as u32;
        let size = (width, height);
        if width == 0 || height == 0 {
            clock.last = None;
            presented = None;
            return Ok(());
        }
        if !animated && presented == Some(size) {
            return Ok(());
        }
        update(&mut app, clock.tick(ms * 0.001, size));
        let outcome = host.draw(&mut app, size)?;
        if presented != Some(size) {
            preserve_layout(&canvas, css)?;
        }
        match outcome {
            Outcome::Presented => {
                if presented != Some(size) {
                    let _ = canvas.set_attribute("data-ready", "true");
                    let _ = canvas.set_attribute(
                        "data-driven",
                        if host.renderer.gpu_driven() {
                            "true"
                        } else {
                            "false"
                        },
                    );
                    let _ = canvas.set_attribute(
                        "data-instances",
                        &host.renderer.stats().instances.to_string(),
                    );
                }
                presented = Some(size);
            }
            Outcome::Retry | Outcome::Idle => presented = None,
            Outcome::Lost => return Err("WebGPU surface lost. Reload the page.".into()),
        }
        Ok(())
    };
    // The RAF callback owns its state only while its canvas remains connected.
    let window = parent.clone();
    *callback.borrow_mut() = Some(Closure::new(move |ms: f64| {
        if !output.is_connected() {
            next.borrow_mut().take();
            return;
        }
        if let Err(e) = draw(ms).and_then(|_| schedule(&window, &next)) {
            report(&output, &e);
            next.borrow_mut().take();
        }
    }));
    let status = schedule(&parent, &callback);
    if status.is_err() {
        callback.borrow_mut().take();
    }
    status
}

pub(in crate::app) fn run(
    app: App,
    update: impl FnMut(&mut App, Time) + 'static,
    animated: bool,
) -> AppResult {
    let window = web_sys::window().ok_or("Missing browser window")?;
    let document = window.document().ok_or("Missing document")?;
    let canvas = document
        .query_selector("canvas")
        .map_err(|e| format!("{e:?}"))?
        .ok_or("Add a canvas element before starting Tide3D")?
        .dyn_into::<HtmlCanvasElement>()
        .map_err(|_| "Expected a canvas")?;
    wasm_bindgen_futures::spawn_local(async move {
        if let Err(e) = start(window, canvas.clone(), app, update, animated).await {
            report(&canvas, &e)
        }
    });
    Ok(())
}
