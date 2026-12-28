//! One scenario implementation for the desktop, mobile and browser hosts.
#[path = "actor_parade.rs"]
mod actors;
use super::stream;

use serde_json::{Value, json};
use tide3d::{prelude::*, wgpu as gpu};

pub const NAMES: [&str; 3] = ["sponza", "actor_parade", "world_stream"];

pub enum Animation {
    Atrium([u32; 4]),
    Parade(actors::Animation),
    Landscape(Box<stream::Animation>),
}

pub fn create(name: &str, bytes: &[u8]) -> Result<(App, Animation), String> {
    match name {
        "sponza" => {
            let mut app = App::new();
            app.background = 0x91c2e9;
            app.lod_pixels = 0.;
            app.add_light(AmbientLight::new(0xd4e2ff, 0.40))?;
            app.add_light(SunLight::new(0xffe1ba, 3.5).from(-0.34, 0.87, 0.62))?;
            app.add_light(PointLight::new(0xffd096, 30.).at(0., 5.2, 0.).range(13.))?;
            app.load_bytes("Intel Sponza 003", bytes)?;
            let s = app.model_stats();
            let info = [
                s.primitives as u32,
                s.placements as u32,
                s.assets as u32,
                bytes.len() as u32,
            ];
            Ok((app, Animation::Atrium(info)))
        }
        "actor_parade" => actors::create().map(|(app, anim)| (app, Animation::Parade(anim))),
        "world_stream" => {
            stream::create().map(|(app, anim)| (app, Animation::Landscape(Box::new(anim))))
        }
        _ => Err(format!("Unknown workload {name}")),
    }
}

impl Animation {
    pub fn frame(&mut self, app: &mut App, tick: u32) -> Result<(), String> {
        match self {
            Self::Atrium(_) => {
                let t = std::f32::consts::TAU * tick as f32 / 720.;
                let progress = 0.5 - 0.5 * t.cos();
                app.camera = PerspectiveCamera::new(65., 0.1, 100.)
                    .at(-10. + 16. * progress, 1.65 + 0.4 * t.sin(), 0.9 * t.sin())
                    .looking_at(12., 4.4, 0.);
                Ok(())
            }
            Self::Parade(a) => a.frame(app, tick),
            Self::Landscape(a) => a.frame(app, tick),
        }
    }
    pub fn school(&self) -> Option<NodeId> {
        if let Self::Parade(a) = self {
            Some(a.school)
        } else {
            None
        }
    }
    pub fn diagnostics(&self, view: &SceneRenderer) -> Value {
        let metrics = match self {
            Self::Atrium(stats) => *stats,
            Self::Parade(a) => a.metrics(),
            Self::Landscape(a) => a.metrics(),
        };
        let g = view.frame_graph();
        let t = g.terrain;
        json!({
            "metrics":metrics,
            "crowd":{"actors":g.crowd_actors,"draws":g.crowd_draws,"uploaded":view.crowd_uploads().placement_bytes},
            "terrain":{"cells":t.cells,"resident":t.resident,"evicted":t.evicted,
                "bytes":t.uploaded_bytes,"pool":t.pool_bytes,"draws":t.draws,"indirect":t.indirect},
            "visibility":g.visibility_dispatches(),
            "uploaded":view.uploaded_bytes(),
        })
    }
}

/// Return indirect counters for the measured workload. A direct fallback
/// has no counter. Never infer visibility from a submitted draw count.
pub fn counters(
    device: &gpu::Device,
    view: &SceneRenderer,
    school: Option<tide3d::NodeId>,
) -> Result<Option<(gpu::CommandBuffer, gpu::Buffer)>, String> {
    let size = if school.is_some() {
        4
    } else if view.gpu_driven() {
        view.stats().batches as u64 * 8
    } else {
        0
    };
    if size == 0 {
        return Ok(None);
    }
    let counts = device.create_buffer(&gpu::BufferDescriptor {
        label: Some("Comparison visibility"),
        size,
        usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    if let Some(node) = school {
        if !view.copy_crowd_count(node, &mut encoder, &counts) {
            return Ok(None);
        }
    } else if !view.copy_draw_counts(&mut encoder, &counts) {
        return Err("Missing visibility counts".into());
    }
    Ok(Some((encoder.finish(), counts)))
}
