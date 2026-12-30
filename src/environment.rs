//! Reusable linear lighting probes. Bake mips on first GPU use and reuse
//! the result across changes of camera, intensity and rotation.
use crate::{Texture, Vec3, wgpu as gpu};
use gpu::util::{DeviceExt, TextureDataOrder};
use std::{
    f32::consts::{PI, TAU},
    sync::Arc,
};

// Keep directionality at the rough end as well as detail on smooth coatings.
const SIDE: u32 = 256;

/// Linear sky parameters for a detached environment snapshot. Direction
/// points toward the sun. Cloud drift is elapsed seconds times wind speed.
#[derive(Clone, Copy, Debug)]
pub struct Atmosphere {
    pub sun: Vec3,
    pub sun_size: f32,
    pub rayleigh: f32,
    pub turbidity: f32,
    pub mie: f32,
    pub anisotropy: f32,
    pub mie_color: Vec3,
    pub spread: f32,
    pub albedo: Vec3,
    pub absorption: f32,
    pub ozone: Vec3,
    pub disc: f32,
    pub cloud_scale: f32,
    pub drift: f32,
    pub coverage: f32,
    pub density: f32,
    pub elevation: f32,
}

impl Default for Atmosphere {
    fn default() -> Self {
        Self {
            sun: Vec3::Y,
            sun_size: 1.,
            rayleigh: 1.,
            turbidity: 2.,
            mie: 0.005,
            anisotropy: 0.8,
            mie_color: Vec3::new(0.451084, 0.681483, 1.),
            spread: 0.,
            albedo: Vec3::ONE,
            absorption: 1.,
            ozone: Vec3::new(0.3125, 1., 0.04375),
            disc: 1.,
            cloud_scale: 0.0002,
            drift: 0.,
            coverage: 0.4,
            density: 0.4,
            elevation: 0.5,
        }
    }
}
impl Atmosphere {
    fn pack(self) -> Result<[[f32; 4]; 7], String> {
        let rows = [
            self.sun
                .try_normalize()
                .ok_or("Invalid sun direction")?
                .extend(self.sun_size)
                .to_array(),
            [self.rayleigh, self.turbidity, self.mie, self.anisotropy],
            self.mie_color.extend(self.spread).to_array(),
            self.albedo.extend(self.absorption).to_array(),
            self.ozone.extend(self.disc).to_array(),
            [self.cloud_scale, self.drift, self.coverage, self.density],
            [self.elevation, 1., 0., 0.],
        ];
        Self::validate(rows)
    }

    pub(crate) fn validate(rows: [[f32; 4]; 7]) -> Result<[[f32; 4]; 7], String> {
        if !rows.iter().flatten().all(|v| v.is_finite())
            || (Vec3::from_slice(&rows[0]).length_squared() - 1.).abs() > 0.0001
            || rows[0][3] < 0.
            || rows[1][..3]
                .iter()
                .chain(&rows[2][..3])
                .chain(&rows[3])
                .chain(&rows[4])
                .any(|x| *x < 0.)
            || rows[5][0] < 0.
            || rows[5][3] < 0.
            || !(0.0..=1.).contains(&rows[5][2])
            || !(0.0..=1.).contains(&rows[6][0])
            || rows[6][1..] != [1., 0., 0.]
        {
            return Err("Invalid sky parameters".into());
        }
        Ok(rows)
    }
}

#[derive(Clone)]
pub struct Environment {
    /// Multiplier applied to both irradiance and reflections.
    pub intensity: f32,
    /// Radians about the vertical axis.
    pub rotation: f32,
    data: Arc<Probe>,
}
#[derive(Clone)]
struct Probe {
    side: u32,
    pixels: Vec<u16>,
    atmosphere: Option<[[f32; 4]; 7]>,
    sigma: f32,
    transmission: Option<Transmission>,
}

// North-first linear panorama for a shared HDR backdrop and its refraction.
// The lighting cube has only half the angular resolution of the sky.
#[derive(Clone)]
struct Transmission {
    width: u32,
    height: u32,
    rgba: Vec<u16>,
}

impl Transmission {
    fn from_levels(levels: &[Panorama], north_first: bool) -> Option<Self> {
        // Same source level as the probe conversion, at most 16 MiB.
        let p = levels.iter().find(|p| p.w <= 2048 && p.h <= 1024)?;
        // Even a single texel can contain radiance above one. Keep it
        // linear when the same source is a transmissive scene's backdrop.
        let mut rgba = Vec::with_capacity(p.w * p.h * 4);
        for j in 0..p.h {
            let y = if north_first { j } else { p.h - 1 - j };
            for rgb in &p.pixels[y * p.w..(y + 1) * p.w] {
                rgba.extend(
                    [rgb.x, rgb.y, rgb.z, 1.].map(|v| half::f16::from_f32(v.min(65504.)).to_bits()),
                );
            }
        }
        Some(Self {
            width: p.w as u32,
            height: p.h as u32,
            rgba,
        })
    }
}
struct Panorama {
    w: usize,
    h: usize,
    pixels: Vec<Vec3>,
}
impl Panorama {
    fn sample(&self, u: f32, v: f32) -> Vec3 {
        let x = u * self.w as f32 - 0.5;
        let y = (v * self.h as f32 - 0.5).clamp(0., (self.h - 1) as f32);
        let i = (x.floor() as isize).rem_euclid(self.w as isize) as usize;
        let j = y as usize;
        let row = |k: usize| {
            self.pixels[k * self.w + i]
                .lerp(self.pixels[k * self.w + (i + 1) % self.w], x - x.floor())
        };
        row(j).lerp(row((j + 1).min(self.h - 1)), y.fract())
    }

