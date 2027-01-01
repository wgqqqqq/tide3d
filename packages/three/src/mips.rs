//! Complete, generated or manually supplied RGBA8 mip pyramids. Both the ordinary
//! scene and custom shader paths use the same byte order and sampler flags.
use tide3d::wgpu::{self as gpu, util::DeviceExt};

pub const MANUAL: u32 = 128;
pub const SINGLE: u32 = 2048;
pub(super) const AUTOMATIC: u32 = 4096;

fn byte_count(width: u32, height: u32) -> Option<usize> {
    if width == 0 || height == 0 {
        return None;
    }
    let mut total = 0usize;
    for level in 0..=width.max(height).ilog2() {
        let w = (width >> level).max(1) as usize;
        let h = (height >> level).max(1) as usize;
        total = total.checked_add(w.checked_mul(h)?.checked_mul(4)?)?;
    }
    Some(total)
}

/// Downsample tightly packed RGBA8 in linear light. Use area weights for
/// odd rectangular dimensions so the last row or column never disappears.
pub(super) fn generated(mut w: u32, mut h: u32, rgba: &[u8], srgb: bool) -> Vec<u8> {
    let decode = std::array::from_fn::<_, 256, _>(|i| {
        let v = i as f32 / 255.;
        if !srgb {
            v
        } else if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    });
    let mut data = Vec::with_capacity(byte_count(w, h).expect("validated texture dimensions"));
    data.extend_from_slice(rgba);
    let mut base = 0;
    while w > 1 || h > 1 {
        let (nw, nh) = ((w / 2).max(1), (h / 2).max(1));
        let next = data.len();
        for y in 0..nh {
            let (top, bottom) = (y * h, (y + 1) * h);
            for x in 0..nw {
                let (left, right) = (x * w, (x + 1) * w);
                let mut rgb = [0.; 3];
                let mut alpha = 0.;
                for sy in top / nh..bottom.div_ceil(nh) {
                    let dy = bottom.min((sy + 1) * nh) - top.max(sy * nh);
                    for sx in left / nw..right.div_ceil(nw) {
                        let dx = right.min((sx + 1) * nw) - left.max(sx * nw);
                        let weight = (dx * dy) as f32 / (w * h) as f32;
                        let src = base + 4 * (sx + sy * w) as usize;
                        for c in 0..3 {
                            rgb[c] += decode[data[src + c] as usize] * weight;
                        }
                        alpha += data[src + 3] as f32 * weight;
                    }
                }
                for v in rgb {
                    let encoded = if !srgb {
                        v
                    } else if v <= 0.0031308 {
                        v * 12.92
                    } else {
                        1.055 * v.powf(1. / 2.4) - 0.055
                    };
                    data.push((encoded * 255.).round() as u8);
                }
                data.push(alpha.round() as u8);
            }
        }
        (base, w, h) = (next, nw, nh);
    }
    data
}

