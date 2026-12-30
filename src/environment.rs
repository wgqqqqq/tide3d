//! Small reusable lighting probes. Bake during setup, then freely animate
//! intensity and rotation without filtering or uploading any new images.
use crate::{Texture, Vec3, wgpu as gpu};
use gpu::util::{DeviceExt, TextureDataOrder};
use std::{
    f32::consts::{PI, TAU},
    sync::Arc,
};

// Keep directionality at the rough end as well as detail on smooth coatings.
const SIDE: u32 = 128;
const LAST: u32 = SIDE.ilog2() - 2;
const DIFFUSE: u32 = 8;

#[derive(Clone)]
pub struct Environment {
    /// Multiplier applied to both irradiance and reflections.
    pub intensity: f32,
    /// Radians about the vertical axis.
    pub rotation: f32,
    data: Arc<Probe>,
}
struct Probe {
    diffuse: Vec<u16>,
    specular: Vec<u16>,
    transmission: Option<Transmission>,
}

// One linear north-first panorama, used only for smooth refraction.
// A prefiltered cube alone blurs glass even for zero thickness.
struct Transmission {
    width: u32,
    height: u32,
    rgba: Vec<u16>,
}

impl Transmission {
    fn from_levels(levels: &[Panorama], north_first: bool) -> Option<Self> {
        // Reuse the filtered levels already built for specular convolution.
        // Cap retained data at 4 MiB per active HDR source.
        let p = levels.iter().find(|p| p.w <= 1024 && p.h <= 512)?;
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
impl Environment {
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
        while let Some(prev) = levels.last() {
            if prev.w == 1 && prev.h == 1 {
                break;
            }
            levels.push(prev.reduce());
        }
        // A bright light smaller than the spacing of the GGX samples would
        // flicker or disappear. Integrate each tap over its angular footprint.
        let area = TAU * PI / (w * h) as f32;
        let mut env = Self::filtered(|d, omega| {
            let u = d.z.atan2(d.x) / TAU + 0.5;
            let v = d.y.clamp(-1., 1.).acos() / PI;
            let v = if north_first { v } else { 1. - v };
            let latitude = (1. - d.y * d.y).max(0.).sqrt().max(1. / h as f32);
            let lod =
                (0.5 * (omega / (area * latitude)).max(1.).log2()).min((levels.len() - 1) as f32);
            let i = lod as usize;
            let a = levels[i].sample(u, v);
            if lod.fract() == 0. {
                a
            } else {
                a.lerp(levels[i + 1].sample(u, v), lod.fract())
            }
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
        Self::filtered(|d, _| {
            Vec3::from_array(radiance(d).map(|x| {
                if x.is_finite() {
                    x.clamp(0., 65504.)
                } else {
                    0.
                }
            }))
        })
    }

    fn filtered(sample: impl Fn(Vec3, f32) -> Vec3) -> Self {
        Self {
            intensity: 1.,
            rotation: 0.,
            data: Arc::new(Probe {
                diffuse: convolve(DIFFUSE, 0, true, &sample),
                specular: convolve(SIDE, LAST, false, &sample),
                transmission: None,
            }),
        }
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

// Cosine-weighted diffuse and GGX-filtered reflected directions with V=N.
// Use the same low-discrepancy sample set in each texel's tangent space.
fn kernel(rough: f32, diffuse: bool) -> Vec<(Vec3, f32, f32)> {
    let count = if diffuse { 256u32 } else { 64 };
    let mut taps = Vec::new();
    for i in 0..count {
        let phi = TAU * (i as f32 / count as f32);
        let xi = (i.reverse_bits() as f32) / 4294967296.;
        let z = if diffuse {
            (1. - xi).sqrt()
        } else {
            2. * (1. - xi) / (1. + (rough.powi(4) - 1.) * xi) - 1.
        };
        if z > 0. {
            let r = (1. - z * z).max(0.).sqrt();
            let a2 = rough.powi(4);
            let pdf = if diffuse {
                z / PI
            } else if a2 == 0. {
                1.
            } else {
                a2 / (4. * PI * (0.5 * (z + 1.) * (a2 - 1.) + 1.).powi(2))
            };
            taps.push((
                Vec3::new(r * phi.cos(), r * phi.sin(), z),
                if diffuse { 1. } else { z },
                1. / (count as f32 * pdf),
            ));
        }
    }
    let weight = taps.iter().map(|(_, w, _)| w).sum::<f32>();
    for (_, w, _) in &mut taps {
        *w /= weight;
    }
    taps
}
fn convolve(side: u32, last: u32, diffuse: bool, sample: &impl Fn(Vec3, f32) -> Vec3) -> Vec<u16> {
    let mut data = Vec::new();
    let kernels: Vec<_> = (0..=last)
        .map(|level| {
            // Concentrate levels at low roughness, where the GGX lobe
            // changes fastest. Inverted in shading.wgsl::probe_lod.
            let roughness = 1. - (1. - level as f32 / LAST as f32).sqrt();
            kernel(roughness, diffuse)
        })
        .collect();
    for face in 0..6 {
        for (level, taps) in kernels.iter().enumerate() {
            let width = side >> level;
            let coord = |x: u32| (2. * x as f32 + 1.) / width as f32 - 1.;
            for y in 0..width {
                for x in 0..width {
                    let n = axis(face, coord(x), coord(y));
                    let rgb = if !diffuse && level == 0 {
                        sample(n, 0.)
                    } else {
                        let (t, b) = n.any_orthonormal_pair();
                        taps.iter()
                            .map(|(l, w, omega)| sample(t * l.x + b * l.y + n * l.z, *omega) * *w)
                            .sum()
                    };
                    data.extend(
                        rgb.extend(1.)
                            .to_array()
                            .map(|f| half::f16::from_f32(f.min(65504.)).to_bits()),
                    );
                }
            }
        }
    }
    data
}

fn cube(
    device: &gpu::Device,
    side: u32,
    levels: u32,
    source: Option<(&gpu::Queue, &[u16])>,
) -> gpu::TextureView {
    let descriptor = gpu::TextureDescriptor {
        label: Some("environment cube"),
        size: gpu::Extent3d {
            width: side,
            height: side,
            depth_or_array_layers: 6,
        },
        mip_level_count: levels,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: gpu::TextureFormat::Rgba16Float,
        usage: gpu::TextureUsages::TEXTURE_BINDING,
        view_formats: &[],
    };
    let texture = if let Some((queue, data)) = source {
        device.create_texture_with_data(
            queue,
            &descriptor,
            TextureDataOrder::LayerMajor,
            bytemuck::cast_slice(data),
        )
    } else {
        device.create_texture(&descriptor)
    };
    texture.create_view(&gpu::TextureViewDescriptor {
        dimension: Some(gpu::TextureViewDimension::Cube),
        ..Default::default()
    })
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

pub(crate) struct Maps {
    probe: Option<Arc<Probe>>,
    pub views: [gpu::TextureView; 2],
    pub transmission: gpu::TextureView,
    pub params: [f32; 4],
}
impl Maps {
    pub fn new(device: &gpu::Device) -> Self {
        let empty = cube(device, 1, 1, None);
        Self {
            probe: None,
            views: [empty.clone(), empty],
            transmission: transmission_view(device, None),
            params: [0.; 4],
        }
    }
    pub fn update(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        env: Option<&Environment>,
    ) -> Result<bool, String> {
        let Some(env) = env else {
            if self.probe.is_none() {
                return Ok(false);
            }
            *self = Self::new(device);
            return Ok(true);
        };
        if !env.intensity.is_finite() || env.intensity < 0. || !env.rotation.is_finite() {
            return Err("expected nonnegative intensity and finite environment settings".into());
        }
        let (s, c) = env.rotation.sin_cos();
        self.params = [env.intensity, s, c, LAST as f32];
        if self
            .probe
            .as_ref()
            .is_some_and(|old| Arc::ptr_eq(old, &env.data))
        {
            return Ok(false);
        }
        self.views = [
            cube(device, DIFFUSE, 1, Some((queue, &env.data.diffuse))),
            cube(device, SIDE, LAST + 1, Some((queue, &env.data.specular))),
        ];
        self.transmission =
            transmission_view(device, env.data.transmission.as_ref().map(|p| (queue, p)));
        self.probe = Some(env.data.clone());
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
        let offset = index * (env.data.specular.len() / 6);
        env.data.specular[offset..offset + 3]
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
fn constant_light_survives_both_filters() {
    let probe = Environment::from_fn(|_| [3., 0.125, 0.]);
    assert_eq!(
        probe.data.specular.len(),
        6 * 4 * (0..=LAST).map(|i| (SIDE >> i).pow(2)).sum::<u32>() as usize
    );
    for p in probe
        .data
        .diffuse
        .as_chunks::<4>()
        .0
        .iter()
        .chain(probe.data.specular.as_chunks::<4>().0)
    {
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
    let mut rows = vec![south; 2048 * 2];
    rows.extend([north; 2048 * 2]);
    let full = Panorama {
        w: 2048,
        h: 4,
        pixels: rows,
    };
    let half = full.reduce();
    let levels = [full, half];
    let source = Transmission::from_levels(&levels, false).unwrap();
    assert_eq!((source.width, source.height), (1024, 2));
    let pixel = |c: Vec3| [c.x, c.y, c.z, 1.].map(|v| half::f16::from_f32(v).to_bits());
    assert_eq!(source.rgba[..4], pixel(north));
    assert_eq!(source.rgba[1024 * 4..1024 * 4 + 4], pixel(south));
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
    for levels in [&probe.data.specular, &probe.data.diffuse] {
        for &texel in levels.as_chunks::<4>().0 {
            assert_eq!(texel, data.map(u16::from_le_bytes));
        }
    }
    assert!(Environment::from_equirectangular_rgba16f(1, 1, &rgba[..7], false).is_err());
    assert!(Environment::from_equirectangular_rgba16f(u32::MAX, u32::MAX, rgba, false).is_err());
}
