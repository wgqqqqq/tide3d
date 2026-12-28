//! Fixture-only replay for trusted shader sources and render commands.
//! Unlike TIDEGPU1, these snapshots also carry GLSL. Never load untrusted input.
use super::{Frame, Reader, wgpu};
use crate::targets::Targets;
use std::collections::HashMap;

struct Program {
    params: Vec<u32>,
    vertex: String,
    fragment: String,
}
struct Pass {
    id: u32,
    commands: Vec<u32>,
    data: Vec<f32>,
}

pub(super) struct Captured {
    targets: Targets,
    programs: Vec<Program>,
    passes: Vec<Pass>,
    format: Option<wgpu::TextureFormat>,
    pub draws: usize,
    pub instances: usize,
}

impl Reader<'_> {
    fn words(&mut self) -> Result<Vec<u32>, String> {
        Ok(self
            .array(4)?
            .as_chunks::<4>()
            .0
            .iter()
            .copied()
            .map(u32::from_le_bytes)
            .collect())
    }
    fn source(&mut self) -> Result<String, String> {
        let text = self.array(1)?;
        if text.len() > 65536 {
            return Err("Shader too large".into());
        }
        String::from_utf8(text.to_vec()).map_err(|_| "Expected UTF-8 shader".into())
    }
}

impl Captured {
    pub(super) fn new(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        mut r: Reader<'_>,
    ) -> Result<Self, String> {
        let mut targets = Targets::default();
        for _ in 0..r.u32()? {
            targets.buffer(device, r.u32()?, r.array(1)?)?;
        }
        for _ in 0..r.u32()? {
            targets.image(
                device,
                queue,
                [r.u32()?, r.u32()?, r.u32()?, r.u32()?],
                r.array(1)?,
            )?;
        }
        let mut programs = Vec::new();
        let mut lengths = HashMap::new();
        for _ in 0..r.u32()? {
            let params = r.words()?;
            if params.len() < 5
                || params[3] > 8
                || lengths.insert(params[0], 9 + params[3] as usize).is_some()
            {
                return Err("Invalid shader header".into());
            }
            programs.push(Program {
                params,
                vertex: r.source()?,
                fragment: r.source()?,
            });
        }
        let mut passes = Vec::new();
        let mut draws = 0;
        let mut instances = 0usize;
        let count = r.u32()?;
        if !(1..=128).contains(&count) {
            return Err("Invalid pass count".into());
        }
        for i in 0..count {
            let id = r.u32()?;
            if (id == 0) != (i == count - 1) {
                return Err("Expected one final presentation".into());
            }
            let commands = r.words()?;
            let mut rest = &commands[..];
            while let Some(key) = rest.first() {
                let &n = lengths.get(key).ok_or("Unknown program")?;
                let (row, next) = rest.split_at_checked(n).ok_or("Incomplete pass")?;
                draws += 1;
                instances = instances
                    .checked_add(row[6] as usize)
                    .ok_or("Too many instances")?;
                rest = next;
            }
            passes.push(Pass {
                id,
                commands,
                data: r.floats()?,
            });
        }
        if !r.0.is_empty() {
            return Err("Trailing pass data".into());
        }
        let mut out = Self {
            targets,
            programs,
            passes,
            format: None,
            draws,
            instances,
        };
        // Native benchmark targets are RGBA. A window can subsequently
        // request BGRA, which only affects the presentation pipeline.
        out.compile(device, wgpu::TextureFormat::Rgba8Unorm)?;
        Ok(out)
    }
    pub(super) fn count(&self) -> usize {
        self.passes.len()
    }
    fn compile(
        &mut self,
        device: &wgpu::Device,
        format: wgpu::TextureFormat,
    ) -> Result<(), String> {
        if self.format == Some(format) {
            return Ok(());
        }
        for p in &self.programs {
            if self.format.is_none() || p.params[1] == 0 {
                self.targets
                    .program(device, format, &p.vertex, &p.fragment, &p.params)?;
            }
        }
        self.format = Some(format);
        Ok(())
    }
    pub(super) fn draw(&mut self, frame: Frame<'_>) -> Result<(), String> {
        self.compile(frame.device, frame.format)?;
        let (last, prior) = self.passes.split_last().ok_or("No presentation")?;
        for p in prior {
            self.targets.encode_offscreen(
                frame.device,
                frame.queue,
                frame.encoder,
                p.id,
                &p.commands,
                &p.data,
            )?;
        }
        self.targets.draw(frame, 0, &last.commands, &last.data)
    }
}
