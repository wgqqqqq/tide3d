//! Hardware-standard BC7 Mode 6 block compression/decompression and Khronos KTX2 v2.0
//! container encoding/decoding in pure Rust (`#![forbid(unsafe_code)]`, zero external deps).

/// Khronos KTX2 v2.0 magic identifier (12 bytes).
pub const KTX2_IDENTIFIER: [u8; 12] = [
    0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A,
];

pub const VK_FORMAT_BC7_UNORM_BLOCK: u32 = 145;
pub const VK_FORMAT_BC7_SRGB_BLOCK: u32 = 146;

/// Exact Khronos BC7 4-bit interpolation weights (64-scale).
const BC7_WEIGHTS_4: [u32; 16] = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];

struct BitWriter {
    bits: u128,
    pos: u32,
}

impl BitWriter {
    fn new() -> Self {
        Self { bits: 0, pos: 0 }
    }
    #[inline]
    fn write(&mut self, value: u32, count: u32) {
        let mask = (1u128 << count) - 1;
        self.bits |= ((value as u128) & mask) << self.pos;
        self.pos += count;
    }
    #[inline]
    fn finish(self) -> [u8; 16] {
        self.bits.to_le_bytes()
    }
}

struct BitReader {
    bits: u128,
    pos: u32,
}

impl BitReader {
    fn new(block: &[u8; 16]) -> Self {
        Self {
            bits: u128::from_le_bytes(*block),
            pos: 0,
        }
    }
    #[inline]
    fn read(&mut self, count: u32) -> u32 {
        let mask = (1u128 << count) - 1;
        let val = ((self.bits >> self.pos) & mask) as u32;
        self.pos += count;
        val
    }
}

#[inline]
fn interpolate_bc7(e0: u8, e1: u8, weight: u32) -> u8 {
    (((64 - weight) * (e0 as u32) + weight * (e1 as u32) + 32) >> 6) as u8
}

