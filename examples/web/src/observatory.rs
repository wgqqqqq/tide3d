//! Sample the indirect counters occasionally, without a CPU wait.
use super::{Surface, error, open};
use std::sync::{
    Arc,
    atomic::{AtomicU8, Ordering},
};
use tide3d::{App, SceneRenderer, wgpu};
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;

#[path = "../../common/orbit.rs"]
mod orbit;

#[wasm_bindgen]
pub struct Observatory {
    surface: Surface,
    app: App,
    view: SceneRenderer,
    readback: wgpu::Buffer,
    pending: Option<(Arc<AtomicU8>, usize, u32)>,
    generation: u32,
}

#[wasm_bindgen(js_name=createObservatory)]
pub async fn create(canvas: HtmlCanvasElement) -> Result<Observatory, JsValue> {
    let surface = open(canvas).await?;
    let device = &surface.device;
    let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
    let view = SceneRenderer::new(device);
    let readback = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("Orbit visibility samples"),
        size: 6 * 8,
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    if let Some(e) = scope.pop().await {
        return Err(error(e.to_string()));
    }
    Ok(Observatory {
        surface,
        app: orbit::system(65536),
        view,
        readback,
        pending: None,
        generation: 0,
    })
}

#[wasm_bindgen]
impl Observatory {
    pub fn resize(&mut self, width: u32, height: u32) {
        self.surface.resize(width, height);
    }
    pub fn configure(&mut self, total: u32, lod: f32, driven: bool) -> Result<(), JsValue> {
        if !matches!(total, 4096 | 16384 | 65536)
            || !lod.is_finite()
            || !(0.0..=128.0).contains(&lod)
        {
            return Err(error("Expected a supported population and LOD"));
        }
        if self
            .app
            .scene
            .batches()
            .iter()
            .map(|b| b.instances.len())
            .sum::<usize>()
            != total as usize
        {
            self.app = orbit::system(total as usize);
        }
        self.app.lod_pixels = lod;
        self.app.gpu_driven = driven;
        self.generation = self.generation.wrapping_add(1);
        Ok(())
    }
    pub fn draw(&mut self, yaw: f32, pitch: f32, zoom: f32, sample: bool) -> Result<bool, JsValue> {
        let c = &self.surface.config;
        if c.width == 0 || c.height == 0 {
            return Ok(false);
        }
        orbit::orbit(
            &mut self.app,
            yaw,
            pitch,
            zoom,
            c.width as f32 / c.height as f32,
        );
        let mut copied = false;
        let ok = self.surface.draw(|frame| {
            // Reborrow the host's encoder so the counter copy stays after the draw.
            let target = tide3d::Frame {
                encoder: &mut *frame.encoder,
                ..frame
            };
            self.view.render(target, &mut self.app)?;
            if sample && self.pending.is_none() {
                copied = self.view.copy_draw_counts(frame.encoder, &self.readback);
            }
            Ok(())
        })?;
        if copied {
            let flag = Arc::new(AtomicU8::new(0));
            self.pending = Some((flag.clone(), self.view.stats().batches, self.generation));
            self.readback
                .slice(..)
                .map_async(wgpu::MapMode::Read, move |status| {
                    flag.store(if status.is_ok() { 1 } else { 2 }, Ordering::Release);
                });
        }
        Ok(ok)
    }
    pub fn counts(&mut self) -> Result<Vec<u32>, JsValue> {
        let Some((flag, _, _)) = &self.pending else {
            return Ok(Vec::new());
        };
        match flag.load(Ordering::Acquire) {
            0 => return Ok(Vec::new()),
            1 => {}
            _ => {
                self.pending = None;
                return Err(error("Counter readback failed"));
            }
        }
        let (_, len, epoch) = self.pending.take().unwrap();
        let mut counts = vec![0, 0];
        {
            let bytes = self
                .readback
                .slice(..)
                .get_mapped_range()
                .map_err(|e| error(e.to_string()))?;
            for (i, &b) in bytes[..len * 8].as_chunks::<4>().0.iter().enumerate() {
                counts[i % 2] += u32::from_le_bytes(b);
            }
        }
        self.readback.unmap();
        if epoch != self.generation {
            counts.clear()
        }
        Ok(counts)
    }
    pub fn pending(&self) -> bool {
        self.pending.is_some()
    }
    pub fn driven(&self) -> bool {
        self.view.gpu_driven()
    }
    pub fn stats(&self) -> Vec<u32> {
        let s = self.view.stats();
        vec![
            s.instances as u32,
            s.batches as u32,
            s.draw_calls as u32,
            self.view.uploaded_bytes() as u32,
        ]
    }
    pub fn source(&self, example: u32) -> String {
        match example {
            0 => include_str!("../../hello.rs"),
            1 => include_str!("../../orbit.rs"),
            _ => include_str!("../../common/orbit.rs"),
        }
        .to_owned()
    }
}
