//! cargo run --release --locked --example frame_bench > frames.json
//!
//! Serialized host wall time. Every frame waits for queue completion. This
//! intentionally measures single-frame latency rather than pipelined throughput.
mod common;
#[allow(dead_code)]
#[path = "common/game.rs"]
mod game;
#[allow(dead_code)]
#[path = "common/reef.rs"]
mod reef;

use serde_json::{Value, json};
use std::time::{Duration, Instant};
use tide3d::{Frame, Renderer, wgpu as gpu};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: (u32, u32) = (1280, 800);
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;
const WARMUP: usize = 30;
const SAMPLES: usize = 180;
const HZ: f32 = 60.;

struct Host {
    device: gpu::Device,
    queue: gpu::Queue,
    target: gpu::TextureView,
}

struct Sample {
    update: Duration,
    encode_submit: Duration,
    wait: Duration,
    total: Duration,
}

fn percentiles(samples: &[Sample], field: fn(&Sample) -> Duration) -> Value {
    let mut sorted: Vec<_> = samples.iter().map(field).collect();
    sorted.sort_unstable();
    let ms =
        |percent: usize| sorted[(percent * sorted.len()).div_ceil(100) - 1].as_secs_f64() * 1000.;
    json!({"p50":ms(50),"p95":ms(95),"p99":ms(99)})
}

impl Host {
    fn measure<W>(
        &self,
        mut world: W,
        mut update: impl FnMut(&mut W, usize) -> Result<()>,
        mut draw: impl FnMut(&mut W, Frame<'_>) -> Result<()>,
    ) -> Result<Value> {
        let mut samples = Vec::with_capacity(SAMPLES);
        for index in 0..WARMUP + SAMPLES {
            let start = Instant::now();
            update(&mut world, index)?;
            let updated = Instant::now();
            let mut encoder = self.device.create_command_encoder(&Default::default());
            draw(
                &mut world,
                Frame {
                    device: &self.device,
                    queue: &self.queue,
                    target: &self.target,
                    format: FORMAT,
                    size: SIZE,
                    encoder: &mut encoder,
                },
            )?;
            self.queue.submit([encoder.finish()]);
            let submitted = Instant::now();
            self.device.poll(gpu::PollType::wait_indefinitely())?;
            let finished = Instant::now();
            if index >= WARMUP {
                samples.push(Sample {
                    update: updated - start,
                    encode_submit: submitted - updated,
                    wait: finished - submitted,
                    total: finished - start,
                });
            }
        }
        Ok(json!({
            "cpu_update":percentiles(&samples,|s|s.update),
            "encode_submit":percentiles(&samples,|s|s.encode_submit),
            "wait":percentiles(&samples,|s|s.wait),
            "total":percentiles(&samples,|s|s.total),
        }))
    }

    fn fish(&self, gpu: bool) -> Result<Value> {
        let bytes = include_bytes!("data/reef.glb");
        let fish = if gpu {
            reef::Reef::with_gpu(&self.device, &self.queue, bytes)?
        } else {
            reef::Reef::new(&self.device, &self.queue, bytes)?
        };
        if gpu && !fish.gpu_skinning() {
            return Ok(Value::Null);
        }
        let duration = fish.model.duration();
        let triangles = fish
            .model
            .meshes()
            .iter()
            .map(|m| m.indices.len() / 3)
            .sum::<usize>();
        let camera = reef::camera(-0.32, 0.12, 1., SIZE.0 as f32 / SIZE.1 as f32);
        let timing = self.measure(
            fish,
            |fish, i| {
                let time = (i as f32 / HZ) % duration;
                if gpu {
                    fish.model.sample_pose(time)?;
                } else {
                    fish.model.sample(time)?;
                }
                Ok(())
            },
            |fish, frame| {
                if gpu {
                    fish.renderer.update_skinned(
                        frame.queue,
                        frame.encoder,
                        fish.model.meshes(),
                        |i| fish.model.palette(i),
                    )?;
                } else {
                    fish.renderer.update(frame.queue, fish.model.meshes())?;
                }
                fish.renderer.draw(frame, &camera);
                Ok(())
            },
        )?;
        Ok(json!({"triangles":triangles,"clip_seconds":duration,"timing_ms":timing}))
    }

    fn island(&self) -> Result<Value> {
        let mut island = game::Island::new();
        let instances = island.instances().len();
        let mut renderer = Renderer::with_finish(&self.device, common::FINISH);
        let mut tick = 0;
        let timing = self.measure(
            island,
            |game, _| {
                if tick == 0 {
                    game.reset();
                }
                tick = if game.replay_frame(tick) { 0 } else { tick + 1 };
                // Materialize the instance slice before the upload phase.
                game.instances();
                Ok(())
            },
            |game, frame| {
                renderer.sync(frame.device, frame.queue, game.instances());
                renderer.draw(frame, &game.camera());
                Ok(())
            },
        )?;
        Ok(json!({"instances":instances,"motion":"looped steering replay","timing_ms":timing}))
    }
}

fn main() -> Result<()> {
    let instance = gpu::Instance::default();
    let adapter = pollster::block_on(instance.request_adapter(&Default::default()))?;
    let info = adapter.get_info();
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let target = device
        .create_texture(&gpu::TextureDescriptor {
            label: Some("offscreen latency benchmark"),
            size: gpu::Extent3d {
                width: SIZE.0,
                height: SIZE.1,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format: FORMAT,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        })
        .create_view(&Default::default());
    let host = Host {
        device,
        queue,
        target,
    };
    let fish = host.fish(false)?;
    let fish_gpu = host.fish(true)?;
    let island = host.island()?;
    let result = json!({
        "scope":"Serialized offscreen wall time in milliseconds. Each submission waits for completion. No presentation or readback. Wait includes host overhead and is not a GPU timestamp.",
        "cpu_update":"Full CPU deformation, joint sampling for GPU deformation, or game step and instance extraction",
        "encode_submit":"Includes buffer updates, encoding and queue submission",
        "adapter":info.name,
        "backend":format!("{:?}",info.backend),
        "device_type":format!("{:?}",info.device_type),
        "debug_assertions":cfg!(debug_assertions),
        "size":SIZE,"format":format!("{FORMAT:?}"),"color_samples":4,
        "simulation_hz":HZ,"warmup_frames":WARMUP,"measured_frames":SAMPLES,
        "fish":fish,"fish_gpu":fish_gpu,"island":island,
    });
    println!("{}", serde_json::to_string_pretty(&result)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_nearest_rank_in_milliseconds() {
        let samples: Vec<_> = (1..=SAMPLES)
            .rev()
            .map(|i| Sample {
                update: Duration::ZERO,
                encode_submit: Duration::ZERO,
                wait: Duration::ZERO,
                total: Duration::from_millis(i as u64),
            })
            .collect();
        let stats = percentiles(&samples, |s| s.total);
        for (key, expected) in [("p50", 90.), ("p95", 171.), ("p99", 179.)] {
            assert!((stats[key].as_f64().unwrap() - expected).abs() < 1e-6);
        }
    }
}