/// Encode a single 4x4 RGBA8 block using Khronos BC7 Mode 6 (7-bit RGBA endpoints + 2 p-bits + 4-bit indices).
fn encode_block_mode6(pixels: &[[u8; 4]; 16]) -> [u8; 16] {
    // Find principal axis endpoints via luminance min/max across the 16 texels (fast & clean for PBR).
    let mut min_lum = i32::MAX;
    let mut max_lum = i32::MIN;
    let mut min_idx = 0usize;
    let mut max_idx = 0usize;
    for (i, p) in pixels.iter().enumerate() {
        let lum = (p[0] as i32) * 3 + (p[1] as i32) * 6 + (p[2] as i32) + (p[3] as i32);
        if lum < min_lum {
            min_lum = lum;
            min_idx = i;
        }
        if lum > max_lum {
            max_lum = lum;
            max_idx = i;
        }
    }
    let mut ep0 = pixels[min_idx];
    let mut ep1 = pixels[max_idx];

    // Quantize to 7-bit endpoints + 1 p-bit (matching effective 8-bit values accurately).
    let mut p0_bit = (((ep0[0] & 1) + (ep0[1] & 1) + (ep0[2] & 1) + (ep0[3] & 1)) >= 2) as u8;
    let mut p1_bit = (((ep1[0] & 1) + (ep1[1] & 1) + (ep1[2] & 1) + (ep1[3] & 1)) >= 2) as u8;
    let mut q0 = [ep0[0] >> 1, ep0[1] >> 1, ep0[2] >> 1, ep0[3] >> 1];
    let mut q1 = [ep1[0] >> 1, ep1[1] >> 1, ep1[2] >> 1, ep1[3] >> 1];

    let reconstruct = |q: [u8; 4], pb: u8| -> [u8; 4] {
        [
            (q[0] << 1) | pb,
            (q[1] << 1) | pb,
            (q[2] << 1) | pb,
            (q[3] << 1) | pb,
        ]
    };

    ep0 = reconstruct(q0, p0_bit);
    ep1 = reconstruct(q1, p1_bit);

    let find_best_index = |px: [u8; 4], a: [u8; 4], b: [u8; 4]| -> u32 {
        let mut best_i = 0u32;
        let mut best_err = u32::MAX;
        for (i, &w) in BC7_WEIGHTS_4.iter().enumerate() {
            let dr = (interpolate_bc7(a[0], b[0], w) as i32 - px[0] as i32).unsigned_abs();
            let dg = (interpolate_bc7(a[1], b[1], w) as i32 - px[1] as i32).unsigned_abs();
            let db = (interpolate_bc7(a[2], b[2], w) as i32 - px[2] as i32).unsigned_abs();
            let da = (interpolate_bc7(a[3], b[3], w) as i32 - px[3] as i32).unsigned_abs();
            let err = dr * dr + dg * dg + db * db + da * da;
            if err < best_err {
                best_err = err;
                best_i = i as u32;
            }
        }
        best_i
    };

    let mut indices = [0u32; 16];
    for (i, &px) in pixels.iter().enumerate() {
        indices[i] = find_best_index(px, ep0, ep1);
    }

    // BC7 anchor index 0 omits its MSB (must be in 0..=7). Swap endpoints if index[0] >= 8.
    if indices[0] >= 8 {
        std::mem::swap(&mut q0, &mut q1);
        std::mem::swap(&mut p0_bit, &mut p1_bit);
        for idx in &mut indices {
            *idx = 15 - *idx;
        }
    }

    let mut w = BitWriter::new();
    // Mode 6 tag: 6 zero bits followed by 1 one bit = 0b1000000 (7 bits)
    w.write(0x40, 7);
    // Endpoints: R0, R1, G0, G1, B0, B1, A0, A1 (7 bits each)
    for ch in 0..4 {
        w.write(q0[ch] as u32, 7);
        w.write(q1[ch] as u32, 7);
    }
    // P-bits: P0, P1 (1 bit each)
    w.write(p0_bit as u32, 1);
    w.write(p1_bit as u32, 1);
    // Anchor index 0 (3 bits), remaining 15 indices (4 bits each)
    w.write(indices[0], 3);
    for &idx in &indices[1..] {
        w.write(idx, 4);
    }
    w.finish()
}

/// Decode a single BC7 Mode 6 block back into 4x4 RGBA8 pixels.
fn decode_block_mode6(block: &[u8; 16]) -> Result<[[u8; 4]; 16], &'static str> {
    let mut r = BitReader::new(block);
    let mode = r.read(7);
    if mode != 0x40 {
        return Err("Expected BC7 Mode 6 block");
    }
    let mut q0 = [0u8; 4];
    let mut q1 = [0u8; 4];
    for ch in 0..4 {
        q0[ch] = r.read(7) as u8;
        q1[ch] = r.read(7) as u8;
    }
    let p0 = r.read(1) as u8;
    let p1 = r.read(1) as u8;
    let ep0 = [
        (q0[0] << 1) | p0,
        (q0[1] << 1) | p0,
        (q0[2] << 1) | p0,
        (q0[3] << 1) | p0,
    ];
    let ep1 = [
        (q1[0] << 1) | p1,
        (q1[1] << 1) | p1,
        (q1[2] << 1) | p1,
        (q1[3] << 1) | p1,
    ];
    let mut out = [[0u8; 4]; 16];
    for (i, dst) in out.iter_mut().enumerate() {
        let idx = r.read(if i == 0 { 3 } else { 4 }) as usize;
        let w = BC7_WEIGHTS_4[idx];
        *dst = [
            interpolate_bc7(ep0[0], ep1[0], w),
            interpolate_bc7(ep0[1], ep1[1], w),
            interpolate_bc7(ep0[2], ep1[2], w),
            interpolate_bc7(ep0[3], ep1[3], w),
        ];
    }
    Ok(out)
}