    fn reduce(&self) -> Self {
        let (w, h) = ((self.w / 2).max(1), (self.h / 2).max(1));
        let mut pixels = Vec::with_capacity(w * h);
        for y in 0..h {
            let rows = y * self.h / h..(y + 1) * self.h / h;
            for x in 0..w {
                let columns = x * self.w / w..(x + 1) * self.w / w;
                let mut sum = Vec3::ZERO;
                let mut weight = 0.;
                for j in rows.clone() {
                    let area = (PI * (j as f32 + 0.5) / self.h as f32).sin();
                    for i in columns.clone() {
                        sum += self.pixels[j * self.w + i] * area;
                        weight += area;
                    }
                }
                pixels.push(sum / weight);
            }
        }
        Self { w, h, pixels }
    }
}
/// Non-owning reference to a probe revision. A host can keep a small key
/// for reacquiring an environment without extending its cache lifetime.
pub struct WeakEnvironment(std::sync::Weak<Probe>);

impl WeakEnvironment {
    /// Return the same immutable probe with default view parameters.
    pub fn upgrade(&self) -> Option<Environment> {
        Some(Environment {
            data: self.0.upgrade()?,
            intensity: 1.,
            rotation: 0.,
        })
    }

    pub fn matches(&self, env: &Environment) -> bool {
        std::sync::Weak::ptr_eq(&self.0, &Arc::downgrade(&env.data))
    }
}

impl Environment {
    pub fn downgrade(&self) -> WeakEnvironment {
        WeakEnvironment(Arc::downgrade(&self.data))
    }

    /// Bake a 256² linear HDR cube and filter it on the first GPU submission.
    pub fn from_atmosphere(sky: Atmosphere) -> Result<Self, String> {
        Self::from_sky_rows(sky.pack()?)
    }

    #[doc(hidden)]
    pub fn from_sky_rows(rows: [[f32; 4]; 7]) -> Result<Self, String> {
        let mut env = Self::source(SIDE, Vec::new());
        Arc::make_mut(&mut env.data).atmosphere = Some(Atmosphere::validate(rows)?);
        Ok(env)
    }
    /// Bake an sRGB latitude/longitude texture. The north pole is at the top.
    pub fn from_equirectangular(map: &Texture) -> Result<Self, String> {
        Self::from_equirectangular_rgba8(map.width, map.height, &map.rgba, true, true)
    }

    /// Bake borrowed RGBA8 rows, decoding sRGB if requested. South-first rows
    /// match an unflipped three.js DataTexture. Alpha does not affect radiance.
    pub fn from_equirectangular_rgba8(
        width: u32,
        height: u32,
        rgba: &[u8],
        srgb: bool,
        north_first: bool,
    ) -> Result<Self, String> {
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 || w.checked_mul(h).and_then(|n| n.checked_mul(4)) != Some(rgba.len()) {
            return Err("expected a nonempty RGBA environment texture".into());
        }
        let lut: [f32; 256] = std::array::from_fn(|i| {
            let v = i as f32 / 255.;
            if !srgb {
                v
            } else if v <= 0.04045 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        });
        Ok(Self::from_fn(|d| {
            let u = d.z.atan2(d.x) / TAU + 0.5;
            let v = d.y.clamp(-1., 1.).acos() / PI;
            let y = ((v * h as f32) as usize).min(h - 1);
            let row = if north_first { y } else { h - 1 - y };
            let offset = 4 * (row * w + (u * w as f32) as usize % w);
            std::array::from_fn(|i| lut[rgba[offset + i] as usize])
        }))
    }

    /// Borrow linear RGBA16F rows (little-endian). Filter in floating point
    /// so that irradiance and specular mip levels retain values above one.
    pub fn from_equirectangular_rgba16f(
        width: u32,
        height: u32,
        rgba: &[u8],
        north_first: bool,
    ) -> Result<Self, String> {
        Self::from_hdr_panorama(width, height, rgba, north_first, false)
    }

    /// Bake a linear RGBA16F probe, optionally retaining a bounded-resolution
    /// copy of the panorama for smooth transmissive materials.
    pub fn from_hdr_panorama(
        width: u32,
        height: u32,
        rgba: &[u8],
        north_first: bool,
        transmission: bool,
    ) -> Result<Self, String> {
        let (w, h) = (width as usize, height as usize);
        if w == 0 || h == 0 || w.checked_mul(h).and_then(|n| n.checked_mul(8)) != Some(rgba.len()) {
            return Err("expected a nonempty RGBA16F environment texture".into());
        }
        let pixels = rgba
            .as_chunks::<8>()
            .0
            .iter()
            .map(|p| {
                Vec3::from_array(std::array::from_fn(|i| {
                    let j = i * 2;
                    let c = half::f16::from_le_bytes([p[j], p[j + 1]]).to_f32();
                    if c.is_finite() { c.max(0.) } else { 0. }
                }))
            })
            .collect();
        let mut levels = vec![Panorama { w, h, pixels }];
        while levels.last().is_some_and(|p| p.w > 2048 || p.h > 1024) {
            levels.push(levels.last().unwrap().reduce());
        }
        let level = levels.last().unwrap();
        let side = 1 << (w as u32 / 4).clamp(SIDE, 512).ilog2();
        let mut env = Self::sampled(side, |d| {
            let u = d.z.atan2(d.x) / TAU + 0.5;
            let v = d.y.clamp(-1., 1.).acos() / PI;
            level.sample(u, if north_first { v } else { 1. - v })
        });
        if transmission {
            Arc::get_mut(&mut env.data).expect("new probe").transmission =
                Transmission::from_levels(&levels, north_first);
        }
        Ok(env)
    }

