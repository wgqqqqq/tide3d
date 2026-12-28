//! Same scene sources as the native examples. The comparison harness owns time and input.
use super::{Surface, error, open, relay::stream};
use tide3d::prelude::*;
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;

#[path = "../../common/advanced.rs"]
mod advanced;
#[path = "../../common/performance_renderbundle.rs"]
mod bundle;
#[path = "../../common/complex.rs"]
mod complex;
#[path = "../../common/geometry_cube.rs"]
mod cube;
#[path = "../../common/instancing_dynamic.rs"]
mod dynamic;
#[path = "../../common/lights_dynamic.rs"]
mod lights;
#[path = "../../common/instancing_raycast.rs"]
mod raycast;
#[path = "../../common/instancing_scatter.rs"]
mod scatter;

#[path = "../../common/capture.rs"]
mod capture;
const SIZE: tide3d::wgpu::Extent3d = tide3d::wgpu::Extent3d {
    width: 768,
    height: 512,
    depth_or_array_layers: 1,
};

enum Example {
    Complex(App, Box<complex::Animation>),
    Scatter(App, scatter::Field),
    Bundle(App),
    Lights(App, lights::Lights),
    Cube(App, NodeId),
    Field(App, dynamic::Field),
    Pick(Box<raycast::Raycast>),
}

#[wasm_bindgen]
pub struct Comparison {
    surface: Surface,
    view: SceneRenderer,
    scene: Example,
    probe: Option<(capture::Host, RenderMode)>,
}

#[wasm_bindgen(js_name = createComparison)]
pub async fn create(
    canvas: HtmlCanvasElement,
    name: &str,
    width: u32,
    height: u32,
    rgba: Vec<u8>,
    flower: Vec<u8>,
) -> Result<Comparison, JsValue> {
    let tex = Texture {
        width,
        height,
        rgba,
    };
    let scene = match name {
        "instancing_scatter" => {
            let (app, field) = scatter::create(&tex.rgba, &flower).map_err(error)?;
            Example::Scatter(app, field)
        }
        "performance_renderbundle" => Example::Bundle(bundle::create(&tex.rgba).map_err(error)?),
        "lights_dynamic" => {
            let (app, lights) = lights::create(&tex.rgba).map_err(error)?;
            Example::Lights(app, lights)
        }
        "geometry_cube" => {
            let (app, cube) = cube::create(tex);
            Example::Cube(app, cube)
        }
        "instancing_dynamic" => {
            let (app, field) = dynamic::create(tex);
            Example::Field(app, field)
        }
        "instancing_raycast" => Example::Pick(Box::new(raycast::Raycast::new())),
        _ if complex::NAMES.contains(&name) => {
            let (app, animation) = complex::create(name, &tex.rgba).map_err(error)?;
            Example::Complex(app, Box::new(animation))
        }
        _ => return Err(error("Unknown comparison")),
    };
    let surface = open(canvas).await?;
    let view = SceneRenderer::new(&surface.device);
    Ok(Comparison {
        surface,
        view,
        scene,
        probe: None,
    })
}

#[wasm_bindgen]
impl Comparison {
    pub fn frame(
        &mut self,
        tick: u32,
        x: f32,
        y: f32,
        yaw: f32,
        pitch: f32,
    ) -> Result<i32, JsValue> {
        let s = &self.surface.config;
        let mut id = -1;
        let app = match &mut self.scene {
            Example::Complex(app, animation) => {
                animation.frame(app, tick).map_err(error)?;
                app
            }
            Example::Bundle(app) => {
                bundle::frame(app, tick);
                app
            }
            Example::Lights(app, lights) => {
                lights.frame(app, tick);
                app
            }
            Example::Scatter(app, field) => {
                field.frame(app, tick);
                app
            }
            Example::Cube(app, cube) => {
                cube::frame(app, *cube, tick);
                app
            }
            Example::Field(app, field) => {
                field.frame(app, tick as f32 / 60.);
                app
            }
            Example::Pick(scene) => {
                id = scene
                    .frame(x, y, s.width as f32 / s.height as f32, yaw, pitch)
                    .map_or(-1, |i| i as i32);
                &mut scene.app
            }
        };
        if let Some((target, mode)) = &self.probe {
            app.set_render_mode(*mode);
            let encoder = target
                .encode(&mut self.view, app)
                .map_err(|e| error(e.to_string()))?;
            target.queue.submit([encoder.finish()]);
            return Ok(id);
        }
        if !self.surface.draw(|frame| self.view.render(frame, app))? {
            return Err(error("WebGPU surface unavailable"));
        }
        Ok(id)
    }

    /// Benchmark pages opt into the same offscreen texture as the native hosts.
    pub fn offscreen(&mut self, mode: &str) -> Result<(), JsValue> {
        let mode = match mode {
            "direct" => RenderMode::Direct,
            "auto" => RenderMode::Auto,
            "gpu" => RenderMode::GpuDriven,
            _ => return Err(error("Unknown render mode")),
        };
        self.view = SceneRenderer::new(&self.surface.device);
        self.probe = Some((
            capture::Host::on_device(self.surface.device.clone(), self.surface.queue.clone()),
            mode,
        ));
        Ok(())
    }

    pub fn details(&self) -> String {
        match &self.scene {
            Example::Complex(_, a) => a.diagnostics(&self.view).to_string(),
            _ => String::from("null"),
        }
    }
    pub fn path(&self) -> String {
        format!("{:?}", self.view.frame_graph().path)
    }

    /// Read back the last completed offscreen frame outside the timed region.
    pub async fn pixels(&self) -> Result<Vec<u8>, JsValue> {
        let (target, _) = self
            .probe
            .as_ref()
            .ok_or_else(|| error("No offscreen target"))?;
        let slice = target.copy(target.device.create_command_encoder(&Default::default()));
        Self::map(slice).await?;
        target.pixels().map_err(|e| error(e.to_string()))
    }

    /// The same final-tick visibility counters as the native harness.
    pub async fn visible(&self) -> Result<Option<u32>, JsValue> {
        let school = match &self.scene {
            Example::Complex(_, a) => a.school(),
            _ => None,
        };
        let Some((command, counts)) =
            complex::counters(&self.surface.device, &self.view, school).map_err(error)?
        else {
            return Ok(None);
        };
        self.surface.queue.submit([command]);
        let slice = counts.slice(..);
        Self::map(slice).await?;
        let sum = slice
            .get_mapped_range()
            .map_err(|e| error(e.to_string()))?
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| u32::from_le_bytes(*b))
            .sum();
        counts.unmap();
        Ok(Some(sum))
    }

    async fn map(slice: tide3d::wgpu::BufferSlice<'_>) -> Result<(), JsValue> {
        use tide3d::wgpu as gpu;
        let ready = js_sys::Promise::new(&mut |resolve, reject| {
            slice.map_async(gpu::MapMode::Read, move |result| {
                let _ = match result {
                    Ok(()) => resolve.call0(&JsValue::NULL),
                    Err(e) => reject.call1(&JsValue::NULL, &error(e.to_string())),
                };
            });
        });
        wasm_bindgen_futures::JsFuture::from(ready).await?;
        Ok(())
    }
    pub fn stats(&self) -> Vec<u32> {
        let s = self.view.stats();
        vec![
            s.instances as u32,
            s.draw_calls as u32,
            self.view.uploaded_bytes() as u32,
            u32::from(self.view.gpu_driven()),
            self.view.classified_batches() as u32,
            self.view.frame_graph().visibility_dispatches(),
        ]
    }
}