/// Compress an RGBA8 image into hardware-standard BC7 Mode 6 blocks (exact 4:1 compression).
pub fn encode_bc7_mode6(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, &'static str> {
    if width == 0 || height == 0 || !width.is_multiple_of(4) || !height.is_multiple_of(4) {
        return Err("BC7 encoding requires non-zero dimensions divisible by 4");
    }
    let expected = (width as usize) * (height as usize) * 4;
    if rgba.len() != expected {
        return Err("RGBA8 buffer length does not match width * height * 4");
    }
    let bx = (width / 4) as usize;
    let by = (height / 4) as usize;
    let mut out = Vec::with_capacity(bx * by * 16);
    let stride = width as usize;

    for ty in 0..by {
        for tx in 0..bx {
            let mut block = [[0u8; 4]; 16];
            for py in 0..4 {
                let sy = ty * 4 + py;
                for px in 0..4 {
                    let sx = tx * 4 + px;
                    let o = (sy * stride + sx) * 4;
                    block[py * 4 + px] = [rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]];
                }
            }
            out.extend_from_slice(&encode_block_mode6(&block));
        }
    }
    Ok(out)
}

/// Decompress BC7 Mode 6 blocks back into tightly packed RGBA8 pixels.
pub fn decode_bc7_mode6(bc7: &[u8], width: u32, height: u32) -> Result<Vec<u8>, &'static str> {
    if width == 0 || height == 0 || !width.is_multiple_of(4) || !height.is_multiple_of(4) {
        return Err("BC7 decoding requires non-zero dimensions divisible by 4");
    }
    let bx = (width / 4) as usize;
    let by = (height / 4) as usize;
    if bc7.len() != bx * by * 16 {
        return Err("BC7 buffer length does not match block count * 16");
    }
    let stride = width as usize;
    let mut rgba = vec![0u8; stride * (height as usize) * 4];
    for ty in 0..by {
        for tx in 0..bx {
            let bi = (ty * bx + tx) * 16;
            let raw: &[u8; 16] = bc7[bi..bi + 16].try_into().unwrap();
            let pixels = decode_block_mode6(raw)?;
            for py in 0..4 {
                let sy = ty * 4 + py;
                for px in 0..4 {
                    let sx = tx * 4 + px;
                    let o = (sy * stride + sx) * 4;
                    rgba[o..o + 4].copy_from_slice(&pixels[py * 4 + px]);
                }
            }
        }
    }
    Ok(rgba)
}