    /// Sample a directional function returning linear radiance, including HDR.
    /// The closure runs during construction only.
    pub fn from_fn(radiance: impl Fn(Vec3) -> [f32; 3]) -> Self {
        Self::sampled(SIDE, |d| {
            Vec3::from_array(radiance(d).map(|x| {
                if x.is_finite() {
                    x.clamp(0., 65504.)
                } else {
                    0.
                }
            }))
        })
    }

    fn sampled(side: u32, sample: impl Fn(Vec3) -> Vec3) -> Self {
        let mut pixels = Vec::with_capacity(24 * (side as usize).pow(2));
        let coord = |x: u32| (2. * x as f32 + 1.) / side as f32 - 1.;
        for face in 0..6 {
            for y in 0..side {
                for x in 0..side {
                    let color = sample(axis(face, coord(x), coord(y)));
                    pixels.extend(
                        color
                            .extend(1.)
                            .to_array()
                            .map(|v| half::f16::from_f32(v.min(65504.)).to_bits()),
                    );
                }
            }
        }
        Self::source(side, pixels)
    }

    fn source(side: u32, pixels: Vec<u16>) -> Self {
        Self {
            intensity: 1.,
            rotation: 0.,
            data: Arc::new(Probe {
                side,
                pixels,
                atmosphere: None,
                sigma: 0.,
                transmission: None,
            }),
        }
    }

    /// Packed +X, -X, +Y, -Y, +Z, -Z faces in WebGPU sampling order.
    /// Supply either 8-bit (optionally sRGB) or linear little-endian half floats.
    pub fn from_cube(side: u32, rgba: &[u8], hdr: bool, srgb: bool) -> Result<Self, String> {
        if side == 0
            || side > 2048
            || (hdr && srgb)
            || rgba.len() != 6 * (side as usize).pow(2) * if hdr { 8 } else { 4 }
        {
            return Err("Expected six square linear RGBA16F or RGBA8 cube faces up to 2048".into());
        }
        let pixels = if hdr {
            rgba.as_chunks::<2>()
                .0
                .iter()
                .map(|&p| {
                    let c = half::f16::from_le_bytes(p);
                    if c.is_finite() && !c.is_sign_negative() {
                        c.to_bits()
                    } else {
                        0
                    }
                })
                .collect()
        } else {
            let lut: [u16; 256] = std::array::from_fn(|i| {
                let v = i as f32 / 255.;
                let c = if !srgb {
                    v
                } else if v <= 0.04045 {
                    v / 12.92
                } else {
                    ((v + 0.055) / 1.055).powf(2.4)
                };
                half::f16::from_f32(c).to_bits()
            });
            rgba.iter().map(|&c| lut[c as usize]).collect()
        };
        Ok(Self::source(side, pixels))
    }

    /// Apply an angular Gaussian before baking the source mip chain, in radians.
    pub fn blur(mut self, sigma: f32) -> Result<Self, String> {
        if !sigma.is_finite() || sigma < 0. {
            return Err("Expected a finite nonnegative probe sigma".into());
        }
        Arc::make_mut(&mut self.data).sigma = sigma;
        Ok(self)
    }

    pub fn intensity(mut self, value: f32) -> Self {
        self.intensity = value;
        self
    }
    pub fn rotation(mut self, radians: f32) -> Self {
        self.rotation = radians;
        self
    }
}

fn axis(face: u32, u: f32, v: f32) -> Vec3 {
    match face {
        0 => Vec3::new(1., -v, -u),
        1 => Vec3::new(-1., -v, u),
        2 => Vec3::new(u, 1., v),
        3 => Vec3::new(u, -1., -v),
        4 => Vec3::new(u, -v, 1.),
        _ => Vec3::new(-u, -v, -1.),
    }
    .normalize()
}

// Level zero of the source is the unfiltered linear environment. Use
// disjoint mip views for downsampling, never binding an output as input.
fn cube(device: &gpu::Device, side: u32, levels: u32) -> gpu::Texture {
    device.create_texture(&gpu::TextureDescriptor {
        label: Some("Tide3D environment"),
        size: gpu::Extent3d {
            width: side,
            height: side,
            depth_or_array_layers: 6,
        },
        mip_level_count: levels,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: gpu::TextureFormat::Rgba16Float,
        usage: gpu::TextureUsages::TEXTURE_BINDING
            | gpu::TextureUsages::STORAGE_BINDING
            | gpu::TextureUsages::COPY_DST
            | gpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    })
}

fn read(texture: &gpu::Texture, mip: Option<u32>) -> gpu::TextureView {
    texture.create_view(&gpu::TextureViewDescriptor {
        dimension: Some(gpu::TextureViewDimension::Cube),
        base_mip_level: mip.unwrap_or(0),
        mip_level_count: mip.map(|_| 1),
        usage: Some(gpu::TextureUsages::TEXTURE_BINDING),
        ..Default::default()
    })
}

