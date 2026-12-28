//! Same scene sources as the native examples. The comparison harness owns time and input.
use super::{Surface, error, open};
use tide3d::prelude::*;
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;

#[path = "../../common/advanced.rs"]
mod advanced;
#[path = "../../common/performance_renderbundle.rs"]
mod bundle;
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

enum Example {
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
        _ => return Err(error("Unknown comparison")),
    };
    let surface = open(canvas).await?;
    let view = SceneRenderer::new(&surface.device);
    Ok(Comparison {
        surface,
        view,
        scene,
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
        if !self.surface.draw(|frame| self.view.render(frame, app))? {
            return Err(error("WebGPU surface unavailable"));
        }
        Ok(id)
    }

    pub fn stats(&self) -> Vec<u32> {
        let s = self.view.stats();
        vec![
            s.instances as u32,
            s.draw_calls as u32,
            self.view.uploaded_bytes() as u32,
            u32::from(self.view.gpu_driven()),
        ]
    }
}
