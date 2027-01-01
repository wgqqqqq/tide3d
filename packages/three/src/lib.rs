//! Shared typed-array renderer for the browser and embedded JavaScript.
#![forbid(unsafe_code)]
pub mod behavior;
#[cfg(not(target_arch = "wasm32"))]
pub mod capture;
pub mod combat;
pub mod delivery;
pub mod encounter;
pub mod flow;
pub mod logistics;
pub mod materials;
mod mips;
pub mod navigation;
pub mod network;
pub mod packet;
pub mod partition;
#[cfg(feature = "frame-tape")]
mod recording;
mod scalar;
pub mod settlement;
pub mod squad;
mod stream;
pub use stream::{InstanceSource, StreamProfile};
#[cfg(feature = "frame-tape")]
pub mod tape;
#[cfg(any(
    target_arch = "wasm32",
    feature = "pass-packet",
    feature = "live-targets"
))]
mod targets;
pub mod trade;
pub mod traffic;
#[cfg(feature = "live-targets")]
pub use targets::Targets;
#[cfg(target_arch = "wasm32")]
mod web;

#[cfg(feature = "frame-tape")]
use recording::BatchOp;
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
};
use tide3d::{BatchRenderer, Frame, Mesh, Vertex, prelude::*, wgpu};

struct ImageRevision {
    pixels: Weak<Texture>,
    single: Option<mips::Single>,
}

/// Per-draw payload / write-count pairs for the native and Web replay hosts.
/// Main renderer only. This is not JS bridge traffic or estimated VRAM.
pub fn frame_uploads(g: &tide3d::driven::FrameGraph) -> [usize; 12] {
    [
        g.view_bytes,
        g.view_writes,
        g.lighting_bytes,
        g.lighting_writes,
        g.shadow_bytes,
        g.shadow_writes,
        g.instance_bytes,
        g.instance_writes,
        g.geometry_bytes,
        g.geometry_writes,
        g.texture_bytes,
        g.texture_writes,
    ]
}