/// Wrap an RGBA8 texture into a Khronos KTX2 v2.0 BC7 file (`VK_FORMAT_BC7_UNORM_BLOCK` or `SRGB`).
pub fn encode_ktx2_bc7(
    rgba: &[u8],
    width: u32,
    height: u32,
    srgb: bool,
) -> Result<Vec<u8>, &'static str> {
    let bc7 = encode_bc7_mode6(rgba, width, height)?;

    // Build minimal Khronos Basic Data Format Descriptor (DFD) for BC7 (44 bytes total).
    let mut dfd = Vec::with_capacity(44);
    dfd.extend_from_slice(&44u32.to_le_bytes()); // dfdTotalSize
    dfd.extend_from_slice(&0u16.to_le_bytes()); // vendorId
    dfd.extend_from_slice(&0u16.to_le_bytes()); // descriptorType (KHR_DF_KHR_DESCRIPTORTYPE_BASICFORMAT)
    dfd.extend_from_slice(&2u16.to_le_bytes()); // versionNumber = 2
    dfd.extend_from_slice(&40u16.to_le_bytes()); // descriptorBlockSize = 24 + 16 (1 sample)
    dfd.push(135); // colorModel = KHR_DF_MODEL_BC7
    dfd.push(1); // colorPrimaries = BT709
    dfd.push(if srgb { 2 } else { 1 }); // transferFunction = SRGB(2) or LINEAR(1)
    dfd.push(0); // flags = straight alpha
    dfd.extend_from_slice(&[3, 3, 0, 0]); // texelBlockDimension: 4x4x1x1 (stored as dim-1)
    dfd.extend_from_slice(&[16, 0, 0, 0, 0, 0, 0, 0]); // bytesPlane[0..8]: 16 bytes per block
    // Single 128-bit BC7 sample descriptor (16 bytes)
    dfd.extend_from_slice(&0u16.to_le_bytes()); // bitOffset
    dfd.push(127); // bitLength - 1
    dfd.push(0); // channelType = RGBA/BC7 color
    dfd.extend_from_slice(&[0, 0, 0, 0]); // samplePosition[0..4]
    dfd.extend_from_slice(&0u32.to_le_bytes()); // sampleLower
    dfd.extend_from_slice(&u32::MAX.to_le_bytes()); // sampleUpper

    let header_bytes = 80u32;
    let level_index_bytes = 24u32; // 1 mip level (3 * u64)
    let dfd_offset = header_bytes + level_index_bytes; // 104
    let dfd_len = dfd.len() as u32; // 44
    // Align level 0 payload to 16 bytes per KTX2 spec for 16-byte BC7 blocks.
    let data_offset = (dfd_offset + dfd_len).div_ceil(16) * 16; // 160
    let data_len = bc7.len() as u64;

    let mut out = Vec::with_capacity(data_offset as usize + bc7.len());
    out.extend_from_slice(&KTX2_IDENTIFIER);
    out.extend_from_slice(
        &(if srgb {
            VK_FORMAT_BC7_SRGB_BLOCK
        } else {
            VK_FORMAT_BC7_UNORM_BLOCK
        })
        .to_le_bytes(),
    );
    out.extend_from_slice(&1u32.to_le_bytes()); // typeSize
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // pixelDepth
    out.extend_from_slice(&0u32.to_le_bytes()); // layerCount
    out.extend_from_slice(&1u32.to_le_bytes()); // faceCount
    out.extend_from_slice(&1u32.to_le_bytes()); // levelCount
    out.extend_from_slice(&0u32.to_le_bytes()); // supercompressionScheme = None
    // Index (32 bytes): dfdOffset, dfdLength, kvdOffset, kvdLength, sgdOffset, sgdLength
    out.extend_from_slice(&dfd_offset.to_le_bytes());
    out.extend_from_slice(&dfd_len.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u64.to_le_bytes());
    out.extend_from_slice(&0u64.to_le_bytes());
    // Level 0 index (24 bytes)
    out.extend_from_slice(&(data_offset as u64).to_le_bytes());
    out.extend_from_slice(&data_len.to_le_bytes());
    out.extend_from_slice(&data_len.to_le_bytes());
    // DFD + alignment padding + BC7 blocks
    out.extend_from_slice(&dfd);
    out.resize(data_offset as usize, 0);
    out.extend_from_slice(&bc7);
    Ok(out)
}

/// Decoded KTX2 BC7 texture metadata + RGBA8 pixels.
#[derive(Debug, Clone)]
pub struct DecodedKtx2 {
    pub width: u32,
    pub height: u32,
    pub vk_format: u32,
    pub srgb: bool,
    pub rgba: Vec<u8>,
}

