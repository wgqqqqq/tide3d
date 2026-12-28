//! Native comparison shared by macOS, iOS and Android. See tools/compare/platforms.mjs.
#[path = "advanced.rs"]
mod advanced;
#[path = "performance_renderbundle.rs"]
mod bundle;
#[allow(dead_code)]
#[path = "capture.rs"]
pub mod capture;
#[path = "complex.rs"]
pub mod complex;
#[path = "lights_dynamic.rs"]
mod lights;
#[path = "instancing_scatter.rs"]
mod scatter;
#[path = "world_stream.rs"]
mod stream;
#[path = "telemetry.rs"]
mod telemetry;

use serde_json::{Value, json};
use std::{fs, path::Path, time::Instant};
use tide3d::{App, RenderMode, SceneRenderer, wgpu as gpu};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 768,
    height: 512,
    depth_or_array_layers: 1,
};
pub const NAMES: [&str; 3] = [
    "instancing_scatter",
    "performance_renderbundle",
    "lights_dynamic",
];
pub const TICKS: [u32; 3] = [221, 90, 420];
const MODES: [(&str, RenderMode); 3] = [
    ("auto", RenderMode::Auto),
    ("direct", RenderMode::Direct),
    ("gpu", RenderMode::GpuDriven),
];

enum Animation {
    Flowers(Box<scatter::Field>),
    Complex(Box<complex::Animation>),
    Bundle,
    Lights(lights::Lights),
}
pub struct Demo {
    pub name: &'static str,
    pub app: App,
    animation: Animation,
}

impl Demo {
    pub fn load(
        name: &'static str,
        load: impl Fn(&str) -> std::result::Result<Vec<u8>, String>,
    ) -> std::result::Result<Self, String> {
        let (app, animation) = match name {
            "instancing_scatter" => {
                let (app, field) =
                    scatter::create(&load("instancing_scatter.glb")?, &load("Flower.glb")?)?;
                (app, Animation::Flowers(Box::new(field)))
            }
            "performance_renderbundle" => (
                bundle::create(&load("performance_renderbundle.glb")?)?,
                Animation::Bundle,
            ),
            "lights_dynamic" => {
                let (app, orbits) = lights::create(&load("lights_dynamic.glb")?)?;
                (app, Animation::Lights(orbits))
            }
            _ => {
                let bytes = if name == "sponza" {
                    load("sponza.glb")?
                } else {
                    Vec::new()
                };
                let (app, animation) = complex::create(name, &bytes)?;
                (app, Animation::Complex(Box::new(animation)))
            }
        };
        Ok(Self {
            name,
            app,
            animation,
        })
    }
    pub fn update(&mut self, tick: u32) -> std::result::Result<(), String> {
        match &mut self.animation {
            Animation::Flowers(f) => f.frame(&mut self.app, tick),
            Animation::Bundle => bundle::frame(&mut self.app, tick),
            Animation::Lights(l) => l.frame(&mut self.app, tick),
            Animation::Complex(a) => a.frame(&mut self.app, tick)?,
        }
        Ok(())
    }
}

pub struct Replay {
    passes: Vec<Value>,
    rotation: usize,
}

impl Replay {
    // A sweep runs ABC CBA. Rotate the first mode across three sweeps to
    // give each path the same number of cold and warm starting positions.
    pub fn new(rotation: &str) -> std::result::Result<Self, String> {
        let offset = rotation
            .parse::<usize>()
            .ok()
            .filter(|&n| n < MODES.len())
            .ok_or("Expected sweep number 0, 1 or 2")?;
        Ok(Self {
            passes: Vec::new(),
            rotation: offset,
        })
    }

    // Each pass runs between display frames. All blocking polls are outside CPU timing.
    pub fn pass(
        &mut self,
        demo: &mut Demo,
        device: &gpu::Device,
        queue: &gpu::Queue,
        stage: impl Fn(),
        out: &Path,
    ) -> Result<bool> {
        let index = self.passes.len();
        let complex = matches!(demo.animation, Animation::Complex(_));
        let count = if complex { 1 } else { MODES.len() };
        let width = if complex { 4 } else { 12 };
        let total = count * 2;
        let slot = index.min(total - 1 - index);
        let (mode, request) = MODES[(slot + self.rotation) % count];
        let host = capture::Host::on_device(device.clone(), queue.clone());
        let mut view = SceneRenderer::new(device);
        demo.app.set_render_mode(request);
        let mut cpu = Vec::new();
        let mut batches = Vec::new();
        // End the complex run on the first frame in a new terrain cell.
        let mut tick = if complex { 182 } else { 181 };
        for b in 0..10 {
            let begin = Instant::now();
            for _ in 0..width {
                let start = Instant::now();
                demo.update(tick)?;
                let encoder = host.encode(&mut view, &mut demo.app)?;
                stage();
                queue.submit([encoder.finish()]);
                let elapsed = start.elapsed().as_secs_f64() * 1000.;
                if b >= 2 {
                    cpu.push(elapsed);
                }
                tick += 1;
            }
            device.poll(gpu::PollType::wait_indefinitely())?;
            if b >= 2 {
                batches.push(begin.elapsed().as_secs_f64() * 1000. / f64::from(width));
            }
        }
        let stats = view.stats();
        // Read counts for the last tick only after the last timed queue wait.
        let school = match &demo.animation {
            Animation::Complex(a) => a.school(),
            _ => None,
        };
        let visible = if let Some((command, counts)) = complex::counters(device, &view, school)? {
            stage();
            queue.submit([command]);
            let slice = counts.slice(..);
            let (tx, rx) = std::sync::mpsc::channel();
            slice.map_async(gpu::MapMode::Read, move |r| tx.send(r).unwrap());
            device.poll(gpu::PollType::wait_indefinitely())?;
            rx.recv()??;
            let sum = slice
                .get_mapped_range()?
                .as_chunks::<4>()
                .0
                .iter()
                .map(|b| u32::from_le_bytes(*b))
                .sum::<u32>();
            counts.unmap();
            Some(sum)
        } else {
            None
        };
        let details = match &demo.animation {
            Animation::Complex(a) => a.diagnostics(&view),
            _ => Value::Null,
        };
        self.passes
            .push(json!({"details":details,"telemetry":telemetry::sample(),"mode": mode,"driven":view.gpu_driven(),
            "visible":visible,"dispatches":view.frame_graph().visibility_dispatches(), "lastTick":tick-1,
            "path":format!("{:?}",view.frame_graph().path),"classified":view.classified_batches(),
            "cpu":cpu,"batches":batches,"instances":stats.instances,"draws":stats.draw_calls}));
        if index < count {
            for tick in TICKS {
                demo.update(tick)?;
                stage();
                let data = host.capture(&mut view, &mut demo.app)?;
                fs::write(out.join(format!("{}-{mode}-{tick}.rgba", demo.name)), data)?;
            }
        }
        demo.app.set_render_mode(RenderMode::Auto);
        if self.passes.len() == total {
            let info = device.adapter_info();
            let data = json!({"name":demo.name,"rotation":self.rotation,"backend":format!("{:?}",info.backend),"adapter":info.name,"debug":cfg!(debug_assertions),"passes":self.passes});
            let tmp = out.join("replay.tmp");
            fs::write(&tmp, serde_json::to_vec(&data)?)?;
            fs::rename(tmp, out.join(format!("{}.json", demo.name)))?;
            return Ok(true);
        }
        Ok(false)
    }
}