pub struct Bridge {
    device: wgpu::Device,
    queue: wgpu::Queue,
    renderer: BatchRenderer,
    #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
    layer: Option<targets::Layer>,
    extra: (usize, usize),
    settings: App,
    // Only the selected view and renderer keep probe data alive. Generation
    // numbers never repeat, even when a host clears and reuses this Bridge.
    environments: HashMap<u32, tide3d::WeakEnvironment>,
    next_environment: u32,
    scratch: Vec<Instance>,
    streams: stream::Streams,
    // Render World batches own the pixels. These two indexes only resolve
    // immutable revisions and let us unlink a retiring draw in O(1).
    images: HashMap<u32, ImageRevision>,
    pending_textures: mips::Uploads,
    last_textures: mips::Uploads,
    batch_images: HashMap<u32, u32>,
    // Linear images never alias sRGB views. A shared ORM texture needs one upload.
    surfaces: HashMap<u32, wgpu::TextureView>,
    compressed_base_bytes: HashMap<u32, usize>,
    compressed_surface_bytes: HashMap<u32, usize>,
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
            #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
            layer: None,
            extra: (0, 0),
            settings: App::new(),
            environments: HashMap::new(),
            next_environment: 0,
            scratch: Vec::new(),
            streams: stream::Streams::new(),
            images: HashMap::new(),
            pending_textures: Default::default(),
            last_textures: Default::default(),
            batch_images: HashMap::new(),
            surfaces: HashMap::new(),
            compressed_base_bytes: HashMap::new(),
            compressed_surface_bytes: HashMap::new(),
        }
    }

    // Cold path. Positions, normals and UVs are interleaved only on a new
    // geometry or a buffer version change. Indices are always 32 bit here.
    // A nonzero handle identifies one immutable texture revision. Batches own
    // the pixels. No-payload references are valid only while a batch still owns it.
    #[allow(clippy::too_many_arguments)]
    pub fn upload(
        &mut self,
        id: u32,
        vertices: &[f32],
        indices: Vec<u32>,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
        map_id: u32,
    ) -> Result<(), String> {
        self.upload_sampled(id, vertices, indices, width, height, rgba, map_id, 0)
    }

    /// A sampled base revision owns its sampler and mip chain. A subsequent
    /// reference uses the same immutable allocation, including for PBR draws.
    #[allow(clippy::too_many_arguments)]
    pub fn upload_sampled(
        &mut self,
        id: u32,
        vertices: &[f32],
        indices: Vec<u32>,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
        map_id: u32,
        flags: u32,
    ) -> Result<(), String> {
        let (rows, rest) = vertices.as_chunks::<8>();
        if !rest.is_empty() {
            return Err(String::from("Invalid vertex stride"));
        }
        let texture = if width == 0 && height == 0 && rgba.is_empty() {
            if map_id == 0 {
                None
            } else {
                Some(
                    self.images
                        .get(&map_id)
                        .and_then(|revision| revision.pixels.upgrade())
                        .ok_or("Expired texture handle")?,
                )
            }
        } else {
            if width == 0
                || height == 0
                || u64::from(width) * u64::from(height) != (rgba.len() / 4) as u64
                || !rgba.len().is_multiple_of(4)
            {
                return Err(String::from("Expected tightly packed RGBA8 pixels"));
            }
            if map_id != 0 && self.images.contains_key(&map_id) {
                return Err("Texture handle already in use".into());
            }
            Some(Arc::new(Texture {
                width,
                height,
                rgba,
            }))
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
        // Only the last user of a revision may overwrite its allocation.
        // A reference to the prior image must continue sampling the old pixels.
        let single = flags & mips::SINGLE != 0 && width != 0;
        let track =
            single && map_id != 0 && mesh.material.texture.as_ref().unwrap().rgba.len() <= 1 << 20;
        let reuse = self
            .batch_images
            .get(&id)
            .filter(|_| track)
            .and_then(|key| self.images.get(key))
            .and_then(|previous| {
                let sample = previous.single.as_ref()?;
                if sample.flags != flags || previous.pixels.strong_count() != 1 {
                    return None;
                }
                let pixels = previous.pixels.upgrade()?;
                (pixels.width == width && pixels.height == height)
                    .then_some((sample.clone(), pixels))
            });
        let sampled = if let Some((sample, _)) = &reuse {
            Some(sample.binding.clone())
        } else if flags != 0 && width != 0 {
            let texture = mesh.material.texture.as_ref().expect("validated image");
            let binding = mips::uploaded(
                &self.device,
                &self.queue,
                width,
                height,
                flags,
                &texture.rgba,
            )?;
            if single {
                self.pending_textures.record(texture.rgba.len());
            }
            Some(binding)
        } else {
            None
        };
        let cached = track.then(|| mips::Single {
            flags,
            binding: sampled.as_ref().unwrap().clone(),
        });
        self.renderer
            .upload_with_base(&self.device, &self.queue, id, &mesh, sampled)?;
        // Geometry validation can still reject the replacement. Delay the
        // in-place write until then and drop the old Arc before unlinking.
        if let Some((sample, old)) = reuse {
            let new = mesh.material.texture.as_ref().unwrap();
            self.pending_textures
                .record(sample.update(&self.queue, &old.rgba, &new.rgba));
        }
        // A rejected mesh must not publish a texture or invalidate the
        // previous binding. Commit only after the renderer has switched.
        self.unlink_image(id);
        if map_id != 0 {
            if width != 0 {
                let image = mesh.material.texture.as_ref().expect("validated image");
                self.images.insert(
                    map_id,
                    ImageRevision {
                        pixels: Arc::downgrade(image),
                        single: cached,
                    },
                );
            }
            self.batch_images.insert(id, map_id);
        }
        self.streams.remove(id);
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| BatchOp::Upload {
            id,
            vertices: vertices.to_vec(),
            indices: mesh.indices,
            width,
            height,
            // A handle-only upload must remain a reference, even if the
            // resolved texture in the submitted mesh has a full payload.
            rgba: if width == 0 {
                Vec::new()
            } else {
                mesh.material.texture.as_ref().unwrap().rgba.clone()
            },
            map_id,
            flags,
        });
        Ok(())
    }

    pub fn mip_base(
        &mut self,
        id: u32,
        width: u32,
        height: u32,
        flags: u32,
        bytes: &[u8],
    ) -> Result<(), String> {
        let (view, sampler) =
            mips::uploaded(&self.device, &self.queue, width, height, flags, bytes)?;
        self.renderer
            .bind_sampled_base(&self.device, id, &view, &sampler)?;
        self.compressed_base_bytes.remove(&id);
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| BatchOp::MipBase(id, width, height, flags, bytes.to_vec()));
        Ok(())
    }

    /// Bitmask of hardware block-compressed formats supported by this GPU device:
    /// bit 0 (1) = BC7, bit 1 (2) = ASTC 4x4.
    pub fn compressed_formats(&self) -> u32 {
        let f = self.device.features();
        u32::from(f.contains(wgpu::Features::TEXTURE_COMPRESSION_BC))
            | (u32::from(f.contains(wgpu::Features::TEXTURE_COMPRESSION_ASTC)) << 1)
    }

    /// Upload a 4:1 block-compressed base color texture (BC7 or ASTC 4x4) directly to VRAM.
    #[allow(clippy::too_many_arguments)]
    pub fn compressed_base(
        &mut self,
        id: u32,
        width: u32,
        height: u32,
        format_code: u32,
        srgb: bool,
        flags: u32,
        blocks: &[u8],
    ) -> Result<(), String> {
        let (view, sampler, vram_bytes) = mips::uploaded_compressed(
            &self.device,
            &self.queue,
            width,
            height,
            format_code,
            srgb,
            flags,
            blocks,
        )?;
        self.renderer
            .bind_sampled_base(&self.device, id, &view, &sampler)?;
        self.compressed_base_bytes.insert(id, vram_bytes);
        #[cfg(feature = "frame-tape")]
        recording::unsupported("compressed_base");
        Ok(())
    }

    /// Upload a 4:1 block-compressed PBR surface texture (ORM / normal / emissive) directly to VRAM.
    pub fn compressed_pbr_image(
        &mut self,
        id: u32,
        width: u32,
        height: u32,
        format_code: u32,
        srgb: bool,
        blocks: &[u8],
    ) -> Result<(), String> {
        if id == 0 {
            return Err("Reserved surface image handle".into());
        }
        if self.surfaces.contains_key(&id) {
            return Err("Expected a fresh compressed surface image handle".into());
        }
        let (view, _sampler, vram_bytes) = mips::uploaded_compressed(
            &self.device,
            &self.queue,
            width,
            height,
            format_code,
            srgb,
            0,
            blocks,
        )?;
        self.surfaces.insert(id, view);
        self.compressed_surface_bytes.insert(id, vram_bytes);
        #[cfg(feature = "frame-tape")]
        recording::unsupported("compressed_pbr_image");
        Ok(())
    }

    /// Returns `[active_compressed_textures, active_compressed_vram_bytes]`.
    pub fn compressed_residency(&self) -> [f64; 2] {
        let count = self.compressed_base_bytes.len() + self.compressed_surface_bytes.len();
        let bytes: usize = self.compressed_base_bytes.values().sum::<usize>()
            + self.compressed_surface_bytes.values().sum::<usize>();
        [count as f64, bytes as f64]
    }

    pub fn environment_stats(&self) -> tide3d::EnvironmentCacheStats {
        self.renderer.environment_stats()
    }

    /// Publish a handle only after the source has been successfully decoded.
    pub fn environment_retain(&mut self) -> Result<u32, String> {
        let env = self
            .settings
            .environment
            .as_ref()
            .ok_or("Missing environment image")?;
        self.environments
            .retain(|_, probe| probe.upgrade().is_some());
        if let Some((&id, _)) = self
            .environments
            .iter()
            .find(|(_, probe)| probe.matches(env))
        {
            return Ok(id);
        }
        let id = self
            .next_environment
            .checked_add(1)
            .ok_or("Environment handle overflow")?;
        self.next_environment = id;
        self.environments.insert(id, env.downgrade());
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| BatchOp::RetainEnvironment(id));
        Ok(id)
    }

    /// Select an uploaded probe for the next view. Zero means no probe.
    /// A miss leaves the previous settings intact until upload succeeds.
    pub fn environment_bind(&mut self, id: u32) -> bool {
        if id == 0 {
            self.settings.environment = None;
        } else if let Some(env) = self.environments.get(&id).and_then(|probe| probe.upgrade()) {
            self.settings.environment = Some(env);
        } else {
            return false;
        }
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| BatchOp::BindEnvironment(id));
        true
    }

    pub fn environment_release(&mut self, id: u32) {
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| BatchOp::ReleaseEnvironment(id));
        if let Some(probe) = self.environments.remove(&id)
            && let Some(env) = probe.upgrade()
        {
            if self
                .settings
                .environment
                .as_ref()
                .is_some_and(|active| probe.matches(active))
            {
                self.settings.environment = None;
            }
            self.renderer.release_environment(&self.device, &env);
        }
    }

    pub fn clear_environment(&mut self) {
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| BatchOp::ClearEnvironment);
        self.environments.clear();
        self.settings.environment = None;
        self.renderer.clear_environment(&self.device);
    }

    pub fn clear_projector(&mut self) {
        #[cfg(feature = "frame-tape")]
        recording::unsupported("clear_projector");
        self.renderer.clear_projector(&self.device);
    }

    /// Bake the scene's probe from borrowed pixels. A 0x0 image releases it.
    pub fn environment_image(
        &mut self,
        width: u32,
        height: u32,
        pixels: &[u8],
        srgb: bool,
        flip_y: bool,
    ) -> Result<(), String> {
        if width == 0 && height == 0 && pixels.is_empty() {
            self.clear_environment();
        } else {
            self.settings.environment = Some(Environment::from_equirectangular_rgba8(
                width, height, pixels, srgb, flip_y,
            )?);
            #[cfg(feature = "frame-tape")]
            crate::tape::batch(|| {
                BatchOp::Environment(width, height, pixels.to_vec(), srgb, flip_y)
            });
        }
        Ok(())
    }

    pub fn environment_sky(&mut self, inputs: &[f32], sigma: f32) -> Result<(), String> {
        let (rows, tail) = inputs.as_chunks::<4>();
        if !tail.is_empty() {
            return Err("Invalid atmosphere layout".into());
        }
        self.settings.environment = Some(
            Environment::from_sky_rows(rows.try_into().map_err(|_| "Invalid atmosphere length")?)?
                .blur(sigma)?,
        );
        #[cfg(feature = "frame-tape")]
        recording::unsupported("environment_sky");
        Ok(())
    }

    pub fn environment_cube(
        &mut self,
        side: u32,
        pixels: &[u8],
        hdr: bool,
        srgb: bool,
        sigma: f32,
    ) -> Result<(), String> {
        self.settings.environment =
            Some(Environment::from_cube(side, pixels, hdr, srgb)?.blur(sigma)?);
        #[cfg(feature = "frame-tape")]
        recording::unsupported("environment_cube");
        Ok(())
    }

    pub fn environment_hdr(
        &mut self,
        width: u32,
        height: u32,
        pixels: &[u8],
        flip_y: bool,
    ) -> Result<(), String> {
        self.environment_hdr_probe(width, height, pixels, flip_y, false)
    }

    pub fn environment_hdr_probe(
        &mut self,
        width: u32,
        height: u32,
        pixels: &[u8],
        flip_y: bool,
        transmission: bool,
    ) -> Result<(), String> {
        self.settings.environment = Some(Environment::from_hdr_panorama(
            width,
            height,
            pixels,
            flip_y,
            transmission,
        )?);
        #[cfg(feature = "frame-tape")]
        recording::unsupported("environment_hdr_probe");
        Ok(())
    }

    /// Keep both filtered cubes resident while animating the scene lighting.
    pub fn environment_light(&mut self, intensity: f32, rotation: f32) -> Result<(), String> {
        if !intensity.is_finite() || intensity < 0. || !rotation.is_finite() {
            return Err("Expected nonnegative environment intensity and finite rotation".into());
        }
        let env = self
            .settings
            .environment
            .as_mut()
            .ok_or("Missing scene environment image")?;
        env.intensity = intensity;
        env.rotation = rotation;
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| BatchOp::Light(intensity, rotation));
        Ok(())
    }

    pub fn projector_image(
        &mut self,
        width: u32,
        height: u32,
        pixels: &[u8],
        srgb: bool,
    ) -> Result<(), String> {
        use wgpu::util::DeviceExt;
        if width == 0 && height == 0 && pixels.is_empty() {
            self.clear_projector();
            return Ok(());
        }
        if width == 0
            || height == 0
            || width.max(height) > self.device.limits().max_texture_dimension_2d
            || u64::from(width) * u64::from(height) * 4 != pixels.len() as u64
        {
            return Err("Expected an RGBA8 spotlight map within device limits".into());
        }
        let image = self.device.create_texture_with_data(
            &self.queue,
            &wgpu::TextureDescriptor {
                label: Some("Tide3D spotlight map"),
                size: wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: if srgb {
                    wgpu::TextureFormat::Rgba8UnormSrgb
                } else {
                    wgpu::TextureFormat::Rgba8Unorm
                },
                usage: wgpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[wgpu::TextureFormat::Rgba8UnormSrgb],
            },
            wgpu::util::TextureDataOrder::LayerMajor,
            pixels,
        );
        self.renderer
            .set_projector(&self.device, image.create_view(&Default::default()));
        #[cfg(feature = "frame-tape")]
        recording::unsupported("projector_image");
        Ok(())
    }

    /// Upload an immutable RGBA8 revision, or release its handle with 0x0.
    pub fn pbr_image(
        &mut self,
        id: u32,
        width: u32,
        height: u32,
        pixels: &[u8],
    ) -> Result<(), String> {
        self.pbr_texture(id, width, height, pixels, None)
    }

    pub fn pbr_texture(
        &mut self,
        id: u32,
        width: u32,
        height: u32,
        pixels: &[u8],
        mip_srgb: Option<bool>,
    ) -> Result<(), String> {
        use wgpu::util::DeviceExt;
        if id == 0 {
            return Err("Reserved surface image handle".into());
        }
        if width == 0 && height == 0 && pixels.is_empty() {
            self.surfaces.remove(&id);
            self.compressed_surface_bytes.remove(&id);
            #[cfg(feature = "frame-tape")]
            recording::unsupported("pbr_texture");
            return Ok(());
        }
        if width == 0
            || height == 0
            || width.max(height) > self.device.limits().max_texture_dimension_2d
            || u64::from(width) * u64::from(height) * 4 != pixels.len() as u64
            || self.surfaces.contains_key(&id)
        {
            return Err("Expected a fresh RGBA8 image within device limits".into());
        }
        let levels = mip_srgb.map(|srgb| mips::generated(width, height, pixels, srgb));
        let image = self.device.create_texture_with_data(
            &self.queue,
            &wgpu::TextureDescriptor {
                label: Some("Tide3D surface map"),
                size: wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
                mip_level_count: if levels.is_some() {
                    1 + width.max(height).ilog2()
                } else {
                    1
                },
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[wgpu::TextureFormat::Rgba8UnormSrgb],
            },
            wgpu::util::TextureDataOrder::LayerMajor,
            levels.as_deref().unwrap_or(pixels),
        );
        self.surfaces
            .insert(id, image.create_view(&Default::default()));
        #[cfg(feature = "frame-tape")]
        recording::unsupported("pbr_texture");
        Ok(())
    }

    pub fn pbr_maps(
        &mut self,
        id: u32,
        rough: u32,
        metal: u32,
        normal: u32,
        params: &[f32],
        emission: u32,
    ) -> Result<(), String> {
        self.pbr_ao(id, rough, metal, normal, params, emission, 0)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn pbr_ao(
        &mut self,
        id: u32,
        rough: u32,
        metal: u32,
        normal: u32,
        params: &[f32],
        emission: u32,
        ao: u32,
    ) -> Result<(), String> {
        if !matches!(params.len(), 48 | 56 | 60) || (ao != 0 && params.len() != 56) {
            return Err("Invalid surface map layout".into());
        }
        let mut extended = [0.; 120];
        extended[..params.len()].copy_from_slice(params);
        self.physical_maps(
            id,
            &[rough, metal, normal, emission, ao, 0, 0, 0, 0],
            &extended,
        )
    }

    /// One changed surface per call. Handle order matches SurfaceImages.
    pub fn physical_maps(&mut self, id: u32, images: &[u32], params: &[f32]) -> Result<(), String> {
        let &[
            rough,
            metal,
            normal,
            emission,
            ao,
            coat,
            factor_a,
            factor_b,
            alpha,
        ] = images
        else {
            return Err("Expected nine surface image handles".into());
        };
        let params: &[f32; 120] = params
            .try_into()
            .map_err(|_| "Invalid physical surface layout")?;
        let view = |handle| {
            if handle == 0 {
                Ok(None)
            } else {
                self.surfaces
                    .get(&handle)
                    .map(Some)
                    .ok_or("Unknown surface image")
            }
        };
        let srgb_view = |linear: &wgpu::TextureView| {
            linear.texture().create_view(&wgpu::TextureViewDescriptor {
                format: Some(wgpu::TextureFormat::Rgba8UnormSrgb),
                ..Default::default()
            })
        };
        let emissive = view(emission)?;
        let srgb = emissive.filter(|_| params[45] != 0.).map(srgb_view);
        let first = view(rough)?;
        let flags = params[3] as u32;
        let metal_view = view(metal)?;
        let metal_srgb = metal_view.filter(|_| flags & (1 << 17) != 0).map(srgb_view);
        let specular = first
            .filter(|_| (params[59] > 0. && params[2] < 0.) || flags & (1 << 16) != 0)
            .map(srgb_view);
        // Specular and sheen color textures can use sRGB. Filter in linear
        // space using an sRGB view, as for the base and emissive textures.
        let factors = [view(factor_a)?, view(factor_b)?];
        let colors = [0, 1].map(|i| {
            factors[i]
                .filter(|_| flags & (1 << (19 + i)) != 0)
                .map(srgb_view)
        });
        self.renderer.physical_maps(
            &self.device,
            id,
            [
                specular.as_ref().or(first),
                metal_srgb.as_ref().or(metal_view),
                view(normal)?,
                srgb.as_ref().or(emissive),
                view(ao)?,
                view(coat)?,
                colors[0].as_ref().or(factors[0]),
                colors[1].as_ref().or(factors[1]),
                view(alpha)?,
            ],
            params,
        )?;
        #[cfg(feature = "frame-tape")]
        recording::unsupported("physical_maps");
        Ok(())
    }

    pub fn shade(
        &mut self,
        id: u32,
        program: &str,
        rest: &[f32],
        uniforms: &[f32],
        pixels: &[u8],
    ) -> Result<(), String> {
        self.renderer.shade(
            &self.device,
            &self.queue,
            id,
            program,
            rest,
            uniforms,
            pixels,
        )?;
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| {
            BatchOp::Shade(
                id,
                program.to_owned(),
                rest.to_vec(),
                uniforms.to_vec(),
                pixels.to_vec(),
            )
        });
        Ok(())
    }
    pub fn pose(&mut self, id: u32, rest: &[f32], bones: &[f32]) -> Result<(), String> {
        self.renderer
            .pose(&self.device, &self.queue, id, rest, bones)?;
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| BatchOp::Pose(id, rest.to_vec(), bones.to_vec()));
        Ok(())
    }

    pub fn update_indices(&mut self, id: u32, indices: &[u32]) -> Result<(), String> {
        self.renderer
            .update_indices(&self.device, &self.queue, id, indices)?;
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| BatchOp::Indices(id, indices.to_vec()));
        Ok(())
    }

    /// Retire this view. Device pipelines remain reusable by the next owner.
    pub fn clear(&mut self) {
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| BatchOp::Clear);
        self.renderer.clear(&self.device);
        #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
        {
            self.layer = None;
        }
        self.extra = (0, 0);
        self.settings = App::new();
        self.environments.clear();
        self.scratch = Vec::new();
        self.streams = stream::Streams::new();
        self.images = HashMap::new();
        self.pending_textures = Default::default();
        self.last_textures = Default::default();
        self.batch_images = HashMap::new();
        self.surfaces = HashMap::new();
        self.compressed_base_bytes.clear();
        self.compressed_surface_bytes.clear();
    }

    /// Fixed-width diagnostic packet shared by Web and QuickJS. The final
    /// two fields count registered image handles, not texture allocations.
    pub fn residency(&self) -> [f64; 8] {
        let r = self.renderer.residency();
        [
            r.batches as f64,
            r.active_batches as f64,
            r.geometry_bytes as f64,
            r.instance_bytes as f64,
            r.released_batches as f64,
            r.released_geometry_bytes as f64,
            self.images.len() as f64,
            self.surfaces.len() as f64,
        ]
    }

    pub fn remove(&mut self, id: u32) {
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| BatchOp::Remove(id));
        self.streams.remove(id);
        self.renderer.remove(id);
        self.compressed_base_bytes.remove(&id);
        self.unlink_image(id);
    }

    fn unlink_image(&mut self, batch: u32) {
        if let Some(id) = self.batch_images.remove(&batch)
            && self
                .images
                .get(&id)
                .is_some_and(|image| image.pixels.strong_count() == 0)
        {
            self.images.remove(&id);
        }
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
        pack_instances(&mut self.scratch, slot, parent, transforms, colors)?;
        self.sync_packed(id)
    }

    pub fn sync_regions(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f32],
        regions: &network::RegionBatch,
    ) -> Result<usize, String> {
        self.sync_source(id, slot, parent, regions)
    }

    /// Update just one channel of a populated, fixed-layout instanced draw.
    /// Slot and other channel come from the renderer's existing CPU snapshot.
    pub fn sync_channel(
        &mut self,
        id: u32,
        parent: &[f32],
        transforms: &[f32],
        colors: &[f32],
    ) -> Result<usize, String> {
        let resident = self
            .renderer
            .resident_instances(id)
            .ok_or("Unknown instance batch")?;
        pack_channel(&mut self.scratch, resident, parent, transforms, colors)?;
        self.sync_packed(id)
    }

    pub fn draw(&mut self, frame: Frame<'_>, view: &[f32], palette: &[f32]) -> Result<(), String> {
        self.draw_scene(frame, view, palette)?;
        #[cfg(feature = "frame-tape")]
        tape::camera(view, palette, self.renderer.input_triangles());
        self.last_textures = std::mem::take(&mut self.pending_textures);
        Ok(())
    }

    fn draw_scene(
        &mut self,
        frame: Frame<'_>,
        view: &[f32],
        palette: &[f32],
    ) -> Result<(), String> {
        self.extra = (0, 0);
        #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
        if let Some(layer) = self.layer.take() {
            if !layer.draws.is_empty() && layer.samples != BatchRenderer::three_view_samples(view)?
            {
                return Err("Shader layer and camera sample counts differ".into());
            }
            self.extra = (
                layer.draws.len(),
                layer.draws.iter().map(|d| d.n as usize).sum(),
            );
            return self.renderer.render_three_with_layer(
                frame,
                &mut self.settings,
                view,
                palette,
                Some(&|pass, blended| {
                    for d in &layer.draws {
                        if d.blended == blended {
                            d.encode(pass)
                        }
                    }
                }),
            );
        }
        self.renderer
            .render_three(frame, &mut self.settings, view, palette)
    }
    /// Compile camera raster states without acquiring a surface or executing a draw.
    pub fn prewarm_pipelines(
        &mut self,
        format: wgpu::TextureFormat,
        view: &[f32],
        palette: &[f32],
    ) -> Result<(usize, usize), String> {
        self.renderer.prewarm_three(format, view, palette)
    }

    pub fn frame_graph(&self) -> tide3d::driven::FrameGraph {
        let mut graph = self.renderer.frame_graph();
        graph.texture_bytes = self.last_textures.bytes;
        graph.texture_writes = self.last_textures.writes;
        graph
    }
    pub fn path(&self) -> String {
        format!("{:?}", self.renderer.frame_graph().path)
    }
    pub fn draws(&self) -> usize {
        self.renderer.stats().draw_calls + self.extra.0
    }
    pub fn instances(&self) -> usize {
        self.renderer.stats().instances + self.extra.1
    }
    pub fn dispatches(&self) -> u32 {
        self.renderer.frame_graph().visibility_dispatches()
    }
}