struct Filter {
    sky: std::sync::OnceLock<gpu::ComputePipeline>,
    pipeline: gpu::ComputePipeline,
    sampler: gpu::Sampler,
}
impl Filter {
    fn new(device: &gpu::Device) -> Self {
        let shader = device.create_shader_module(gpu::ShaderModuleDescriptor {
            label: Some("Tide3D PMREM"),
            source: gpu::ShaderSource::Wgsl(include_str!("environment.wgsl").into()),
        });
        let pipeline = device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
            label: Some("Tide3D PMREM"),
            layout: None,
            module: &shader,
            entry_point: Some("prefilter"),
            compilation_options: Default::default(),
            cache: None,
        });
        let sampler = device.create_sampler(&gpu::SamplerDescriptor {
            mag_filter: gpu::FilterMode::Linear,
            min_filter: gpu::FilterMode::Linear,
            mipmap_filter: gpu::MipmapFilterMode::Linear,
            ..Default::default()
        });
        Self {
            pipeline,
            sampler,
            sky: Default::default(),
        }
    }

    fn draw_sky(
        &self,
        device: &gpu::Device,
        encoder: &mut gpu::CommandEncoder,
        source: &gpu::Texture,
        rows: &[[f32; 4]; 7],
    ) {
        let pipeline = self.sky.get_or_init(|| {
            let module = device.create_shader_module(gpu::ShaderModuleDescriptor {
                label: Some("Atmosphere"),
                source: gpu::ShaderSource::Wgsl(
                    concat!(
                        include_str!("atmosphere.wgsl"),
                        "\n",
                        include_str!("environment.wgsl"),
                        "\n",
                        r#"
@group(0) @binding(4) var<uniform> sky_params: Atmosphere;
@compute @workgroup_size(8,8)
fn sky_probe(@builtin(global_invocation_id) id:vec3u) {
    let size=textureDimensions(output_map);
    if(any(id.xy>=size)){return;}
    let uv=(vec2f(id.xy)+.5)*2./vec2f(size)-vec2f(1.);
    let ray=direction(id.z,uv);
    let d=normalize(ray);
    let rgb=sky_radiance(sky_params,d,2./(f32(size.x)*length(ray)));
    textureStore(output_map,vec2i(id.xy),i32(id.z),vec4f(rgb,1.));
}
"#
                    )
                    .into(),
                ),
            });
            device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
                label: Some("Atmosphere cube"),
                layout: None,
                module: &module,
                entry_point: Some("sky_probe"),
                compilation_options: Default::default(),
                cache: None,
            })
        });
        let output = source.create_view(&gpu::TextureViewDescriptor {
            dimension: Some(gpu::TextureViewDimension::D2Array),
            mip_level_count: Some(1),
            usage: Some(gpu::TextureUsages::STORAGE_BINDING),
            ..Default::default()
        });
        let inputs = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("Atmosphere snapshot"),
            usage: gpu::BufferUsages::UNIFORM,
            contents: bytemuck::cast_slice(rows),
        });
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("Atmosphere cube"),
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                gpu::BindGroupEntry {
                    binding: 2,
                    resource: gpu::BindingResource::TextureView(&output),
                },
                gpu::BindGroupEntry {
                    binding: 4,
                    resource: inputs.as_entire_binding(),
                },
            ],
        });
        let mut pass = encoder.begin_compute_pass(&Default::default());
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(source.width().div_ceil(8), source.height().div_ceil(8), 6);
    }

    fn level(
        &self,
        device: &gpu::Device,
        encoder: &mut gpu::CommandEncoder,
        input: &gpu::TextureView,
        dest: &gpu::Texture,
        mip: u32,
        params: [f32; 4],
    ) {
        let layout = self.pipeline.get_bind_group_layout(0);
        let output = dest.create_view(&gpu::TextureViewDescriptor {
            dimension: Some(gpu::TextureViewDimension::D2Array),
            base_mip_level: mip,
            mip_level_count: Some(1),
            usage: Some(gpu::TextureUsages::STORAGE_BINDING),
            ..Default::default()
        });
        let uniforms = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("PMREM kernel"),
            usage: gpu::BufferUsages::UNIFORM,
            contents: bytemuck::cast_slice(&params),
        });
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("PMREM level"),
            layout: &layout,
            entries: &[
                gpu::BindGroupEntry {
                    binding: 0,
                    resource: gpu::BindingResource::TextureView(input),
                },
                gpu::BindGroupEntry {
                    binding: 1,
                    resource: gpu::BindingResource::Sampler(&self.sampler),
                },
                gpu::BindGroupEntry {
                    binding: 2,
                    resource: gpu::BindingResource::TextureView(&output),
                },
                gpu::BindGroupEntry {
                    binding: 3,
                    resource: uniforms.as_entire_binding(),
                },
            ],
        });
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("PMREM filter"),
            ..Default::default()
        });
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &group, &[]);
        let count = (dest.width() >> mip).div_ceil(8);
        pass.dispatch_workgroups(count, count, 6);
    }

    // Angular Gaussian with the same radius curve and source footprint as
    // three.js r188 BackgroundBlurGenerator. Keep GGX illumination independent.
    fn background(
        &self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        source: &gpu::TextureView,
        amount: f32,
    ) -> gpu::TextureView {
        let t = amount * 9. - 1.;
        let sigma = if t < 0. { t + 1. } else { t.exp2() } / 64.;
        let size = 1u32 << (6. / sigma).log2().floor().clamp(4., 8.) as u32;
        let input = (2 * size).min(256) as f32;
        let spacing = 2. / input;
        let texel = 2. / size as f32;
        let width = (sigma * sigma - texel * texel / 3. - spacing * spacing / 6.)
            .max(0.)
            .sqrt()
            .max(0.25 * texel);
        let radius = if size > 16 {
            (4. * width / spacing).ceil()
        } else {
            0.
        };
        let mip = (source.texture().width() as f32 / input).log2();
        let result = cube(device, size, 1);
        let mut encoder = device.create_command_encoder(&Default::default());
        self.level(
            device,
            &mut encoder,
            source,
            &result,
            0,
            [-0.5 / (width * width), radius, mip, spacing],
        );
        queue.submit([encoder.finish()]);
        read(&result, None)
    }

    fn bake(
        &self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        probe: &Probe,
        resident: Option<&gpu::TextureView>,
        lighting: bool,
    ) -> [gpu::TextureView; 2] {
        let side = probe.side;
        let source = resident
            .map(|view| view.texture().clone())
            .unwrap_or_else(|| {
                let source = cube(device, side, side.ilog2() + 1);
                if probe.atmosphere.is_some() {
                    return source;
                }
                queue.write_texture(
                    source.as_image_copy(),
                    bytemuck::cast_slice(&probe.pixels),
                    gpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(side * 8),
                        rows_per_image: Some(side),
                    },
                    source.size(),
                );
                source
            });
        let size = 1u32 << side.clamp(SIDE, 512).ilog2();
        let last = size.ilog2() - 3;
        let filtered = (lighting || probe.sigma > 0.).then(|| cube(device, size, last + 1));
        let mut encoder = device.create_command_encoder(&Default::default());
        if resident.is_none()
            && let Some(rows) = &probe.atmosphere
        {
            self.draw_sky(device, &mut encoder, &source, rows);
        }
        let mut run =
            |input: &gpu::TextureView, dest: &gpu::Texture, mip: u32, rough: f32, sigma: f32| {
                self.level(
                    device,
                    &mut encoder,
                    input,
                    dest,
                    mip,
                    [rough, sigma, (side as f32 / 16.).log2().max(0.), 0.],
                );
            };
        if resident.is_none() {
            if let Some(filtered) = filtered.as_ref().filter(|_| probe.sigma > 0.) {
                let sigma = probe.sigma.min(PI) * std::f32::consts::FRAC_1_SQRT_2;
                run(&read(&source, Some(0)), filtered, 0, 0., sigma);
                run(&read(filtered, Some(0)), &source, 0, 0., sigma);
            }
            for i in 1..source.mip_level_count() {
                run(&read(&source, Some(i - 1)), &source, i, 0., 0.);
            }
        }
        let raw = read(&source, None);
        if let Some(filtered) = filtered.as_ref() {
            for i in 0..=last {
                let rough = 1. - (1. - i as f32 / last as f32).sqrt();
                run(&raw, filtered, i, rough, 0.);
            }
        }
        queue.submit([encoder.finish()]);
        // A Basic-only mirror needs no GGX allocation or convolution.
        // If PBR is enabled later, reuse the existing raw source mips.
        let radiance = filtered
            .map(|t| read(&t, None))
            .unwrap_or_else(|| raw.clone());
        [raw, radiance]
    }
}