/// Parse and decode a KTX2 v2.0 BC7 Mode 6 file back to RGBA8.
pub fn decode_ktx2_bc7(bytes: &[u8]) -> Result<DecodedKtx2, &'static str> {
    if bytes.len() < 104 || bytes[0..12] != KTX2_IDENTIFIER {
        return Err("Invalid KTX2 magic identifier");
    }
    let u32_at = |off: usize| u32::from_le_bytes(bytes[off..off + 4].try_into().unwrap());
    let u64_at = |off: usize| u64::from_le_bytes(bytes[off..off + 8].try_into().unwrap());

    let vk_format = u32_at(12);
    if vk_format != VK_FORMAT_BC7_UNORM_BLOCK && vk_format != VK_FORMAT_BC7_SRGB_BLOCK {
        return Err("Unsupported KTX2 vkFormat (expected BC7_UNORM or BC7_SRGB)");
    }
    let width = u32_at(20);
    let height = u32_at(24);
    let level_count = u32_at(40);
    let supercompression = u32_at(44);
    if level_count < 1 || supercompression != 0 {
        return Err("Unsupported KTX2 level count or supercompression");
    }
    let byte_offset = u64_at(80) as usize;
    let byte_length = u64_at(88) as usize;
    if byte_offset + byte_length > bytes.len() {
        return Err("Truncated KTX2 level 0 payload");
    }
    let rgba = decode_bc7_mode6(
        &bytes[byte_offset..byte_offset + byte_length],
        width,
        height,
    )?;
    Ok(DecodedKtx2 {
        width,
        height,
        vk_format,
        srgb: vk_format == VK_FORMAT_BC7_SRGB_BLOCK,
        rgba,
    })
}

/// Encode an RGBA8 texture into Khronos ASTC 4x4 LDR blocks (16 bytes per 4x4 block,
/// exact 4:1 compression) for mobile iOS/Android and Apple Silicon GPUs.
/// Uses exact lossless Void-Extent for solid 4x4 blocks and 1-partition CEM 12
/// (LDR RGBA Direct) with 4x4 2-bit weight grid for textured blocks.
pub fn encode_astc_4x4(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, &'static str> {
    if width == 0 || height == 0 || !width.is_multiple_of(4) || !height.is_multiple_of(4) {
        return Err("ASTC 4x4 requires non-zero dimensions divisible by 4");
    }
    let expected = (width as usize) * (height as usize) * 4;
    if rgba.len() != expected {
        return Err("RGBA buffer length does not match width * height * 4");
    }
    let bx = (width / 4) as usize;
    let by = (height / 4) as usize;
    let stride = width as usize;
    let mut out = Vec::with_capacity(bx * by * 16);
    for ty in 0..by {
        for tx in 0..bx {
            let mut block = [[0u8; 4]; 16];
            for py in 0..4 {
                let sy = ty * 4 + py;
                for px in 0..4 {
                    let sx = tx * 4 + px;
                    let o = (sy * stride + sx) * 4;
                    block[py * 4 + px] = [rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]];
                }
            }
            out.extend_from_slice(&encode_astc_block_4x4(&block));
        }
    }
    Ok(out)
}

