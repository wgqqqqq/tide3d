use super::*;
use crate::gameplay::{Input, Key};
use std::{cell::RefCell, rc::Rc};
use wasm_bindgen::{JsCast, prelude::*};
use web_sys::{Event, HtmlCanvasElement, KeyboardEvent, Window};

type Animation = Rc<RefCell<Option<Closure<dyn FnMut(f64)>>>>;

fn button(code: &str) -> Option<Key> {
    Some(match code {
        "KeyW" => Key::KeyW,
        "KeyA" => Key::KeyA,
        "KeyS" => Key::KeyS,
        "KeyD" => Key::KeyD,
        "KeyE" => Key::KeyE,
        "ArrowLeft" => Key::ArrowLeft,
        "ArrowRight" => Key::ArrowRight,
        "ArrowUp" => Key::ArrowUp,
        "ArrowDown" => Key::ArrowDown,
        "Space" => Key::Space,
        "Enter" => Key::Enter,
        "ShiftLeft" => Key::ShiftLeft,
        "ShiftRight" => Key::ShiftRight,
        _ => return None,
    })
}

// The RAF callback owns the bindings. Every exit path breaks the RAF cycle,
// also removing handlers on setup failure and when a canvas is detached.
struct Listener {
    window: Window,
    kind: &'static str,
    callback: Closure<dyn FnMut(Event)>,
}
impl Drop for Listener {
    fn drop(&mut self) {
        let _ = self
            .window
            .remove_event_listener_with_callback(self.kind, self.callback.as_ref().unchecked_ref());
    }
}

enum Change {
    Button(Key, bool),
    Blur,
}
#[derive(Default)]
struct Keyboard {
    changes: Rc<RefCell<Vec<Change>>>,
    listeners: Vec<Listener>,
}

impl Keyboard {
    fn listen(window: &Window) -> Result<Self, String> {
        let mut keyboard = Self::default();
        for kind in ["keydown", "keyup", "blur"] {
            let changes = keyboard.changes.clone();
            let callback = Closure::<dyn FnMut(Event)>::new(move |event: Event| {
                let mut queue = changes.borrow_mut();
                if kind == "blur" {
                    queue.clear();
                    queue.push(Change::Blur);
                    return;
                }
                let Some(event) = event.dyn_ref::<KeyboardEvent>() else {
                    return;
                };
                let Some(key) = button(&event.code()) else {
                    return;
                };
                let down = kind == "keydown";
                if down {
                    if event.ctrl_key()
                        || event.meta_key()
                        || event.alt_key()
                        || event.default_prevented()
                        || event.is_composing()
                    {
                        return;
                    }
                    // Leave page controls and text editing alone. Still process
                    // their key-up events in case focus changed during a hold.
                    if let Some(element) = event
                        .target()
                        .and_then(|el| el.dyn_into::<web_sys::Element>().ok())
                        && !matches!(element.tag_name().as_str(), "BODY" | "CANVAS" | "HTML")
                    {
                        return;
                    }
                    event.prevent_default();
                    if event.repeat() {
                        return;
                    }
                }
                // A hidden tab can pause animation callbacks indefinitely.
                if queue.len() >= 128 {
                    queue.clear();
                    queue.push(Change::Blur);
                }
                queue.push(Change::Button(key, down));
            });
            window
                .add_event_listener_with_callback(kind, callback.as_ref().unchecked_ref())
                .map_err(|e| format!("Could not install {kind} handler ({e:?})"))?;
            keyboard.listeners.push(Listener {
                window: window.clone(),
                kind,
                callback,
            });
        }
        Ok(keyboard)
    }
    fn apply(&self, input: &mut Input) {
        for change in self.changes.borrow_mut().drain(..) {
            match change {
                Change::Button(key, down) => input.key(key, down),
                Change::Blur => input.release_all(),
            }
        }
    }
}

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
    let keyboard = if animated {
        Keyboard::listen(&window)?
    } else {
        Keyboard::default()
    };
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
            keyboard.changes.borrow_mut().clear();
            app.input.release_all();
            clock.last = None;
            presented = None;
            return Ok(());
        }
        if !animated && presented == Some(size) {
            return Ok(());
        }
        keyboard.apply(&mut app.input);
        update(&mut app, clock.tick(ms * 0.001, size));
        app.input.end_frame();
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
