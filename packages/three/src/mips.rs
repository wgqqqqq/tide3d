//! Complete, manually supplied RGBA8 mip pyramids. Both the ordinary
//! scene and custom shader paths use the same byte order and sampler flags.
use tide3d::wgpu::{self as gpu, util::DeviceExt};

pub const MANUAL: u32 = 128;
pub const SINGLE: u32 = 2048;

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
    let expected = if single {
        (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
    } else {
        byte_count(width, height)
    };
    if single == (flags & MANUAL != 0)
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
        bytes,
    );
    let filter = |bit| {
        if flags & bit != 0 {
            gpu::FilterMode::Nearest
        } else {
            gpu::FilterMode::Linear
        }
    };
    let address = |bit| {
        if flags & bit != 0 {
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
        address_mode_u: address(16u32),
        address_mode_v: address(1024u32),
        ..Default::default()
    });
    Ok((texture.create_view(&Default::default()), sampler))
}

#[cfg(test)]
mod tests {
    use super::*;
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
}