fn transmission_view(
    device: &gpu::Device,
    source: Option<(&gpu::Queue, &Transmission)>,
) -> gpu::TextureView {
    let (width, height) = source.map_or((1, 1), |(_, p)| (p.width, p.height));
    let desc = gpu::TextureDescriptor {
        label: Some("Tide3D transmission panorama"),
        size: gpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: gpu::TextureFormat::Rgba16Float,
        usage: gpu::TextureUsages::TEXTURE_BINDING,
        view_formats: &[],
    };
    let texture = if let Some((queue, data)) = source {
        device.create_texture_with_data(
            queue,
            &desc,
            TextureDataOrder::LayerMajor,
            bytemuck::cast_slice(&data.rgba),
        )
    } else {
        device.create_texture(&desc)
    };
    texture.create_view(&Default::default())
}

// Include the active probe in both limits. A single larger probe can be
// drawn, but cannot be kept after it is unbound. No per-scene allocations.
const CACHE_ENTRIES: usize = 3;
const CACHE_BYTES: u64 = 48 << 20;

/// Per-renderer counters since reset. Bytes are logical RGBA16F texels,
/// excluding empty bindings, CPU copies, driver padding and in-flight draws.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EnvironmentCacheStats {
    /// Texture writes, one each for a source cube and an optional HDR panorama.
    pub uploads: u64,
    pub upload_bytes: u64,
    /// GGX chains generated, including deferred upgrades of raw-only probes.
    pub prefilters: u64,
    /// Inactive probes rebound without uploading their source again.
    pub hits: u64,
    pub evictions: u64,
    pub resident_bytes: u64,
    pub entries: u64,
    pub budget_bytes: u64,
}

struct Views {
    cube: [gpu::TextureView; 2],
    background: Option<(f32, gpu::TextureView)>,
    transmission: gpu::TextureView,
}

struct Resident {
    probe: Arc<Probe>,
    views: Views,
}

impl Resident {
    fn bytes(&self) -> u64 {
        let [raw, filtered] = &self.views.cube;
        let cube_bytes = |view: &gpu::TextureView| {
            let tex = view.texture();
            (0..tex.mip_level_count())
                .map(|i| 6 * u64::from(tex.width() >> i).pow(2) * 8)
                .sum::<u64>()
        };
        let mut bytes = cube_bytes(raw);
        if filtered != raw {
            bytes += cube_bytes(filtered);
        }
        if let Some((_, view)) = &self.views.background {
            bytes += cube_bytes(view);
        }
        if let Some(sky) = &self.probe.transmission {
            bytes += u64::from(sky.width) * u64::from(sky.height) * 8;
        }
        bytes
    }
}

pub(crate) struct Maps {
    // Oldest first. When bound the final entry is pinned to this view.
    resident: Vec<Resident>,
    bound: bool,
    empty: Views,
    filter: Option<Filter>,
    stats: EnvironmentCacheStats,
    pub params: [f32; 4],
}

impl Maps {
    pub fn new(device: &gpu::Device) -> Self {
        let empty = read(&cube(device, 1, 1), None);
        Self {
            resident: Vec::new(),
            bound: false,
            empty: Views {
                cube: [empty.clone(), empty],
                background: None,
                transmission: transmission_view(device, None),
            },
            filter: None,
            stats: EnvironmentCacheStats {
                budget_bytes: CACHE_BYTES,
                ..Default::default()
            },
            params: [0.; 4],
        }
    }

    pub fn stats(&self) -> EnvironmentCacheStats {
        self.stats
    }

