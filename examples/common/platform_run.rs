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
        let total = MODES.len() * 2;
        let slot = index.min(total - 1 - index);
        let (mode, request) = MODES[(slot + self.rotation) % MODES.len()];
        let host = capture::Host::on_device(device.clone(), queue.clone());
        let mut view = SceneRenderer::new(device);
        demo.app.set_render_mode(request);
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
        // Read counts for tick 300 only after the last timed queue wait.
        let visible = if view.gpu_driven() {
            let counts = device.create_buffer(&gpu::BufferDescriptor {
                label: Some("Comparison visibility"),
                size: stats.batches as u64 * 8,
                usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
                mapped_at_creation: false,
            });
            let mut encoder = device.create_command_encoder(&Default::default());
            if !view.copy_draw_counts(&mut encoder, &counts) {
                return Err("Missing visibility counts".into());
            }
            stage();
            queue.submit([encoder.finish()]);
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
        self.passes
            .push(json!({"mode": mode,"driven":view.gpu_driven(),
            "visible":visible,"dispatches":view.frame_graph().instance_dispatches,
            "path":format!("{:?}",view.frame_graph().path),"classified":view.classified_batches(),
            "cpu":cpu,"batches":batches,"instances":stats.instances,"draws":stats.draw_calls}));
        if index < MODES.len() {
            for tick in TICKS {
                demo.update(tick);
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