fn parent_matrix(parent: &[f32]) -> Result<Option<Mat4>, String> {
    if parent.is_empty() || parent == Mat4::IDENTITY.to_cols_array() {
        Ok(None)
    } else {
        Ok(Some(Mat4::from_cols_array(
            parent.try_into().map_err(|_| "Invalid parent transform")?,
        )))
    }
}

// A small per-span palette avoids powf for repeated ship, tree or crowd colors.
// Compare all three channels on every hit so collisions cannot change pixels.
fn tint(cell: &mut ([f32; 3], [u8; 4]), rgb: [f32; 3], slot: u8) -> [u8; 4] {
    if cell.0 != rgb {
        let [r, g, b] = rgb.map(srgb);
        *cell = (rgb, [r, g, b, slot]);
    }
    cell.1[3] = slot;
    cell.1
}

fn pack_channel(
    output: &mut Vec<Instance>,
    resident: &[Instance],
    parent: &[f32],
    transforms: &[f32],
    colors: &[f32],
) -> Result<(), String> {
    if resident.is_empty() {
        return Err("Expected a populated instance batch".into());
    }
    let n = resident.len();
    if colors.is_empty() && transforms.len() == n * 16 && parent.len() == 16 {
        let parent = parent_matrix(parent)?;
        output.clear();
        let rows = transforms.as_chunks::<16>().0;
        output.extend(resident.iter().zip(rows).map(|(old, &row)| Instance {
            matrix: parent.map_or(row, |m| (m * Mat4::from_cols_array(&row)).to_cols_array()),
            color: old.color,
        }));
    } else if transforms.is_empty() && colors.len() == n * 3 && parent.is_empty() {
        let mut palette = [([1.; 3], [255; 4]); 8];
        output.clear();
        output.reserve(n);
        for (i, (old, &rgb)) in resident.iter().zip(colors.as_chunks::<3>().0).enumerate() {
            output.push(Instance {
                matrix: old.matrix,
                color: tint(&mut palette[i % 8], rgb, old.color[3]),
            });
        }
    } else {
        return Err("Expected one channel matching the resident instance count".into());
    }
    Ok(())
}