    fn trim(&mut self) {
        let mut bytes = self.resident.iter().map(Resident::bytes).sum::<u64>();
        while self.resident.len() > usize::from(self.bound)
            && (bytes > self.stats.budget_bytes || self.resident.len() > CACHE_ENTRIES)
        {
            bytes -= self.resident.remove(0).bytes();
            self.stats.evictions += 1;
        }
        self.stats.entries = self.resident.len() as u64;
        self.stats.resident_bytes = bytes;
    }

    /// Explicit disposal never affects another view's currently bound probe.
    pub fn release(&mut self, env: &Environment) -> bool {
        let Some(i) = self
            .resident
            .iter()
            .position(|r| Arc::ptr_eq(&r.probe, &env.data))
        else {
            return false;
        };
        let rebind = self.bound && i + 1 == self.resident.len();
        if rebind {
            self.bound = false;
            self.params = [0.; 4];
        }
        self.resident.remove(i);
        self.trim();
        rebind
    }

    fn views(&self) -> &Views {
        if self.bound {
            &self.resident.last().unwrap().views
        } else {
            &self.empty
        }
    }

    pub fn transmission(&self) -> &gpu::TextureView {
        &self.views().transmission
    }

    pub fn radiance(&self) -> &gpu::TextureView {
        &self.views().cube[1]
    }

    // The equirectangular backdrop can share the raw cube binding.
    pub fn source(&self) -> &gpu::TextureView {
        let views = self.views();
        views
            .background
            .as_ref()
            .map_or(&views.cube[0], |(_, view)| view)
    }

    // A PMREM backdrop also needs radiance with indirect lighting disabled.
    pub fn ensure_radiance(&mut self, device: &gpu::Device, queue: &gpu::Queue) -> bool {
        if !self.bound {
            return false;
        }
        let entry = self.resident.last_mut().unwrap();
        let cube = &mut entry.views.cube;
        if cube[0] != cube[1] {
            return false;
        }
        *cube =
            self.filter
                .as_ref()
                .unwrap()
                .bake(device, queue, &entry.probe, Some(&cube[0]), true);
        self.stats.prefilters += 1;
        self.trim();
        true
    }

    pub fn set_background(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        amount: f32,
    ) -> bool {
        if !self.bound {
            return false;
        }
        let views = &mut self.resident.last_mut().unwrap().views;
        if amount <= 0. {
            if views.background.take().is_none() {
                return false;
            }
        } else {
            if views
                .background
                .as_ref()
                .is_some_and(|(previous, _)| *previous == amount)
            {
                return false;
            }
            let filter = self.filter.as_ref().unwrap();
            views.background = Some((
                amount,
                filter.background(device, queue, &views.cube[0], amount),
            ));
        }
        self.trim();
        true
    }

    pub fn update(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        env: Option<&Environment>,
    ) -> Result<bool, String> {
        let Some(env) = env else {
            if !self.bound {
                return Ok(false);
            }
            self.bound = false;
            self.params = [0.; 4];
            self.trim();
            return Ok(true);
        };
        if !env.intensity.is_finite() || env.intensity < 0. || !env.rotation.is_finite() {
            return Err("expected nonnegative intensity and finite environment settings".into());
        }
        let (s, c) = env.rotation.sin_cos();
        self.params = [
            env.intensity,
            s,
            c,
            (env.data.side.clamp(SIDE, 512).ilog2() - 3) as f32,
        ];
        let matches = |entry: &Resident| Arc::ptr_eq(&entry.probe, &env.data);
        if self.bound && self.resident.last().is_some_and(matches) {
            return Ok(env.intensity > 0. && self.ensure_radiance(device, queue));
        }
        if let Some(i) = self.resident.iter().position(matches) {
            let entry = self.resident.remove(i);
            self.resident.push(entry);
            self.stats.hits += 1;
        } else {
            let probe = &env.data;
            let filter = self.filter.get_or_insert_with(|| Filter::new(device));
            let cube = filter.bake(device, queue, probe, None, env.intensity > 0.);
            self.stats.prefilters += u64::from(cube[0] != cube[1]);
            if probe.atmosphere.is_none() {
                self.stats.uploads += 1;
                self.stats.upload_bytes += probe.pixels.len() as u64 * 2;
            }
            let transmission = if let Some(sky) = &probe.transmission {
                self.stats.uploads += 1;
                self.stats.upload_bytes += sky.rgba.len() as u64 * 2;
                transmission_view(device, Some((queue, sky)))
            } else {
                self.empty.transmission.clone()
            };
            self.resident.push(Resident {
                probe: probe.clone(),
                views: Views {
                    cube,
                    background: None,
                    transmission,
                },
            });
        }
        self.bound = true;
        if env.intensity == 0. || !self.ensure_radiance(device, queue) {
            self.trim();
        }
        Ok(true)
    }
}

#[test]
fn panorama_row_order_and_transfer_function_apply_before_filtering() {
    // South-first DataTexture rows and north-first image rows.
    let rows = [128, 0, 0, 255, 0, 128, 0, 255];
    let linear = Environment::from_equirectangular_rgba8(1, 2, &rows, false, false).unwrap();
    let srgb = Environment::from_equirectangular(&Texture {
        width: 1,
        height: 2,
        rgba: rows.to_vec(),
    })
    .unwrap();
    let face = |env: &Environment, index: usize| {
        // First texel of the sharp mip in the +Y and -Y faces.
        let offset = index * (env.data.pixels.len() / 6);
        env.data.pixels[offset..offset + 3]
            .iter()
            .map(|&v| half::f16::from_bits(v).to_f32())
            .collect::<Vec<_>>()
    };
    let mid = |v| half::f16::from_f32(v).to_f32();
    assert_eq!(face(&linear, 2), [0., mid(128. / 255.), 0.]);
    assert_eq!(face(&linear, 3), [mid(128. / 255.), 0., 0.]);
    assert_eq!(face(&srgb, 2), [mid(0.21586), 0., 0.]);
    assert_eq!(face(&srgb, 3), [0., mid(0.21586), 0.]);
}