fn encode_astc_block_4x4(pixels: &[[u8; 4]; 16]) -> [u8; 16] {
    let first = pixels[0];
    if pixels.iter().all(|&p| p == first) {
        // Exact Void-Extent LDR block (Khronos ASTC §23.23):
        // bits[0..8]=0b11111100, bit[9]=0(LDR), bits[10..11]=0b11, bits[12..63]=all 1s
        let mut lo: u64 = 0xFFFF_FFFF_FFFF_FDFCu64;
        let _ = &mut lo;
        let mut bytes = [0u8; 16];
        bytes[0..8].copy_from_slice(&lo.to_le_bytes());
        for (c, &v) in first.iter().enumerate() {
            let v16 = (u16::from(v) << 8) | u16::from(v);
            bytes[8 + c * 2..10 + c * 2].copy_from_slice(&v16.to_le_bytes());
        }
        return bytes;
    }

    // Min/max bounding box endpoints in RGBA (CEM 12 = LDR RGBA Direct, 8-bit per endpoint).
    let mut e0 = [255u8; 4];
    let mut e1 = [0u8; 4];
    for p in pixels {
        for c in 0..4 {
            e0[c] = e0[c].min(p[c]);
            e1[c] = e1[c].max(p[c]);
        }
    }
    let dir = [
        e1[0] as f32 - e0[0] as f32,
        e1[1] as f32 - e0[1] as f32,
        e1[2] as f32 - e0[2] as f32,
        e1[3] as f32 - e0[3] as f32,
    ];
    let denom = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2] + dir[3] * dir[3]).max(1e-6);

    // Block mode: W=4 (B=0), H=4 (A=2), R=4 (0..3 -> 2-bit weights), H=0, D=0 => 0x042 (11 bits)
    // Partition count (2 bits) = 0 (1 partition), CEM (4 bits) = 12 (LDR RGBA Direct).
    let mut bits = 0u128;
    bits |= 0x042u128; // bits 0..10
    bits |= 12u128 << 13; // bits 13..16 (bits 11..12 = 0 for 1 partition)
    // 8 endpoint bytes (r0, r1, g0, g1, b0, b1, a0, a1) at bits 17..80
    let ep_bytes = [e0[0], e1[0], e0[1], e1[1], e0[2], e1[2], e0[3], e1[3]];
    for (i, &b) in ep_bytes.iter().enumerate() {
        bits |= (b as u128) << (17 + i * 8);
    }
    // 16 x 2-bit weights packed in reverse bit order from bit 127 down to bit 96.
    let mut weight_stream: u32 = 0;
    for (i, p) in pixels.iter().enumerate() {
        let dot = (p[0] as f32 - e0[0] as f32) * dir[0]
            + (p[1] as f32 - e0[1] as f32) * dir[1]
            + (p[2] as f32 - e0[2] as f32) * dir[2]
            + (p[3] as f32 - e0[3] as f32) * dir[3];
        let t = (dot / denom).clamp(0.0, 1.0);
        let q = (t * 3.0).round() as u32;
        weight_stream |= (q & 3) << (i * 2);
    }
    for bit_idx in 0..32 {
        if ((weight_stream >> bit_idx) & 1) != 0 {
            bits |= 1u128 << (127 - bit_idx);
        }
    }
    bits.to_le_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bc7_mode6_achieves_4x_compression_with_high_psnr() {
        let w = 64u32;
        let h = 64u32;
        let mut rgba = vec![0u8; (w * h * 4) as usize];
        for y in 0..h {
            for x in 0..w {
                let o = ((y * w + x) * 4) as usize;
                rgba[o] = ((x * 4) & 255) as u8;
                rgba[o + 1] = ((y * 4) & 255) as u8;
                rgba[o + 2] = (((x + y) * 2) & 255) as u8;
                rgba[o + 3] = 255;
            }
        }
        let bc7 = encode_bc7_mode6(&rgba, w, h).unwrap();
        assert_eq!(bc7.len(), rgba.len() / 4);
        let decoded = decode_bc7_mode6(&bc7, w, h).unwrap();
        let mse: f64 = rgba
            .iter()
            .zip(decoded.iter())
            .map(|(&a, &b)| {
                let d = a as f64 - b as f64;
                d * d
            })
            .sum::<f64>()
            / rgba.len() as f64;
        let psnr = 10.0 * (255.0_f64 * 255.0 / mse.max(1e-9)).log10();
        assert!(psnr > 34.0, "Expected BC7 PSNR > 34 dB, got {psnr:.2} dB");
    }

    #[test]
    fn ktx2_bc7_round_trips_cleanly() {
        let rgba = [120u8, 160, 200, 255].repeat(32 * 32);
        let ktx2 = encode_ktx2_bc7(&rgba, 32, 32, true).unwrap();
        assert_eq!(&ktx2[0..12], &KTX2_IDENTIFIER);
        let parsed = decode_ktx2_bc7(&ktx2).unwrap();
        assert_eq!(parsed.width, 32);
        assert_eq!(parsed.height, 32);
        assert!(parsed.srgb);
        for (a, b) in parsed.rgba.iter().zip(rgba.iter()) {
            assert!(
                a.abs_diff(*b) <= 1,
                "expected <=1/255 BC7 quantization error, got {a} vs {b}"
            );
        }
    }
}
