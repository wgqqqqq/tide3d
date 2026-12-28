//! Native comparison shared by macOS, iOS and Android. See tools/compare/platforms.mjs.
#[path = "advanced.rs"]
mod advanced;
#[path = "performance_renderbundle.rs"]
mod bundle;
#[allow(dead_code)]
#[path = "capture.rs"]
pub mod capture;
#[path = "lights_dynamic.rs"]
mod lights;
#[path = "instancing_scatter.rs"]
mod scatter;

use serde_json::{Value, json};
use std::{fs, path::Path, time::Instant};
use tide3d::{App, SceneRenderer, wgpu as gpu};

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
const ORDER: [bool; 4] = [true, false, false, true];

enum Animation {
    Flowers(Box<scatter::Field>),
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
        load: impl Fn(&str) -> std::result::Result<Vec<u8>, String>,
    ) -> std::result::Result<[Self; 3], String> {
        let (flowers, field) =
            scatter::create(&load("instancing_scatter.glb")?, &load("Flower.glb")?)?;
        let bundle = bundle::create(&load("performance_renderbundle.glb")?)?;
        let (lights, orbits) = lights::create(&load("lights_dynamic.glb")?)?;
        Ok([
            Self {
                name: NAMES[0],
                app: flowers,
                animation: Animation::Flowers(Box::new(field)),
            },
            Self {
                name: NAMES[1],
                app: bundle,
                animation: Animation::Bundle,
            },
            Self {
                name: NAMES[2],
                app: lights,
                animation: Animation::Lights(orbits),
            },
        ])
    }
    pub fn update(&mut self, tick: u32) {
        match &mut self.animation {
            Animation::Flowers(f) => f.frame(&mut self.app, tick),
            Animation::Bundle => bundle::frame(&mut self.app, tick),
            Animation::Lights(l) => l.frame(&mut self.app, tick),
        }
    }
}

#[derive(Default)]
pub struct Replay {
    passes: Vec<Value>,
}

impl Replay {
    // Each pass runs between display frames. All blocking polls are outside CPU timing.
    pub fn pass(
        &mut self,
        demo: &mut Demo,
        device: &gpu::Device,
        queue: &gpu::Queue,
        stage: impl Fn(),
        out: &Path,
    ) -> Result<bool> {
        let auto = ORDER[self.passes.len()];
        let host = capture::Host::on_device(device.clone(), queue.clone());
        let mut view = SceneRenderer::new(device);
        demo.app.gpu_driven = auto;
        let mut cpu = Vec::new();
        let mut batches = Vec::new();
        let mut tick = 181;
        for b in 0..10 {
            let begin = Instant::now();
            for _ in 0..12 {
                let start = Instant::now();
                demo.update(tick);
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
                batches.push(begin.elapsed().as_secs_f64() * 1000. / 12.);
            }
        }
        let stats = view.stats();
        self.passes.push(
            json!({"mode":if auto{"auto"}else{"direct"},"driven":view.gpu_driven(),
            "cpu":cpu,"batches":batches,"instances":stats.instances,"draws":stats.draw_calls}),
        );
        if self.passes.len() <= 2 {
            let mode = if auto { "auto" } else { "direct" };
            for tick in TICKS {
                demo.update(tick);
                stage();
                let data = host.capture(&mut view, &mut demo.app)?;
                fs::write(out.join(format!("{}-{mode}-{tick}.rgba", demo.name)), data)?;
            }
        }
        demo.app.gpu_driven = true;
        if self.passes.len() == ORDER.len() {
            let info = device.adapter_info();
            let data = json!({"name":demo.name,"backend":format!("{:?}",info.backend),"adapter":info.name,"debug":cfg!(debug_assertions),"passes":self.passes});
            let tmp = out.join("replay.tmp");
            fs::write(&tmp, serde_json::to_vec(&data)?)?;
            fs::rename(tmp, out.join(format!("{}.json", demo.name)))?;
            return Ok(true);
        }
        Ok(false)
    }
}
