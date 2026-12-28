//! Typed array bridge for host-owned Three.js scene graphs. No example data.
#![cfg(target_arch = "wasm32")]
#![forbid(unsafe_code)]

use tide3d::{
    BatchRenderer, Mesh, Vertex,
    platform::browser::{Surface, error, open},
    prelude::*,
};
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;

type Result<T> = std::result::Result<T, JsValue>;

#[wasm_bindgen]
pub struct Backend {
    surface: Surface,
    renderer: BatchRenderer,
    settings: App,
    slots: Vec<MaterialId>,
    scratch: Vec<Instance>,
}

#[wasm_bindgen]
pub async fn connect(canvas: HtmlCanvasElement) -> Result<Backend> {
    let surface = open(canvas).await?;
    let renderer = BatchRenderer::new(&surface.device);
    Ok(Backend {
        surface,
        renderer,
        settings: App::new(),
        slots: Vec::new(),
        scratch: Vec::new(),
    })
}

fn srgb(v: f32) -> u8 {
    let y = if v <= 0.0031308 {
        12.92 * v
    } else {
        1.055 * v.powf(1. / 2.4) - 0.055
    };
    (y * 255.).round() as u8
}

#[wasm_bindgen]
impl Backend {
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
    ) -> Result<()> {
        let (rows, rest) = vertices.as_chunks::<8>();
        if !rest.is_empty() {
            return Err(error("Invalid vertex stride"));
        }
        let texture = if width == 0 && height == 0 && rgba.is_empty() {
            None
        } else {
            if width == 0
                || height == 0
                || u64::from(width) * u64::from(height) != (rgba.len() / 4) as u64
                || !rgba.len().is_multiple_of(4)
            {
                return Err(error("Expected tightly packed RGBA8 pixels"));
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
        self.renderer
            .upload(&self.surface.device, &self.surface.queue, id, &mesh)
            .map_err(error)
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
    ) -> Result<usize> {
        let (rows, rest) = transforms.as_chunks::<16>();
        if !rest.is_empty()
            || (!colors.is_empty() && colors.len() != rows.len() * 3)
            || slot >= tide3d::lighting::MAX_MATERIALS as u32
        {
            return Err(error("Invalid batch layout or material index"));
        }
        let root = if parent.is_empty() {
            None
        } else {
            Some(Mat4::from_cols_array(
                parent
                    .try_into()
                    .map_err(|_| error("Invalid parent transform"))?,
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
            .sync(&self.surface.device, &self.surface.queue, id, &self.scratch)
            .map(|stats| stats.bytes)
            .map_err(error)
    }

    // Header: 16 clip matrix elements, eye XYZ, background, ambient, sun,
    // optional hemisphere and linear fog. The tail holds 6 floats per point.
    pub fn render(
        &mut self,
        width: u32,
        height: u32,
        view: &[f32],
        palette: &[f32],
    ) -> Result<bool> {
        let Some((header, lights)) = view.split_at_checked(33) else {
            return Err(error("Truncated view"));
        };
        if !view.iter().chain(palette).all(|v| v.is_finite())
            || !lights.len().is_multiple_of(6)
            || !palette.len().is_multiple_of(8)
        {
            return Err(error("Invalid view or material data"));
        }
        let clip = Mat4::from_cols_slice(header);
        let eye = Vec3::from_slice(&header[16..19]);
        let app = &mut self.settings;
        app.background = header[19] as u32;
        app.lighting.ambient = AmbientLight::new(header[20] as u32, header[21]);
        app.lighting.sun =
            SunLight::new(header[22] as u32, header[23]).from(header[24], header[25], header[26]);
        app.lighting.points.clear();
        for &[rgb, intensity, x, y, z, range] in lights.as_chunks::<6>().0 {
            app.add_light(
                PointLight::new(rgb as u32, intensity)
                    .at(x, y, z)
                    .range(range),
            )
            .map_err(error)?;
        }
        app.fog = (header[32] > 0.).then(|| Fog::new(header[30] as u32, header[31], header[32]));
        for (i, &[r, g, b, kind, metal, rough, emission, intensity]) in
            palette.as_chunks::<8>().0.iter().enumerate()
        {
            let m = StandardMaterial::new()
                .linear_color([r, g, b])
                .roughness(rough)
                .metallic(metal)
                .emissive(emission as u32, intensity);
            let material = if kind == 0. {
                m.unlit()
            } else if header[29] >= 0. {
                m.hemisphere(header[27] as u32, header[28] as u32, header[29])
            } else if kind == 1. {
                m.lambert()
            } else if kind == 2. {
                m.toon()
            } else {
                m
            };
            if i == self.slots.len() {
                self.slots
                    .push(app.try_add_material(material).map_err(error)?);
            } else {
                *app.material(self.slots[i]) = material;
            }
        }
        self.surface.resize(width, height);
        self.surface
            .draw(|frame| self.renderer.render(frame, app, clip, eye))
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
    pub fn adapter(&self) -> String {
        self.surface.adapter.clone()
    }
}
