use super::Bridge;
use tide3d::platform::browser::{Surface, error, open};
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;

#[wasm_bindgen]
pub struct Backend {
    surface: Surface,
    bridge: Bridge,
}

#[wasm_bindgen]
pub async fn connect(canvas: HtmlCanvasElement) -> Result<Backend, JsValue> {
    let surface = open(canvas).await?;
    let bridge = Bridge::new(&surface.device, &surface.queue);
    Ok(Backend { surface, bridge })
}

#[wasm_bindgen]
impl Backend {
    pub fn upload(
        &mut self,
        id: u32,
        vertices: &[f32],
        indices: Vec<u32>,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
    ) -> Result<(), JsValue> {
        self.bridge
            .upload(id, vertices, indices, width, height, rgba)
            .map_err(error)
    }
    pub fn remove(&mut self, id: u32) {
        self.bridge.remove(id);
    }
    pub fn sync(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f32],
        transforms: &[f32],
        colors: &[f32],
    ) -> Result<usize, JsValue> {
        self.bridge
            .sync(id, slot, parent, transforms, colors)
            .map_err(error)
    }
    pub fn render(
        &mut self,
        width: u32,
        height: u32,
        view: &[f32],
        palette: &[f32],
    ) -> Result<bool, JsValue> {
        self.surface.resize(width, height);
        self.surface
            .draw(|frame| self.bridge.draw(frame, view, palette))
    }
    pub fn path(&self) -> String {
        self.bridge.path()
    }
    pub fn draws(&self) -> usize {
        self.bridge.draws()
    }
    pub fn instances(&self) -> usize {
        self.bridge.instances()
    }
    pub fn dispatches(&self) -> u32 {
        self.bridge.dispatches()
    }
    pub fn adapter(&self) -> String {
        self.surface.adapter.clone()
    }
}