// Instance matrices are often already in world space, even when the host passes
// an explicit identity parent. Keep the hot untinted loop free of matrix math.
fn pack_instances(
    output: &mut Vec<Instance>,
    slot: u32,
    parent: &[f32],
    transforms: &[f32],
    colors: &[f32],
) -> Result<(), String> {
    let (rows, rest) = transforms.as_chunks::<16>();
    // Slots 0..254 are plain RGB packets. The next value selects RGB +
    // per-instance palette row (one shared skinned mesh, varying PBR inputs).
    if slot == tide3d::lighting::MAX_MATERIALS as u32 {
        if !rest.is_empty() || colors.len() != rows.len() * 4 {
            return Err("Invalid instance palette layout".into());
        }
        let parent = parent_matrix(parent)?;
        output.clear();
        output.reserve(rows.len());
        for (row, &[r, g, b, index]) in rows.iter().zip(colors.as_chunks::<4>().0) {
            if !(0.0..slot as f32).contains(&index)
                || index.fract() != 0.
                || ![r, g, b].into_iter().all(f32::is_finite)
            {
                return Err("Invalid instance palette row".into());
            }
            output.push(Instance {
                matrix: parent.map_or(*row, |m| (m * Mat4::from_cols_array(row)).to_cols_array()),
                color: [srgb(r), srgb(g), srgb(b), index as u8],
            });
        }
        return Ok(());
    }
    if !rest.is_empty()
        || (!colors.is_empty() && colors.len() != rows.len() * 3)
        || slot >= tide3d::lighting::MAX_MATERIALS as u32
    {
        return Err(String::from("Invalid batch layout or material index"));
    }
    let parent = parent_matrix(parent)?;
    output.clear();
    let white = [255, 255, 255, slot as u8];
    if colors.is_empty() && parent.is_none() {
        output.extend(rows.iter().map(|&matrix| Instance {
            matrix,
            color: white,
        }));
        return Ok(());
    }
    let tints = colors.as_chunks::<3>().0;
    let mut palette = [([1.; 3], white); 8];
    output.reserve(rows.len());
    for (i, row) in rows.iter().enumerate() {
        let matrix = parent.map_or(*row, |m| (m * Mat4::from_cols_array(row)).to_cols_array());
        let color = if let Some(v) = tints.get(i) {
            tint(&mut palette[i % 8], *v, slot as u8)
        } else {
            white
        };
        output.push(Instance { matrix, color });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_packets_match_full_sync_and_reject_mismatched_layouts() {
        let root = Mat4::from_rotation_y(0.7).to_cols_array();
        let mut rows = [Mat4::IDENTITY.to_cols_array(); 2];
        let colors = [0., 0.8, 0.4, 1., 1., 1.];
        let mut first = Vec::new();
        let mut channel = Vec::new();
        let mut full = Vec::new();
        pack_instances(&mut first, 17, &root, rows.as_flattened(), &[]).unwrap();
        pack_channel(&mut channel, &first, &[], &[], &colors).unwrap();
        pack_instances(&mut full, 17, &root, rows.as_flattened(), &colors).unwrap();
        assert_eq!(channel, full);
        rows[1][12] = 19.;
        pack_channel(&mut first, &channel, &root, rows.as_flattened(), &[]).unwrap();
        pack_instances(&mut full, 17, &root, rows.as_flattened(), &colors).unwrap();
        assert_eq!(first, full);
        assert!(pack_channel(&mut first, &[], &[], &[], &colors).is_err());
        assert!(pack_channel(&mut first, &channel, &[], &[], &colors[3..]).is_err());
        assert!(pack_channel(&mut first, &channel, &root, &rows[0], &[]).is_err());
        assert!(pack_channel(&mut first, &channel, &[], &[], &[]).is_err());
        assert!(pack_channel(&mut first, &channel, &root, &[], &colors).is_err());
        assert!(pack_channel(&mut first, &channel, &root, rows.as_flattened(), &colors).is_err());
        assert_eq!(first, full);
    }

    #[test]
    fn instance_palette_rows_preserve_per_instance_materials() {
        let identity = Mat4::IDENTITY.to_cols_array();
        let parent = Mat4::from_translation(Vec3::X).to_cols_array();
        let matrices = [identity, identity];
        let mut out = Vec::new();
        pack_instances(
            &mut out,
            255,
            &parent,
            matrices.as_flattened(),
            &[1., 0., 0., 0., 0., 1., 0., 254.],
        )
        .unwrap();
        assert_eq!(out[0].color, [255, 0, 0, 0]);
        assert_eq!(out[1].color, [0, 255, 0, 254]);
        assert_eq!(out[1].matrix, parent);
        for slot in [-1., 1.5, 255., f32::NAN] {
            assert!(pack_instances(&mut out, 255, &[], &identity, &[1., 0., 1., slot]).is_err());
        }
    }

    #[test]
    fn instance_packets_preserve_world_transforms_and_dynamic_tints() {
        let identity = Mat4::IDENTITY.to_cols_array();
        let parent = Mat4::from_rotation_y(0.7);
        let rows: Vec<_> = (0..35)
            .map(|i| Mat4::from_translation(Vec3::new(i as f32, 0., 2.)).to_cols_array())
            .collect();
        let colors: Vec<_> = (0..rows.len())
            .map(|i| [0.1 * (i % 4) as f32, if i < 25 { 0.1 } else { 0.45 }, 1.])
            .collect();
        let mut out = Vec::new();
        for root in [None, Some(Mat4::IDENTITY), Some(parent)] {
            let p = root.map(|m| m.to_cols_array());
            for tinted in [true, false] {
                let tint = if tinted { colors.as_flattened() } else { &[] };
                pack_instances(
                    &mut out,
                    42,
                    p.as_slice().as_flattened(),
                    rows.as_flattened(),
                    tint,
                )
                .unwrap();
                assert_eq!(out.len(), rows.len());
                for (i, inst) in out.iter().enumerate() {
                    assert_eq!(
                        inst.matrix,
                        (root.unwrap_or(Mat4::IDENTITY) * Mat4::from_cols_array(&rows[i]))
                            .to_cols_array()
                    );
                    let rgb = if tinted {
                        colors[i].map(srgb)
                    } else {
                        [255; 3]
                    };
                    assert_eq!(&inst.color[..3], rgb);
                    assert_eq!(inst.color[3], 42);
                }
            }
        }
        assert!(pack_instances(&mut out, 0, &identity[..15], &identity, &[]).is_err());
        assert!(pack_instances(&mut out, 0, &identity, &identity, &[1.; 4]).is_err());
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
#[ignore = "requires a wgpu adapter"]
fn gpu_bridge_retires_exact_revisions_and_pass_resources() {
    let adapter =
        pollster::block_on(wgpu::Instance::default().request_adapter(&Default::default())).unwrap();
    let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
        required_features: tide3d::driven::optional_features(&adapter),
        ..Default::default()
    }))
    .unwrap();
    let mut bridge = Bridge::new(&device, &queue);
    let verts = [
        0., 0., 0., 0., 0., 1., 0., 0., 1., 0., 0., 0., 0., 1., 1., 0., 0., 1., 0., 0., 0., 1., 0.,
        1.,
    ];
    let upload =
        |b: &mut Bridge, draw, key| b.upload(draw, &verts, vec![0, 1, 2], 1, 1, vec![255; 4], key);
    let share =
        |b: &mut Bridge, draw, key| b.upload(draw, &verts, vec![0, 1, 2], 0, 0, vec![], key);
    for epoch in 0..3 {
        for i in 1..=32 {
            let key = 2 * i;
            upload(&mut bridge, 1, key).unwrap();
            share(&mut bridge, 2, key).unwrap();
            assert!(upload(&mut bridge, 1, key).is_err());
            assert!(
                bridge
                    .upload(1, &verts, vec![0, 1, 99], 1, 1, vec![255; 4], key + 1)
                    .is_err()
            );
            assert_eq!(bridge.images.len(), 1);
            assert_eq!(bridge.images[&key].pixels.strong_count(), 2);
            upload(&mut bridge, 1, key + 1).unwrap();
            assert_eq!(bridge.images.len(), 2);
            share(&mut bridge, 2, key + 1).unwrap();
            assert!(share(&mut bridge, 3, key).is_err());
            assert_eq!(bridge.images.len(), 1);
            bridge.pbr_texture(i, 1, 1, &[255; 4], None).unwrap();
            assert!(bridge.pbr_texture(i, 1, 1, &[255; 4], None).is_err());
            let bytes = (size_of_val(&verts) + 3 * size_of::<u32>()) as f64;
            let previous = f64::from((i - 1) * 2);
            assert_eq!(
                bridge.residency(),
                [2., 0., 2. * bytes, 0., previous, previous * bytes, 1., 1.]
            );
            let parent = Mat4::IDENTITY.to_cols_array();
            bridge.sync(2, 0, &[], &parent, &[]).unwrap();
            assert_eq!(&bridge.residency()[..4], &[2., 1., 2. * bytes, 68.]);
            // Empty draws can still own their geometry and instance capacity.
            bridge.sync(2, 0, &[], &[], &[]).unwrap();
            assert_eq!(&bridge.residency()[..4], &[2., 0., 2. * bytes, 68.]);
            bridge.pbr_texture(i, 0, 0, &[], None).unwrap();
            bridge.remove(1);
            assert_eq!(
                bridge.residency(),
                [
                    1.,
                    0.,
                    bytes,
                    68.,
                    previous + 1.,
                    (previous + 1.) * bytes,
                    1.,
                    0.,
                ]
            );
            bridge.remove(2);
            bridge.remove(2);
            assert_eq!(
                bridge.residency(),
                [
                    0.,
                    0.,
                    0.,
                    0.,
                    previous + 2.,
                    (previous + 2.) * bytes,
                    0.,
                    0.
                ]
            );
            assert!(
                bridge.images.is_empty()
                    && bridge.batch_images.is_empty()
                    && bridge.surfaces.is_empty()
            );
            assert!(share(&mut bridge, 1, key + 1).is_err());
        }
        upload(&mut bridge, 1, 100).unwrap();
        bridge.pbr_texture(1, 1, 1, &[255; 4], None).unwrap();
        bridge.clear();
        assert_eq!(bridge.residency(), [0.; 8]);
        assert!(
            bridge.images.is_empty()
                && bridge.batch_images.is_empty()
                && bridge.surfaces.is_empty()
        );
        assert!(share(&mut bridge, 2, 100).is_err(), "stale epoch {epoch}");
    }
    #[cfg(feature = "live-targets")]
    targets::check_retirement(&device, &queue);
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
fn gpu_bridge_uploads_bc7_and_astc_compressed_textures_at_4x_vram() {
    let Ok(adapter) =
        pollster::block_on(wgpu::Instance::default().request_adapter(&Default::default()))
    else {
        return;
    };
    let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
        required_features: tide3d::driven::optional_features(&adapter),
        ..Default::default()
    }))
    .unwrap();
    let mut bridge = Bridge::new(&device, &queue);
    let caps = bridge.compressed_formats();
    let verts = [
        0., 0., 0., 0., 0., 1., 0., 0., 1., 0., 0., 0., 0., 1., 1., 0., 0., 1., 0., 0., 0., 1., 0.,
        1.,
    ];
    bridge
        .upload(1, &verts, vec![0, 1, 2], 0, 0, Vec::new(), 0)
        .unwrap();

    // 256x256 RGBA8 = 262,144 B -> BC7 = 65,536 B (exact 4:1 VRAM compression).
    let rgba256 = [120u8, 165, 210, 255].repeat(256 * 256);
    let bc7 = tide3d::forge_ktx2::encode_bc7_mode6(&rgba256, 256, 256).unwrap();
    assert_eq!(bc7.len(), 65_536);
    bridge
        .compressed_base(1, 256, 256, mips::COMPRESSED_BC7, true, 0, &bc7)
        .unwrap();
    bridge
        .compressed_pbr_image(10, 256, 256, mips::COMPRESSED_BC7, false, &bc7)
        .unwrap();
    if (caps & 1) != 0 {
        assert_eq!(bridge.compressed_residency(), [2.0, 131_072.0]);
    }
    if (caps & 2) != 0 {
        let rgba64 = [90u8, 140, 180, 255].repeat(64 * 64);
        let astc = tide3d::forge_ktx2::encode_astc_4x4(&rgba64, 64, 64).unwrap();
        assert_eq!(astc.len(), 4_096);
        bridge
            .compressed_pbr_image(11, 64, 64, mips::COMPRESSED_ASTC_4X4, true, &astc)
            .unwrap();
        assert_eq!(bridge.compressed_residency(), [3.0, 135_168.0]);
        bridge.pbr_image(11, 0, 0, &[]).unwrap();
    }
    bridge.remove(1);
    bridge.pbr_image(10, 0, 0, &[]).unwrap();
    assert_eq!(bridge.compressed_residency(), [0.0, 0.0]);
}