#[test]
fn constant_directional_source_stays_linear() {
    let probe = Environment::from_fn(|_| [3., 0.125, 0.]);
    assert_eq!(probe.data.pixels.len(), 6 * 4 * (SIDE * SIDE) as usize);
    for p in probe.data.pixels.as_chunks::<4>().0 {
        assert_eq!(
            *p,
            [3., 0.125, 0., 1.].map(|x| half::f16::from_f32(x).to_bits())
        );
    }
    assert!(
        Environment::from_equirectangular(&Texture {
            width: 1,
            height: 1,
            rgba: vec![]
        })
        .is_err()
    );
}

#[test]
fn transmission_level_preserves_hdr_and_maps_south_first_rows_to_north_first() {
    let north = Vec3::new(10., 0., 0.25);
    let south = Vec3::new(0., 1.75, 0.);
    let mut rows = vec![south; 4096 * 2];
    rows.extend([north; 4096 * 2]);
    let full = Panorama {
        w: 4096,
        h: 4,
        pixels: rows,
    };
    let half = full.reduce();
    let levels = [full, half];
    let source = Transmission::from_levels(&levels, false).unwrap();
    assert_eq!((source.width, source.height), (2048, 2));
    let pixel = |c: Vec3| [c.x, c.y, c.z, 1.].map(|v| half::f16::from_f32(v).to_bits());
    assert_eq!(source.rgba[..4], pixel(north));
    assert_eq!(source.rgba[2048 * 4..2048 * 4 + 4], pixel(south));
    let source = Transmission::from_levels(&levels, true).unwrap();
    assert_eq!(source.rgba[..4], pixel(south));
    let low = Panorama {
        w: 64,
        h: 32,
        pixels: vec![north; 64 * 32],
    };
    let source = Transmission::from_levels(&[low], true).unwrap();
    assert_eq!((source.width, source.height), (64, 32));
    assert_eq!(source.rgba[..4], pixel(north));
}

#[test]
fn half_float_panorama_preserves_bright_texels_and_rejects_invalid_extents() {
    let data = [4., 0.5, 2., 1.].map(|v| half::f16::from_f32(v).to_le_bytes());
    let rgba = data.as_flattened();
    let probe = Environment::from_equirectangular_rgba16f(1, 1, rgba, true).unwrap();
    for &texel in probe.data.pixels.as_chunks::<4>().0 {
        assert_eq!(texel, data.map(u16::from_le_bytes));
    }
    assert!(Environment::from_equirectangular_rgba16f(1, 1, &rgba[..7], false).is_err());
    assert!(Environment::from_equirectangular_rgba16f(u32::MAX, u32::MAX, rgba, false).is_err());
}

