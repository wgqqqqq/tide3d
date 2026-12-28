//! Shared typed-array renderer for the browser and embedded JavaScript.
#![forbid(unsafe_code)]
#[cfg(target_arch = "wasm32")]
mod web;

use tide3d::{BatchRenderer, Frame, Mesh, Vertex, prelude::*, wgpu};

pub struct Bridge {
    device: wgpu::Device,
    queue: wgpu::Queue,
    renderer: BatchRenderer,
    settings: App,
    scratch: Vec<Instance>,
}

fn srgb(v: f32) -> u8 {
    let y = if v <= 0.0031308 {
        12.92 * v
    } else {
        1.055 * v.powf(1. / 2.4) - 0.055
    };
    (y * 255.).round() as u8
}

impl Bridge {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Self {
        Self {
            device: device.clone(),
            queue: queue.clone(),
            renderer: BatchRenderer::new(device),
            settings: App::new(),
            scratch: Vec::new(),
        }
    }

    // Cold path. Positions, normals and UVs are interleaved only on a new
    // geometry or a buffer version change. Indices are always 32 bit here.
    pub fn upload(
        &mut self,
        id: u32,
        vertices: &[f32],
        indices: Vec<u32>,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
    ) -> Result<(), String> {
        let (rows, rest) = vertices.as_chunks::<8>();
        if !rest.is_empty() {
            return Err(String::from("Invalid vertex stride"));
        }
        let texture = if width == 0 && height == 0 && rgba.is_empty() {
            None
        } else {
            if width == 0
                || height == 0
                || u64::from(width) * u64::from(height) != (rgba.len() / 4) as u64
                || !rgba.len().is_multiple_of(4)
            {
                return Err(String::from("Expected tightly packed RGBA8 pixels"));
            }
            Some(
                Texture {
                    width,
                    height,
                    rgba,
                }
                .into(),
            )
        };
        let mesh = Mesh {
            vertices: rows
                .iter()
                .map(|&[x, y, z, nx, ny, nz, u, v]| Vertex {
                    position: [x, y, z],
                    normal: [nx, ny, nz],
                    uv: [u, v],
                })
                .collect(),
            indices,
            transform: Mat4::IDENTITY,
            material: tide3d::Material {
                texture,
                ..Default::default()
            },
        };
        self.renderer.upload(&self.device, &self.queue, id, &mesh)
    }

    pub fn remove(&mut self, id: u32) {
        self.renderer.remove(id)
    }

    /// An empty parent means the matrix stream is already in world space.
    /// One JS-to-Wasm call covers a full instanced draw, including RGB tints.
    pub fn sync(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f32],
        transforms: &[f32],
        colors: &[f32],
    ) -> Result<usize, String> {
        let (rows, rest) = transforms.as_chunks::<16>();
        if !rest.is_empty()
            || (!colors.is_empty() && colors.len() != rows.len() * 3)
            || slot >= tide3d::lighting::MAX_MATERIALS as u32
        {
            return Err(String::from("Invalid batch layout or material index"));
        }
        let root = if parent.is_empty() {
            None
        } else {
            Some(Mat4::from_cols_array(
                parent.try_into().map_err(|_| "Invalid parent transform")?,
            ))
        };
        let tint = colors.as_chunks::<3>().0;
        self.scratch.clear();
        self.scratch.reserve(rows.len());
        for (i, row) in rows.iter().enumerate() {
            let matrix = root.map_or(*row, |m| (m * Mat4::from_cols_array(row)).to_cols_array());
            let [r, g, b] = tint.get(i).map_or([255; 3], |v| v.map(srgb));
            self.scratch.push(Instance {
                matrix,
                color: [r, g, b, slot as u8],
            });
        }
        self.renderer
            .sync(&self.device, &self.queue, id, &self.scratch)
            .map(|stats| stats.bytes)
    }

    pub fn draw(&mut self, frame: Frame<'_>, view: &[f32], palette: &[f32]) -> Result<(), String> {
        self.renderer
            .render_three(frame, &mut self.settings, view, palette)
    }
    pub fn path(&self) -> String {
        format!("{:?}", self.renderer.frame_graph().path)
    }
    pub fn draws(&self) -> usize {
        self.renderer.stats().draw_calls
    }
    pub fn instances(&self) -> usize {
        self.renderer.stats().instances
    }
    pub fn dispatches(&self) -> u32 {
        self.renderer.frame_graph().visibility_dispatches()
    }
}