pub fn uploaded(
    device: &gpu::Device,
    queue: &gpu::Queue,
    width: u32,
    height: u32,
    flags: u32,
    bytes: &[u8],
) -> Result<(gpu::TextureView, gpu::Sampler), String> {
    let single = flags & SINGLE != 0;
    let generate = flags & AUTOMATIC != 0;
    let expected = if single || generate {
        (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
    } else {
        byte_count(width, height)
    };
    let anisotropy_clamp = 1 + ((flags >> 15) & 15) as u16;
    if (flags & (MANUAL | SINGLE | AUTOMATIC)).count_ones() != 1
        || (anisotropy_clamp > 1 && flags & (8 | 256 | 512) != 0)
        || width == 0
        || height == 0
        || flags & (1 | 2 | 4 | 64) != 0
        || width.max(height) > device.limits().max_texture_dimension_2d
        || expected != Some(bytes.len())
    {
        return Err("Expected a complete RGBA8 mip chain, largest level first".into());
    }
    let format = if flags & 32 != 0 {
        gpu::TextureFormat::Rgba8UnormSrgb
    } else {
        gpu::TextureFormat::Rgba8Unorm
    };
    let chain = generate.then(|| generated(width, height, bytes, flags & 32 != 0));
    let texture = device.create_texture_with_data(
        queue,
        &gpu::TextureDescriptor {
            label: Some("Three sampled base"),
            size: gpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: if single {
                1
            } else {
                width.max(height).ilog2() + 1
            },
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format,
            usage: gpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        },
        gpu::util::TextureDataOrder::LayerMajor,
        chain.as_deref().unwrap_or(bytes),
    );
    let filter = |bit| {
        if flags & bit != 0 {
            gpu::FilterMode::Nearest
        } else {
            gpu::FilterMode::Linear
        }
    };
    let address = |bit, mirror| {
        if flags & mirror != 0 {
            gpu::AddressMode::MirrorRepeat
        } else if flags & bit != 0 {
            gpu::AddressMode::Repeat
        } else {
            gpu::AddressMode::ClampToEdge
        }
    };
    let sampler = device.create_sampler(&gpu::SamplerDescriptor {
        mag_filter: filter(8u32),
        min_filter: filter(256u32),
        mipmap_filter: if flags & 512 != 0 {
            gpu::MipmapFilterMode::Nearest
        } else {
            gpu::MipmapFilterMode::Linear
        },
        address_mode_u: address(16u32, 8192u32),
        address_mode_v: address(1024u32, 16384u32),
        anisotropy_clamp,
        ..Default::default()
    });
    Ok((texture.create_view(&Default::default()), sampler))
}

pub const COMPRESSED_BC7: u32 = 1;
pub const COMPRESSED_ASTC_4X4: u32 = 2;

/// Upload a 4x4 block-compressed texture (BC7 or ASTC 4x4) directly to GPU VRAM,
/// falling back transparently to CPU BC7 decode on adapters without BC support.
#[allow(clippy::too_many_arguments)]
pub fn uploaded_compressed(
    device: &gpu::Device,
    queue: &gpu::Queue,
    width: u32,
    height: u32,
    format_code: u32,
    srgb: bool,
    flags: u32,
    blocks: &[u8],
) -> Result<(gpu::TextureView, gpu::Sampler, usize), String> {
    if width == 0
        || height == 0
        || !width.is_multiple_of(4)
        || !height.is_multiple_of(4)
        || width.max(height) > device.limits().max_texture_dimension_2d
    {
        return Err("Compressed texture dimensions must be positive multiples of 4".into());
    }
    let expected = ((width / 4) as usize)
        .checked_mul((height / 4) as usize)
        .and_then(|n| n.checked_mul(16));
    if expected != Some(blocks.len()) {
        return Err("Compressed block buffer size mismatch".into());
    }

    let features = device.features();
    let (format, payload): (gpu::TextureFormat, std::borrow::Cow<'_, [u8]>) = match format_code {
        COMPRESSED_BC7 => {
            if features.contains(gpu::Features::TEXTURE_COMPRESSION_BC) {
                (
                    if srgb {
                        gpu::TextureFormat::Bc7RgbaUnormSrgb
                    } else {
                        gpu::TextureFormat::Bc7RgbaUnorm
                    },
                    std::borrow::Cow::Borrowed(blocks),
                )
            } else {
                let decoded = tide3d::forge_ktx2::decode_bc7_mode6(blocks, width, height)
                    .map_err(|e| e.to_owned())?;
                (
                    if srgb {
                        gpu::TextureFormat::Rgba8UnormSrgb
                    } else {
                        gpu::TextureFormat::Rgba8Unorm
                    },
                    std::borrow::Cow::Owned(decoded),
                )
            }
        }
        COMPRESSED_ASTC_4X4 => {
            if !features.contains(gpu::Features::TEXTURE_COMPRESSION_ASTC) {
                return Err("Device does not support ASTC 4x4 textures".into());
            }
            (
                gpu::TextureFormat::Astc {
                    block: gpu::AstcBlock::B4x4,
                    channel: if srgb {
                        gpu::AstcChannel::UnormSrgb
                    } else {
                        gpu::AstcChannel::Unorm
                    },
                },
                std::borrow::Cow::Borrowed(blocks),
            )
        }
        _ => return Err(format!("Unsupported compressed format code {format_code}")),
    };

    let texture = device.create_texture_with_data(
        queue,
        &gpu::TextureDescriptor {
            label: Some("Tide3D compressed texture"),
            size: gpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format,
            usage: gpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        },
        gpu::util::TextureDataOrder::LayerMajor,
        &payload,
    );
    let filter = |bit| {
        if flags & bit != 0 {
            gpu::FilterMode::Nearest
        } else {
            gpu::FilterMode::Linear
        }
    };
    let address = |bit, mirror| {
        if flags & mirror != 0 {
            gpu::AddressMode::MirrorRepeat
        } else if flags & bit != 0 {
            gpu::AddressMode::Repeat
        } else {
            gpu::AddressMode::ClampToEdge
        }
    };
    let anisotropy_clamp = 1 + ((flags >> 15) & 15) as u16;
    let sampler = device.create_sampler(&gpu::SamplerDescriptor {
        mag_filter: filter(8u32),
        min_filter: filter(256u32),
        mipmap_filter: if flags & 512 != 0 {
            gpu::MipmapFilterMode::Nearest
        } else {
            gpu::MipmapFilterMode::Linear
        },
        address_mode_u: address(16u32, 8192u32),
        address_mode_v: address(1024u32, 16384u32),
        anisotropy_clamp,
        ..Default::default()
    });
    Ok((
        texture.create_view(&Default::default()),
        sampler,
        payload.len(),
    ))
}

// A live revision already owns the source pixels in the renderer. Keep only
// GPU handles for small single-level images; never retain a second pixel copy.
#[derive(Clone)]
pub(super) struct Single {
    pub flags: u32,
    pub binding: (gpu::TextureView, gpu::Sampler),
}

#[derive(Default)]
pub(super) struct Uploads {
    pub bytes: usize,
    pub writes: usize,
}

impl Uploads {
    pub fn record(&mut self, bytes: usize) {
        self.bytes += bytes;
        self.writes += usize::from(bytes != 0);
    }
}

// At most one tightly packed queue write. Trim identical outer rows using
// byte comparisons before inspecting texels at the left and right edges.
fn changed_rect(old: &[u8], new: &[u8], width: usize) -> Option<[usize; 4]> {
    let stride = 4 * width;
    let rows = old.chunks_exact(stride).zip(new.chunks_exact(stride));
    let mut left = width;
    let mut right = 0;
    let mut top = rows.len();
    let mut bottom = 0;
    for (y, (a, b)) in rows.enumerate() {
        if a == b {
            continue;
        }
        top = top.min(y);
        bottom = y + 1;
        let pixels = a.as_chunks::<4>().0.iter().zip(b.as_chunks::<4>().0);
        if let Some(x) = pixels.clone().take(left).position(|(x, y)| x != y) {
            left = x;
        }
        if let Some(x) = pixels.rev().take(width - right).position(|(x, y)| x != y) {
            right = width - x;
        }
    }
    (right > 0).then_some([left, top, right, bottom])
}

impl Single {
    pub fn update(&self, queue: &gpu::Queue, old: &[u8], new: &[u8]) -> usize {
        let texture = self.binding.0.texture();
        let stride = texture.width() as usize;
        let Some([x, y, right, bottom]) = changed_rect(old, new, stride) else {
            return 0;
        };
        let width = right - x;
        let height = bottom - y;
        let mut packed;
        let rows = &new[4 * y * stride..4 * bottom * stride];
        let bytes = if width == stride {
            rows
        } else {
            packed = Vec::with_capacity(4 * width * height);
            for row in rows.chunks_exact(4 * stride) {
                packed.extend_from_slice(&row[4 * x..4 * right]);
            }
            &packed
        };
        queue.write_texture(
            gpu::TexelCopyTextureInfo {
                origin: gpu::Origin3d {
                    x: x as u32,
                    y: y as u32,
                    z: 0,
                },
                ..texture.as_image_copy()
            },
            bytes,
            gpu::TexelCopyBufferLayout {
                bytes_per_row: Some(4 * width as u32),
                ..Default::default()
            },
            gpu::Extent3d {
                width: width as u32,
                height: height as u32,
                depth_or_array_layers: 1,
            },
        );
        bytes.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dirty_rectangle_covers_opposite_edges_and_empty_updates() {
        let before = vec![3u8; 4 * 17 * 8];
        let mut after = before.clone();
        assert_eq!(changed_rect(&before, &after, 17), None);
        after[4 * (17 + 10) + 3] = 0;
        assert_eq!(changed_rect(&before, &after, 17), Some([10, 1, 11, 2]));
        after[4 * (17 * 5 + 3)] = 1;
        assert_eq!(changed_rect(&before, &after, 17), Some([3, 1, 11, 6]));
        after[0] = 2;
        *after.last_mut().unwrap() = 2;
        assert_eq!(changed_rect(&before, &after, 17), Some([0, 0, 17, 8]));
    }

    #[test]
    fn generated_levels_preserve_srgb_and_odd_edges() {
        let row = [0, 0, 0, 0, 255, 255, 255, 255];
        assert_eq!(&generated(2, 1, &row, true)[8..], &[188, 188, 188, 128]);
        assert_eq!(&generated(1, 2, &row, false)[8..], &[128; 4]);
        let mut odd = vec![0; 16];
        odd.extend([255; 4]);
        let chain = generated(5, 1, &odd, false);
        assert_eq!(&chain[20..24], &[0; 4]);
        assert_eq!(&chain[24..28], &[102; 4]);
        assert_eq!(&chain[28..], &[51; 4]);
    }
    #[test]
    fn rectangular_odd_levels_are_tightly_packed() {
        assert_eq!(byte_count(7, 3), Some((21 + 3 + 1) * 4));
        assert_eq!(byte_count(1, 8), Some(60));
        assert_eq!(byte_count(1, 1), Some(4));
        assert_eq!(byte_count(0, 4), None);
        assert_eq!(byte_count(u32::MAX, u32::MAX), None);
    }

    #[test]
    #[cfg(not(target_arch = "wasm32"))]
    #[ignore = "requires a wgpu adapter"]
    fn gpu_scene_filters_preserve_color_data_and_phong_masks()
    -> Result<(), Box<dyn std::error::Error>> {
        use tide3d::{Frame, Mat4};
        let adapter =
            pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
        let mut bridge = crate::Bridge::new(&device, &queue);
        let target = device.create_texture(&gpu::TextureDescriptor {
            label: Some("Three sampling reference strip"),
            size: gpu::Extent3d {
                width: 64,
                height: 8,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format: crate::capture::FORMAT,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let vertices = [[-1., -1.], [1., -1.], [-1., 1.], [1., 1.]]
            .map(|[x, y]| [x, y, 0.5, 0., 0., 1., (x + 1.) * 0.5, (y + 1.) * 0.5]);
        let matrix = Mat4::IDENTITY.to_cols_array();
        let mut view = [0.; 56];
        view[..16].copy_from_slice(&matrix);
        view[18] = 2.;
        view[22..27].copy_from_slice(&[16777215., std::f32::consts::PI, 0., 0., 1.]);
        view[55] = 1.;
        let draw = |bridge: &mut crate::Bridge,
                    material: [f32; 8]|
         -> Result<[u8; 4], Box<dyn std::error::Error>> {
            let mut encoder = device.create_command_encoder(&Default::default());
            bridge.draw(
                Frame {
                    device: &device,
                    queue: &queue,
                    encoder: &mut encoder,
                    target: &target.create_view(&Default::default()),
                    format: target.format(),
                    size: (64, 8),
                },
                &view,
                &material,
            )?;
            queue.submit([encoder.finish()]);
            let pixels = crate::capture::readback(&device, &queue, &target, &|| {})?;
            Ok([8, 9, 54, 55].map(|x| pixels[4 * (64 * 4 + x)]))
        };
        // Repeat a two-texel pattern 96 times over 64 pixels. A base-level
        // nearest sample aliases every other pixel. The 1x1 mip is constant.
        let checker = [64, 64, 64, 255, 255, 255, 255, 255];
        let basic = [1., 1., 1., 0., 0., 1., 0., 0.];
        let mut params = [0.; 48];
        params[4..12].copy_from_slice(&[96., 0., 0., 2., 0., 1., 0., 1.]);
        for (key, flags, expected) in [
            (1, AUTOMATIC | 16 | 32, [192; 4]),
            (2, AUTOMATIC | 16, [208; 4]),
            (3, SINGLE | 16 | 32 | 256 | 8, [255, 64, 255, 64]),
        ] {
            bridge.upload_sampled(
                1,
                vertices.as_flattened(),
                vec![0, 1, 2, 2, 1, 3],
                2,
                1,
                checker.into(),
                key,
                flags,
            )?;
            // Reacquire on different geometry, retire the original draw,
            // then bind a surface. Neither transition may lose the sampler.
            bridge.upload(
                2,
                vertices.as_flattened(),
                vec![0, 1, 2, 2, 1, 3],
                0,
                0,
                vec![],
                key,
            )?;
            bridge.remove(1);
            bridge.sync(2, 0, &[], &matrix, &[])?;
            bridge.pbr_maps(2, 0, 0, 0, &params, 0)?;
            let actual = draw(&mut bridge, basic)?;
            assert!(
                actual.iter().zip(expected).all(|(a, b)| a.abs_diff(b) <= 2),
                "flags {flags}: {actual:?}"
            );
            bridge.remove(2);
            assert!(bridge.images.is_empty());
        }

        // Keep the old revision live while another draw replaces its map.
        // Only an exclusive draw may patch a texel on a later submission.
        let flags = SINGLE | 32 | 256 | 8;
        let upload = |bridge: &mut crate::Bridge, key, bytes: Vec<u8>, flags| {
            bridge.upload_sampled(
                1,
                vertices.as_flattened(),
                vec![0, 1, 2, 2, 1, 3],
                2,
                2,
                bytes,
                key,
                flags,
            )
        };
        let white = vec![255; 16];
        let mut dark = white.clone();
        for i in [0, 8] {
            dark[i..i + 3].fill(0);
        }
        upload(&mut bridge, 10, white.clone(), flags)?;
        bridge.upload(
            2,
            vertices.as_flattened(),
            vec![0, 1, 2, 2, 1, 3],
            0,
            0,
            vec![],
            10,
        )?;
        upload(&mut bridge, 11, dark.clone(), flags)?;
        bridge.sync(2, 0, &[], &matrix, &[])?;
        assert_eq!(draw(&mut bridge, basic)?, [255; 4]);
        assert_eq!(bridge.frame_graph().texture_bytes, 32);
        assert_eq!(bridge.frame_graph().texture_writes, 2);
        bridge.remove(2);
        bridge.sync(1, 0, &[], &matrix, &[])?;
        assert_eq!(draw(&mut bridge, basic)?, [0, 0, 255, 255]);
        assert!(
            bridge
                .upload_sampled(
                    1,
                    vertices.as_flattened(),
                    vec![0, 1, 99],
                    2,
                    2,
                    white.clone(),
                    12,
                    flags
                )
                .is_err()
        );
        assert_eq!(draw(&mut bridge, basic)?, [0, 0, 255, 255]);
        assert_eq!(bridge.frame_graph().texture_bytes, 0);
        for (key, bytes, f, cost) in [
            (12, white.clone(), flags, 8),
            (13, white.clone(), flags, 0),
            (14, white, flags ^ 32, 16),
        ] {
            upload(&mut bridge, key, bytes, f)?;
            assert_eq!(bridge.images.len(), 1);
            assert!(bridge.images.contains_key(&key));
            bridge.sync(1, 0, &[], &matrix, &[])?;
            assert_eq!(draw(&mut bridge, basic)?, [255; 4]);
            assert_eq!(bridge.frame_graph().texture_bytes, cost);
            assert_eq!(bridge.frame_graph().texture_writes, usize::from(cost > 0));
        }
        bridge.remove(1);
        assert!(bridge.images.is_empty());

        // An sRGB Phong mask controls only the direct highlight through R.
        // Its mip at high repeat must be darker than linear averaging of 0/128.
        bridge.upload(
            1,
            vertices.as_flattened(),
            vec![0, 1, 2, 2, 1, 3],
            0,
            0,
            vec![],
            0,
        )?;
        bridge.sync(1, 0, &[], &matrix, &[])?;
        bridge.pbr_texture(1, 2, 1, &[0, 255, 255, 255, 128, 255, 255, 255], Some(true))?;
        let mut phong = [0.; 60];
        phong[2] = -1.;
        phong[12..20].copy_from_slice(&[1., 0., 0., 1., 0., 1., 0., 1.]);
        phong[56..60].copy_from_slice(&[1., 1., 1., 7.]);
        bridge.pbr_maps(1, 1, 0, 0, &phong, 0)?;
        let black = [0., 0., 0., 3., 0., 1., 0., 0.];
        let sharp = draw(&mut bridge, black)?;
        assert!(sharp[0] <= 2 && sharp[3].abs_diff(128) <= 2, "{sharp:?}");
        phong[12] = 96.;
        phong[15] = 2.;
        bridge.pbr_maps(1, 1, 0, 0, &phong, 0)?;
        let blurred = draw(&mut bridge, black)?;
        assert!(blurred.iter().all(|p| p.abs_diff(92) <= 2), "{blurred:?}");
        Ok(())
    }
}