#[test]
fn packed_cube_validates_extents_and_decodes_once() {
    let data = [128, 64, 255, 255].repeat(6);
    let cube = Environment::from_cube(1, &data, false, true).unwrap();
    assert!((half::f16::from_bits(cube.data.pixels[0]).to_f32() - 0.21586).abs() < 0.001);
    assert!(Environment::from_cube(0, &[], false, false).is_err());
    assert!(Environment::from_cube(1, &data[..20], false, false).is_err());
    assert!(Environment::from_cube(1, &data, true, true).is_err());
    assert!(cube.clone().blur(f32::NAN).is_err());
    assert!(cube.blur(-0.1).is_err());
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
#[ignore = "requires a wgpu adapter"]
fn gpu_probe_cache_enforces_recency_and_byte_limits() -> Result<(), Box<dyn std::error::Error>> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let mut maps = Maps::new(&device);
    let [a, b, c, d] = [1, 2, 3, 4].map(|n| {
        Environment::from_cube(1, &[n; 24], false, false)
            .unwrap()
            .intensity(0.)
    });
    for probe in [&a, &b, &c, &a, &d] {
        assert!(maps.update(&device, &queue, Some(probe))?);
    }
    let stats = maps.stats();
    assert_eq!((stats.hits, stats.evictions, stats.entries), (1, 1, 3));
    assert_eq!(stats.resident_bytes, 3 * 6 * 8);
    assert_eq!((stats.uploads, stats.prefilters), (4, 0));
    assert!(maps.update(&device, &queue, Some(&b))?);
    assert_eq!(
        maps.stats().uploads,
        5,
        "least recently used probe must be gone"
    );
    maps.stats.budget_bytes = 2 * 6 * 8;
    assert!(maps.update(&device, &queue, None)?);
    assert_eq!(maps.stats().entries, 2);
    assert_eq!(maps.stats().resident_bytes, 2 * 6 * 8);
    assert!(maps.update(&device, &queue, Some(&d))?);
    assert_eq!(maps.stats().hits, 2);

    // A raw-only probe becomes larger than the budget on its first PBR
    // draw. Keep it pinned until the view changes, then drop it.
    assert!(maps.update(&device, &queue, Some(&d.clone().intensity(1.)))?);
    assert_eq!(maps.stats().entries, 1);
    assert_eq!((maps.stats().uploads, maps.stats().prefilters), (5, 1));
    assert!(maps.stats().resident_bytes > maps.stats().budget_bytes);
    assert!(maps.update(&device, &queue, None)?);
    assert_eq!((maps.stats().entries, maps.stats().resident_bytes), (0, 0));
    assert_eq!(maps.stats().evictions, 5);
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
#[ignore = "requires a wgpu adapter"]
fn gpu_probe_filters_the_correct_faces_and_reuses_raw_mips()
-> Result<(), Box<dyn std::error::Error>> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    // A small red emitter on the +Z axis, against a uniform HDR green sky.
    let mut env =
        Environment::from_fn(|d| [if d.z > 0.98 { 8. } else { 0. }, 2., 0.125]).intensity(0.);
    let mut maps = Maps::new(&device);
    assert!(maps.update(&device, &queue, Some(&env))?);
    assert_eq!(maps.views().cube[0], maps.views().cube[1]); // Basic needs only the raw chain
    let raw = maps.views().cube[0].texture().clone();
    env.intensity = 1.;
    assert!(maps.update(&device, &queue, Some(&env))?);
    assert_eq!(*maps.views().cube[0].texture(), raw);
    let pmrem = maps.views().cube[1].texture().clone();
    assert_ne!(pmrem, raw);
    env.rotation = PI / 2.;
    assert!(!maps.update(&device, &queue, Some(&env))?);
    assert_eq!(pmrem, *maps.views().cube[1].texture());
    assert!((maps.params[1] - 1.).abs() < 1e-6);
    let levels = pmrem.mip_level_count();
    assert_eq!(levels, 6);
    let staging = device.create_buffer(&gpu::BufferDescriptor {
        label: None,
        size: u64::from((levels + 2) * 2 * 256),
        usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    // Cover both the narrow tangent-disk blur and wide full-sphere blur.
    let mut capture = |texture: &gpu::Texture, level: u32, slot: u32| {
        let center = texture.width() >> (level + 1);
        encoder.copy_texture_to_buffer(
            gpu::TexelCopyTextureInfo {
                texture,
                mip_level: level,
                origin: gpu::Origin3d {
                    x: center,
                    y: center,
                    z: 4,
                },
                aspect: gpu::TextureAspect::All,
            },
            gpu::TexelCopyBufferInfo {
                buffer: &staging,
                layout: gpu::TexelCopyBufferLayout {
                    offset: u64::from(slot * 512),
                    bytes_per_row: Some(256),
                    rows_per_image: Some(1),
                },
            },
            gpu::Extent3d {
                width: 1,
                height: 1,
                depth_or_array_layers: 2,
            },
        );
    };
    for level in 0..levels {
        capture(&pmrem, level, level);
    }
    for (index, amount) in [0.35, 0.7].into_iter().enumerate() {
        assert!(maps.set_background(&device, &queue, amount));
        assert!(!maps.set_background(&device, &queue, amount));
        assert_eq!(*maps.views().cube[1].texture(), pmrem);
        assert_eq!(*maps.views().cube[0].texture(), raw);
        let blurred = maps.source().texture();
        assert_eq!(blurred.width(), [64, 16][index]);
        capture(blurred, 0, levels + index as u32);
    }
    assert!(maps.set_background(&device, &queue, 0.));
    assert_eq!(*maps.source().texture(), raw);
    queue.submit([encoder.finish()]);
    let (tx, rx) = std::sync::mpsc::channel();
    staging
        .slice(..)
        .map_async(gpu::MapMode::Read, move |r| tx.send(r).unwrap());
    device.poll(gpu::PollType::wait_indefinitely())?;
    rx.recv()??;
    let data = staging.slice(..).get_mapped_range()?;
    let channel = |offset| half::f16::from_le_bytes([data[offset], data[offset + 1]]).to_f32();
    let mut peak = Vec::new();
    for level in 0..levels as usize {
        let offset = level * 512;
        peak.push(channel(offset));
        assert!(channel(offset + 256) < 0.005, "light leaked onto -Z");
        for i in [offset, offset + 256] {
            assert!((channel(i + 2) - 2.).abs() < 0.01 && (channel(i + 4) - 0.125).abs() < 0.002);
        }
    }
    // Normalized cosine integral of a cap is 1 - cos(theta)^2.
    assert_eq!(peak[0], 8.);
    assert!((peak[5] - 8. * (1. - 0.98 * 0.98)).abs() < 0.04, "{peak:?}");
    assert!(peak.windows(2).all(|p| p[1] <= p[0] + 0.01), "{peak:?}");
    let blur = levels as usize * 512;
    assert!(channel(blur) > 7. && channel(blur + 256) < 0.001);
    assert!(channel(blur + 512) < 1. && channel(blur + 512) > channel(blur + 768));
    for offset in [blur, blur + 256, blur + 512, blur + 768] {
        assert!((channel(offset + 2) - 2.).abs() < 0.01);
    }
    drop(data);
    staging.unmap();
    assert!(maps.update(&device, &queue, None)?);
    assert!(!maps.bound && maps.views().cube[0].texture().width() == 1);
    assert!(!maps.update(&device, &queue, None)?);
    Ok(())
}

#[test]
fn atmosphere_validates_values_and_keeps_only_a_linear_gpu_recipe() {
    let sky = Atmosphere {
        sun: Vec3::new(2., 1., -2.),
        ..Default::default()
    };
    let env = Environment::from_atmosphere(sky).unwrap();
    assert_eq!(env.data.side, 256);
    assert!(env.data.pixels.is_empty());
    assert_eq!(
        env.data.atmosphere.unwrap()[0],
        [2. / 3., 1. / 3., -2. / 3., 1.]
    );
    for invalid in [
        Atmosphere {
            sun: Vec3::ZERO,
            ..sky
        },
        Atmosphere {
            coverage: 1.01,
            ..sky
        },
        Atmosphere {
            absorption: f32::NAN,
            ..sky
        },
        Atmosphere {
            density: -1.,
            ..sky
        },
    ] {
        assert!(Environment::from_atmosphere(invalid).is_err());
    }
}
