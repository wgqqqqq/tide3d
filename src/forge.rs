//! Procedural PBR material synthesis usable from pure Rust, WebAssembly and QuickJS.
//!
//! Generates seamless tileable RGBA8 textures (`base_color`, tangent-space `normal`,
//! packed linear `orm` [R=AO, G=Roughness, B=Metalness], and `coat` [R=Clearcoat, G=CoatRoughness])
//! using deterministic integer-hashed 2D noise.

use std::f32::consts::PI;

/// Procedural PBR material preset identifiers shared with the TypeScript SDK.
pub const PRESET_PAINTED_STEEL: u32 = 0;
pub const PRESET_GALVANIZED_STEEL: u32 = 1;
pub const PRESET_WEATHERED_CONCRETE: u32 = 2;
pub const PRESET_WOOD_PLANK: u32 = 3;
pub const PRESET_RUBBER: u32 = 4;
pub const PRESET_ASPHALT: u32 = 5;
pub const PRESET_ROCK: u32 = 6;

/// Multi-channel RGBA8 procedural PBR maps produced by [`bake_material`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BakedPbrMaps {
    pub size: u32,
    pub base_color: Vec<u8>,
    pub normal: Vec<u8>,
    pub orm: Vec<u8>,
    pub coat: Vec<u8>,
}

#[inline]
fn clamp01(x: f32) -> f32 {
    x.clamp(0.0, 1.0)
}

#[inline]
fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[inline]
fn smooth_range(edge0: f32, edge1: f32, x: f32) -> f32 {
    let denom = edge1 - edge0;
    let d = if denom.abs() < 1e-6 { 1e-6 } else { denom };
    let t = clamp01((x - edge0) / d);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn to_byte(v: f32) -> u8 {
    (clamp01(v) * 255.0).round() as u8
}

#[inline]
fn hash2i(x: i32, y: i32, seed: u32) -> f32 {
    let mut h = x
        .wrapping_mul(374_761_393)
        .wrapping_add(y.wrapping_mul(668_265_263))
        .wrapping_add((seed as i32).wrapping_mul(-2_048_144_777));
    h = (h ^ ((h as u32) >> 13) as i32).wrapping_mul(1_274_126_177);
    let u = (h as u32) ^ ((h as u32) >> 16);
    (u as f32) * (1.0 / 4_294_967_296.0)
}

#[inline]
fn tile_value_noise_2d(u: f32, v: f32, period_x: i32, period_y: i32, seed: u32) -> f32 {
    let px = period_x.max(1);
    let py = period_y.max(1);
    let fx = u * px as f32;
    let fy = v * py as f32;
    let x0 = fx.floor() as i32;
    let y0 = fy.floor() as i32;
    let rx = fx - x0 as f32;
    let ry = fy - y0 as f32;
    let tx = rx * rx * (3.0 - 2.0 * rx);
    let ty = ry * ry * (3.0 - 2.0 * ry);
    let ix0 = x0.rem_euclid(px);
    let iy0 = y0.rem_euclid(py);
    let ix1 = if ix0 + 1 < px { ix0 + 1 } else { 0 };
    let iy1 = if iy0 + 1 < py { iy0 + 1 } else { 0 };
    let v00 = hash2i(ix0, iy0, seed);
    let v10 = hash2i(ix1, iy0, seed);
    let v01 = hash2i(ix0, iy1, seed);
    let v11 = hash2i(ix1, iy1, seed);
    let a = v00 + (v10 - v00) * tx;
    let b = v01 + (v11 - v01) * tx;
    a + (b - a) * ty
}

#[inline]
fn tile_fbm_2d(u: f32, v: f32, base_fx: i32, base_fy: i32, octaves: u32, seed: u32) -> f32 {
    let mut sum = 0.0;
    let mut amp = 1.0;
    let mut norm = 0.0;
    let mut fx = base_fx.max(1);
    let mut fy = base_fy.max(1);
    for o in 0..octaves {
        sum += amp
            * tile_value_noise_2d(
                u,
                v,
                fx,
                fy,
                seed.wrapping_add(o.wrapping_mul(1_013_904_223)),
            );
        norm += amp;
        amp *= 0.5;
        fx <<= 1;
        fy <<= 1;
    }
    if norm > 0.0 { sum / norm } else { 0.0 }
}

#[inline]
fn tile_ridged_2d(u: f32, v: f32, base_fx: i32, base_fy: i32, octaves: u32, seed: u32) -> f32 {
    let mut sum = 0.0;
    let mut amp = 1.0;
    let mut norm = 0.0;
    let mut fx = base_fx.max(1);
    let mut fy = base_fy.max(1);
    for o in 0..octaves {
        let n = tile_value_noise_2d(u, v, fx, fy, seed.wrapping_add(o.wrapping_mul(1_664_525)));
        let r = 1.0 - (n * 2.0 - 1.0).abs();
        sum += amp * r * r;
        norm += amp;
        amp *= 0.5;
        fx <<= 1;
        fy <<= 1;
    }
    if norm > 0.0 { sum / norm } else { 0.0 }
}

#[inline]
fn tile_worley_2d(u: f32, v: f32, cells_x: i32, cells_y: i32, seed: u32) -> f32 {
    let cx = cells_x.max(1);
    let cy = cells_y.max(1);
    let fx = u * cx as f32;
    let fy = v * cy as f32;
    let ix = fx.floor() as i32;
    let iy = fy.floor() as i32;
    let seed2 = seed ^ 0x5bd1_e995;
    let mut best_sq = 4.0_f32;
    for dy in -1..=1 {
        let gy = (iy + dy).rem_euclid(cy);
        for dx in -1..=1 {
            let gx = (ix + dx).rem_euclid(cx);
            let ddx = (ix + dx) as f32 + hash2i(gx, gy, seed) - fx;
            let ddy = (iy + dy) as f32 + hash2i(gx, gy, seed2) - fy;
            let d2 = ddx * ddx + ddy * ddy;
            if d2 < best_sq {
                best_sq = d2;
            }
        }
    }
    best_sq.sqrt().min(1.0)
}

fn height_to_normal(height: &[f32], size: usize, strength: f32, out: &mut [u8]) {
    let idx = |x: isize, y: isize| -> usize {
        let wx = x.rem_euclid(size as isize) as usize;
        let wy = y.rem_euclid(size as isize) as usize;
        wy * size + wx
    };
    for y in 0..size {
        let yi = y as isize;
        for x in 0..size {
            let xi = x as isize;
            let tl = height[idx(xi - 1, yi - 1)];
            let t = height[idx(xi, yi - 1)];
            let tr = height[idx(xi + 1, yi - 1)];
            let l = height[idx(xi - 1, yi)];
            let r = height[idx(xi + 1, yi)];
            let bl = height[idx(xi - 1, yi + 1)];
            let b = height[idx(xi, yi + 1)];
            let br = height[idx(xi + 1, yi + 1)];
            let dx = (tr + 2.0 * r + br - (tl + 2.0 * l + bl)) * strength;
            let dy = (bl + 2.0 * b + br - (tl + 2.0 * t + tr)) * strength;
            let nx = -dx;
            let ny = -dy;
            let nz = 1.0_f32;
            let inv = 1.0 / (nx * nx + ny * ny + nz * nz).sqrt();
            let o = (y * size + x) * 4;
            out[o] = to_byte(nx * inv * 0.5 + 0.5);
            out[o + 1] = to_byte(ny * inv * 0.5 + 0.5);
            out[o + 2] = to_byte(nz * inv * 0.5 + 0.5);
            out[o + 3] = 255;
        }
    }
}

fn param(params: &[f32], index: usize, default: f32) -> f32 {
    params
        .get(index)
        .copied()
        .filter(|v| v.is_finite())
        .unwrap_or(default)
}

/// Synthesize a packed 4-plane RGBA8 PBR texture packet (`[baseColor | normal | orm | coat]`).
///
/// Output length is `4 * resolution * resolution * 4` bytes.
pub fn bake_material_packet(
    preset: u32,
    resolution: u32,
    seed: u32,
    params: &[f32],
) -> Result<Vec<u8>, &'static str> {
    if !(32..=1024).contains(&resolution) {
        return Err("Expected procedural material resolution in 32..=1024");
    }
    if preset > PRESET_ROCK {
        return Err("Unknown Forge material preset");
    }
    let size = resolution as usize;
    let px_count = size * size;
    let plane = px_count * 4;
    let mut packet = vec![0u8; plane * 4];
    let (base_color, rest) = packet.split_at_mut(plane);
    let (normal, rest) = rest.split_at_mut(plane);
    let (orm, coat) = rest.split_at_mut(plane);
    let mut height = vec![0.5f32; px_count];

    let base_r = clamp01(param(params, 0, 0.2));
    let base_g = clamp01(param(params, 1, 0.35));
    let base_b = clamp01(param(params, 2, 0.5));
    let inv_size = 1.0 / size as f32;

    let normal_strength = match preset {
        PRESET_PAINTED_STEEL => {
            let p_thick = clamp01(param(params, 3, 0.72));
            let scratch_amt = clamp01(param(params, 4, 0.35));
            let edge_amt = clamp01(param(params, 5, 0.55));
            let rust_amt = clamp01(param(params, 6, 0.32));
            let streak_amt = clamp01(param(params, 7, 0.45));
            let dust_amt = clamp01(param(params, 8, 0.18));
            let wet_amt = clamp01(param(params, 9, 0.35));
            let rib_edges = param(params, 10, 1.0) > 0.5;

            let primer = [0.48f32, 0.47, 0.44];
            let bare_steel = [0.56f32, 0.59, 0.62];
            let rust_dark = [0.22f32, 0.085, 0.045];
            let rust_mid = [0.46f32, 0.185, 0.075];
            let rust_bright = [0.68f32, 0.29, 0.11];
            let dust_rgb = [0.47f32, 0.44, 0.38];

            for y in 0..size {
                let v = y as f32 * inv_size;
                let bottom_zone = smooth_range(0.24, 0.0, v);
                let top_edge = smooth_range(0.90, 1.0, v);
                let bottom_edge = smooth_range(0.08, 0.0, v);
                for x in 0..size {
                    let u = x as f32 * inv_size;
                    let p = y * size + x;
                    let o = p * 4;

                    let macro_n = tile_fbm_2d(u, v, 3, 3, 3, seed.wrapping_add(11));
                    let med = tile_fbm_2d(u, v, 8, 8, 3, seed.wrapping_add(73));
                    let micro = tile_value_noise_2d(u, v, 48, 48, seed.wrapping_add(199));

                    let u_edge = smooth_range(0.06, 0.0, u).max(smooth_range(0.94, 1.0, u));
                    let rib_band = if rib_edges {
                        (0.5 + 0.5 * (u * PI * 16.0).cos()).powi(6) * 0.45
                    } else {
                        0.0
                    };
                    let structural_edge =
                        clamp01(top_edge.max(bottom_edge).max(u_edge * 0.7) + rib_band);

                    let scratch_h = tile_ridged_2d(u, v, 4, 24, 2, seed.wrapping_add(311));
                    let scratch_d =
                        tile_ridged_2d(u + v * 0.35, v, 10, 18, 2, seed.wrapping_add(419));
                    let scratch_mask = scratch_amt
                        * clamp01(
                            smooth_range(0.76, 0.94, scratch_h) * 0.85
                                + smooth_range(0.81, 0.96, scratch_d) * 0.65,
                        );

                    let wear_field = edge_amt * structural_edge * (0.45 + 0.75 * med)
                        + bottom_zone * edge_amt * 0.38 * med
                        + scratch_mask * 0.92;
                    let chip_thresh = 0.28 + p_thick * 0.58;
                    let chipped = smooth_range(chip_thresh - 0.07, chip_thresh + 0.06, wear_field);
                    let primer_rim =
                        smooth_range(chip_thresh - 0.14, chip_thresh - 0.04, wear_field)
                            * (1.0 - chipped);

                    let rust_noise = tile_fbm_2d(u, v, 6, 6, 3, seed.wrapping_add(577));
                    let rust_pits = tile_worley_2d(u, v, 14, 14, seed.wrapping_add(641));
                    let rust_seed_field = chipped * 0.92
                        + bottom_zone * 0.62 * rust_noise
                        + top_edge * 0.42 * rust_noise
                        + (rust_noise - 0.42).max(0.0) * 1.45;
                    let rust_base = if rust_amt > 0.001 {
                        clamp01(smooth_range(
                            0.92 - rust_amt * 0.88,
                            1.08 - rust_amt * 0.78,
                            rust_seed_field,
                        ))
                    } else {
                        0.0
                    };

                    let streak_col = tile_fbm_2d(u, v * 0.25, 22, 3, 2, seed.wrapping_add(733));
                    let top_source = smooth_range(0.35, 0.98, v);
                    let streak_gate = smooth_range(0.56, 0.84, streak_col) * top_source;
                    let rust_streak =
                        clamp01(streak_gate * streak_amt * (0.35 + 0.65 * rust_amt) * 0.85);
                    let rust_final = clamp01(rust_base.max(rust_streak * 0.75));

                    let dust_noise = tile_fbm_2d(u, v, 5, 5, 2, seed.wrapping_add(881));
                    let dust_mask = clamp01(
                        dust_amt
                            * (0.28 + 0.45 * top_edge + 0.55 * bottom_zone)
                            * (0.45 + 0.8 * dust_noise),
                    );

                    let rain_col = tile_fbm_2d(u, v * 0.2, 18, 2, 2, seed.wrapping_add(997));
                    let rain_drops = tile_value_noise_2d(u, v, 32, 12, seed.wrapping_add(1061));
                    let wet_run = smooth_range(0.42, 0.78, rain_col * 0.72 + rain_drops * 0.28);
                    let wet_mask = if wet_amt > 0.001 {
                        clamp01(wet_amt * (0.45 + 0.55 * wet_run + 0.25 * bottom_zone))
                    } else {
                        0.0
                    };

                    let fade = 1.0 + (macro_n - 0.5) * 0.16 + (med - 0.5) * 0.07;
                    let mut r = clamp01(base_r * fade);
                    let mut g = clamp01(base_g * fade);
                    let mut b = clamp01(base_b * fade);
                    let mut roughness =
                        clamp01(0.44 - p_thick * 0.1 + (med - 0.5) * 0.1 + (micro - 0.5) * 0.06);
                    let mut metalness = 0.14f32;
                    let mut ao = clamp01(0.95 - 0.12 * (1.0 - med) - 0.12 * bottom_edge);

                    if primer_rim > 0.001 {
                        r = lerp(r, primer[0], primer_rim * 0.85);
                        g = lerp(g, primer[1], primer_rim * 0.85);
                        b = lerp(b, primer[2], primer_rim * 0.85);
                        roughness = lerp(roughness, 0.68, primer_rim);
                        metalness = lerp(metalness, 0.08, primer_rim);
                    }

                    let bare_metal = clamp01(chipped * (1.0 - rust_base * 0.85));
                    if bare_metal > 0.001 {
                        let grain = 0.9 + 0.2 * micro;
                        r = lerp(r, bare_steel[0] * grain, bare_metal);
                        g = lerp(g, bare_steel[1] * grain, bare_metal);
                        b = lerp(b, bare_steel[2] * grain, bare_metal);
                        roughness = lerp(roughness, 0.3 + 0.14 * (1.0 - micro), bare_metal);
                        metalness = lerp(metalness, 0.88, bare_metal);
                    }

                    if rust_final > 0.001 {
                        let tone = clamp01(rust_pits * 0.6 + rust_noise * 0.4);
                        let (rr, rg, rb) = if tone < 0.5 {
                            (
                                lerp(rust_dark[0], rust_mid[0], tone * 2.0),
                                lerp(rust_dark[1], rust_mid[1], tone * 2.0),
                                lerp(rust_dark[2], rust_mid[2], tone * 2.0),
                            )
                        } else {
                            (
                                lerp(rust_mid[0], rust_bright[0], (tone - 0.5) * 2.0),
                                lerp(rust_mid[1], rust_bright[1], (tone - 0.5) * 2.0),
                                lerp(rust_mid[2], rust_bright[2], (tone - 0.5) * 2.0),
                            )
                        };
                        r = lerp(r, rr, rust_final);
                        g = lerp(g, rg, rust_final);
                        b = lerp(b, rb, rust_final);
                        roughness = lerp(roughness, 0.8 + 0.16 * (1.0 - rust_pits), rust_final);
                        metalness = lerp(metalness, 0.06, rust_final);
                        ao = lerp(ao, ao * 0.78, rust_final * 0.7);
                    }

                    if dust_mask > 0.001 {
                        r = lerp(r, dust_rgb[0], dust_mask * 0.72);
                        g = lerp(g, dust_rgb[1], dust_mask * 0.72);
                        b = lerp(b, dust_rgb[2], dust_mask * 0.72);
                        roughness = lerp(roughness, 0.88, dust_mask * 0.75);
                        metalness = lerp(metalness, 0.04, dust_mask * 0.7);
                    }

                    if wet_mask > 0.001 {
                        let porosity = 0.14 + rust_final * 0.28 + dust_mask * 0.22;
                        let darken = 1.0 - wet_mask * porosity;
                        r *= darken;
                        g *= darken;
                        b *= darken;
                        roughness = lerp(roughness, 0.09 + 0.08 * rust_final, wet_mask * 0.82);
                    }

                    let paint_step = (1.0 - chipped) * p_thick * 0.35;
                    let orange_peel = (micro - 0.5) * 0.06 * (1.0 - chipped);
                    let rust_relief = rust_final * ((1.0 - rust_pits) * 0.28 - 0.12);
                    let scratch_groove = -scratch_mask * 0.24;
                    height[p] =
                        clamp01(0.5 + paint_step + orange_peel + rust_relief + scratch_groove);

                    base_color[o] = to_byte(r);
                    base_color[o + 1] = to_byte(g);
                    base_color[o + 2] = to_byte(b);
                    base_color[o + 3] = 255;

                    orm[o] = to_byte(ao);
                    orm[o + 1] = to_byte(roughness);
                    orm[o + 2] = to_byte(metalness);
                    orm[o + 3] = 255;

                    coat[o] = to_byte(wet_mask);
                    coat[o + 1] = to_byte(0.06 + (1.0 - wet_mask) * 0.22 + rust_final * 0.12);
                    coat[o + 2] = 255;
                    coat[o + 3] = 255;
                }
            }
            1.45
        }
        PRESET_GALVANIZED_STEEL => {
            let wear_amt = clamp01(param(params, 3, 0.35));
            let rust_amt = clamp01(param(params, 4, 0.15));
            let wet_amt = clamp01(param(params, 5, 0.25));

            for y in 0..size {
                let v = y as f32 * inv_size;
                for x in 0..size {
                    let u = x as f32 * inv_size;
                    let p = y * size + x;
                    let o = p * 4;
                    let spangle = tile_worley_2d(u, v, 14, 14, seed.wrapping_add(17));
                    let grain = tile_fbm_2d(u, v, 6, 28, 2, seed.wrapping_add(53));
                    let smudge = tile_fbm_2d(u, v, 4, 4, 3, seed.wrapping_add(109));
                    let rust_noise = tile_fbm_2d(u, v, 7, 7, 3, seed.wrapping_add(211));
                    let rust_mask = if rust_amt > 0.001 {
                        clamp01(smooth_range(
                            0.84 - rust_amt * 0.65,
                            0.98 - rust_amt * 0.55,
                            rust_noise * 0.7 + smudge * 0.3,
                        ))
                    } else {
                        0.0
                    };
                    let crystal = 0.86 + 0.24 * spangle + (grain - 0.5) * 0.1;
                    let mut r = clamp01(base_r * crystal * (1.0 - wear_amt * 0.14 * smudge));
                    let mut g = clamp01(base_g * crystal * (1.0 - wear_amt * 0.14 * smudge));
                    let mut b = clamp01(base_b * crystal * (1.0 - wear_amt * 0.14 * smudge));
                    let mut roughness =
                        clamp01(0.28 + 0.22 * wear_amt * smudge + 0.12 * (1.0 - spangle));
                    let mut metalness = clamp01(0.92 - 0.14 * wear_amt * smudge);
                    let mut ao = clamp01(0.96 - 0.1 * smudge);

                    if rust_mask > 0.001 {
                        r = lerp(r, 0.42, rust_mask);
                        g = lerp(g, 0.18, rust_mask);
                        b = lerp(b, 0.08, rust_mask);
                        roughness = lerp(roughness, 0.84, rust_mask);
                        metalness = lerp(metalness, 0.08, rust_mask);
                        ao = lerp(ao, 0.76, rust_mask * 0.6);
                    }
                    if wet_amt > 0.001 {
                        let wet = clamp01(wet_amt * (0.5 + 0.5 * smudge));
                        roughness = lerp(roughness, 0.1, wet * 0.75);
                        let darken = 1.0 - wet * 0.1;
                        r *= darken;
                        g *= darken;
                        b *= darken;
                    }
                    height[p] =
                        clamp01(0.5 + (grain - 0.5) * 0.12 + spangle * 0.08 - rust_mask * 0.14);

                    base_color[o] = to_byte(r);
                    base_color[o + 1] = to_byte(g);
                    base_color[o + 2] = to_byte(b);
                    base_color[o + 3] = 255;
                    orm[o] = to_byte(ao);
                    orm[o + 1] = to_byte(roughness);
                    orm[o + 2] = to_byte(metalness);
                    orm[o + 3] = 255;
                    coat[o] = to_byte(wet_amt);
                    coat[o + 1] = to_byte(0.08);
                    coat[o + 2] = 255;
                    coat[o + 3] = 255;
                }
            }
            1.0
        }
        PRESET_WEATHERED_CONCRETE => {
            let crack_amt = clamp01(param(params, 3, 0.25));
            let grime_amt = clamp01(param(params, 4, 0.35));
            let wet_amt = clamp01(param(params, 5, 0.4));

            for y in 0..size {
                let v = y as f32 * inv_size;
                let joint_v = v < 0.012 || (1.0 - v) < 0.012;
                for x in 0..size {
                    let u = x as f32 * inv_size;
                    let p = y * size + x;
                    let o = p * 4;
                    let macro_n = tile_fbm_2d(u, v, 3, 3, 3, seed.wrapping_add(19));
                    let aggregate = tile_fbm_2d(u, v, 20, 20, 3, seed.wrapping_add(97));
                    let pores = tile_worley_2d(u, v, 18, 18, seed.wrapping_add(163));
                    let crack_ridge = tile_ridged_2d(u, v, 5, 5, 2, seed.wrapping_add(271));
                    let crack_mask = crack_amt * smooth_range(0.86, 0.96, crack_ridge);
                    let joint = if joint_v || u < 0.012 || (1.0 - u) < 0.012 {
                        0.75
                    } else {
                        0.0
                    };
                    let puddle = if wet_amt > 0.001 {
                        clamp01(smooth_range(
                            0.58 - wet_amt * 0.42,
                            0.74 - wet_amt * 0.36,
                            1.0 - macro_n,
                        ))
                    } else {
                        0.0
                    };
                    let damp = clamp01(puddle.max(wet_amt * 0.45));

                    let shade = 0.85 + 0.24 * macro_n + (aggregate - 0.5) * 0.12
                        - grime_amt * 0.22 * (1.0 - macro_n);
                    let factor = shade * (1.0 - crack_mask * 0.55) * (1.0 - joint * 0.5);
                    let mut r = clamp01(base_r * factor);
                    let mut g = clamp01(base_g * factor);
                    let mut b = clamp01(base_b * factor);
                    let mut roughness = clamp01(0.84 + 0.12 * (1.0 - pores) - 0.08 * macro_n);
                    let ao = clamp01(0.95 - crack_mask * 0.5 - joint * 0.45 - 0.1 * (1.0 - pores));

                    if damp > 0.001 {
                        let darken = 1.0 - damp * 0.34;
                        r *= darken;
                        g *= darken;
                        b *= darken;
                        roughness = lerp(roughness, 0.08, puddle * 0.92 + damp * 0.22);
                    }
                    height[p] = clamp01(lerp(
                        0.5 + (aggregate - 0.5) * 0.22 - crack_mask * 0.35 - joint * 0.28,
                        0.48,
                        puddle * 0.8,
                    ));

                    base_color[o] = to_byte(r);
                    base_color[o + 1] = to_byte(g);
                    base_color[o + 2] = to_byte(b);
                    base_color[o + 3] = 255;
                    orm[o] = to_byte(ao);
                    orm[o + 1] = to_byte(roughness);
                    orm[o + 2] = 0;
                    orm[o + 3] = 255;
                    coat[o] = to_byte(puddle);
                    coat[o + 1] = to_byte(0.04 + (1.0 - puddle) * 0.25);
                    coat[o + 2] = 255;
                    coat[o + 3] = 255;
                }
            }
            1.35
        }
        PRESET_WOOD_PLANK => {
            let wear_amt = clamp01(param(params, 3, 0.4));
            let wet_amt = clamp01(param(params, 4, 0.15));
            let planks = (param(params, 5, 6.0).round() as i32).max(2);
            let planks_f = planks as f32;

            for y in 0..size {
                let v = y as f32 * inv_size;
                let plank_idx = (v * planks_f).floor() as i32;
                let plank_frac = v * planks_f - plank_idx as f32;
                let seam = if plank_frac < 0.045 || plank_frac > 0.955 {
                    1.0
                } else {
                    0.0
                };
                let plank_shift = tile_value_noise_2d(
                    plank_idx as f32 / planks_f,
                    0.25,
                    planks,
                    1,
                    seed.wrapping_add(31),
                );
                for x in 0..size {
                    let u = x as f32 * inv_size;
                    let p = y * size + x;
                    let o = p * 4;
                    let fiber =
                        tile_fbm_2d(u + plank_shift, v * 3.5, 4, 24, 3, seed.wrapping_add(67));
                    let rings = 0.5 + 0.5 * ((v * 22.0 + fiber * 3.2) * PI).sin();
                    let scuff = tile_fbm_2d(u, v, 6, 6, 2, seed.wrapping_add(131));
                    let tone = (0.78 + 0.28 * plank_shift)
                        * (0.85 + 0.22 * rings)
                        * (1.0 - wear_amt * 0.18 * scuff);
                    let factor = tone * (1.0 - seam * 0.65);
                    let mut r = clamp01(base_r * factor);
                    let mut g = clamp01(base_g * factor);
                    let mut b = clamp01(base_b * factor);
                    let roughness = clamp01(0.76 + 0.14 * (1.0 - rings) - wet_amt * 0.35);
                    let ao = clamp01(0.94 - seam * 0.55 - 0.1 * (1.0 - fiber));
                    if wet_amt > 0.001 {
                        let darken = 1.0 - wet_amt * 0.22;
                        r *= darken;
                        g *= darken;
                        b *= darken;
                    }
                    height[p] = clamp01(0.5 + (fiber - 0.5) * 0.16 - seam * 0.38);

                    base_color[o] = to_byte(r);
                    base_color[o + 1] = to_byte(g);
                    base_color[o + 2] = to_byte(b);
                    base_color[o + 3] = 255;
                    orm[o] = to_byte(ao);
                    orm[o + 1] = to_byte(roughness);
                    orm[o + 2] = 0;
                    orm[o + 3] = 255;
                    coat[o] = to_byte(wet_amt * 0.5);
                    coat[o + 1] = to_byte(0.2);
                    coat[o + 2] = 255;
                    coat[o + 3] = 255;
                }
            }
            1.15
        }
        PRESET_RUBBER => {
            let wear_amt = clamp01(param(params, 3, 0.25));
            let dust_amt = clamp01(param(params, 4, 0.15));
            for y in 0..size {
                let v = y as f32 * inv_size;
                for x in 0..size {
                    let u = x as f32 * inv_size;
                    let p = y * size + x;
                    let o = p * 4;
                    let grain = tile_fbm_2d(u, v, 16, 16, 2, seed.wrapping_add(29));
                    let d = clamp01(dust_amt * grain);
                    base_color[o] = to_byte(lerp(base_r * (0.9 + 0.2 * grain), 0.36, d));
                    base_color[o + 1] = to_byte(lerp(base_g * (0.9 + 0.2 * grain), 0.34, d));
                    base_color[o + 2] = to_byte(lerp(base_b * (0.9 + 0.2 * grain), 0.31, d));
                    base_color[o + 3] = 255;
                    orm[o] = to_byte(0.95 - 0.08 * grain);
                    orm[o + 1] = to_byte(0.76 + 0.14 * wear_amt + 0.08 * grain);
                    orm[o + 2] = 0;
                    orm[o + 3] = 255;
                    coat[o] = 0;
                    coat[o + 1] = 255;
                    coat[o + 2] = 255;
                    coat[o + 3] = 255;
                    height[p] = 0.5 + (grain - 0.5) * 0.1;
                }
            }
            0.7
        }
        PRESET_ASPHALT => {
            let wear_amt = clamp01(param(params, 3, 0.4));
            let crack_amt = clamp01(param(params, 4, 0.3));
            let wet_amt = clamp01(param(params, 5, 0.55));
            for y in 0..size {
                let v = y as f32 * inv_size;
                for x in 0..size {
                    let u = x as f32 * inv_size;
                    let p = y * size + x;
                    let o = p * 4;
                    let macro_n = tile_fbm_2d(u, v, 3, 3, 3, seed.wrapping_add(13));
                    let gravel = tile_value_noise_2d(u, v, 64, 64, seed.wrapping_add(71));
                    let agg = tile_fbm_2d(u, v, 24, 24, 2, seed.wrapping_add(139));
                    let crack_r = tile_ridged_2d(u, v, 5, 5, 2, seed.wrapping_add(233));
                    let crack = crack_amt * smooth_range(0.87, 0.96, crack_r);
                    // Subtle longitudinal wheel wear bands along u=0.25 and u=0.75
                    let track_l = smooth_range(0.14, 0.0, (u - 0.28).abs());
                    let track_r = smooth_range(0.14, 0.0, (u - 0.72).abs());
                    let tracks = (track_l + track_r).min(1.0) * wear_amt;
                    let puddle = if wet_amt > 0.001 {
                        clamp01(smooth_range(
                            0.62 - wet_amt * 0.44,
                            0.78 - wet_amt * 0.38,
                            (1.0 - macro_n) * 0.75 + tracks * 0.35,
                        ))
                    } else {
                        0.0
                    };
                    let damp = clamp01(puddle.max(wet_amt * 0.4));
                    let shade = 0.82 + 0.24 * agg + (gravel - 0.5) * 0.22 - tracks * 0.14;
                    let mut r = clamp01(base_r * shade * (1.0 - crack * 0.65));
                    let mut g = clamp01(base_g * shade * (1.0 - crack * 0.65));
                    let mut b = clamp01(base_b * shade * (1.0 - crack * 0.65));
                    let mut roughness = clamp01(0.86 - tracks * 0.18 + (gravel - 0.5) * 0.1);
                    let ao = clamp01(0.94 - crack * 0.55 - (1.0 - agg) * 0.12);
                    if damp > 0.001 {
                        let darken = 1.0 - damp * 0.36;
                        r *= darken;
                        g *= darken;
                        b *= darken;
                        roughness = lerp(roughness, 0.07, puddle * 0.92 + damp * 0.2);
                    }
                    height[p] = clamp01(lerp(
                        0.5 + (gravel - 0.5) * 0.28 + (agg - 0.5) * 0.14 - crack * 0.35,
                        0.48,
                        puddle * 0.85,
                    ));
                    base_color[o] = to_byte(r);
                    base_color[o + 1] = to_byte(g);
                    base_color[o + 2] = to_byte(b);
                    base_color[o + 3] = 255;
                    orm[o] = to_byte(ao);
                    orm[o + 1] = to_byte(roughness);
                    orm[o + 2] = 0;
                    orm[o + 3] = 255;
                    coat[o] = to_byte(puddle);
                    coat[o + 1] = to_byte(0.05 + (1.0 - puddle) * 0.24);
                    coat[o + 2] = 255;
                    coat[o + 3] = 255;
                }
            }
            1.4
        }
        PRESET_ROCK => {
            let moss_amt = clamp01(param(params, 3, 0.22));
            let wet_amt = clamp01(param(params, 4, 0.45));
            for y in 0..size {
                let v = y as f32 * inv_size;
                for x in 0..size {
                    let u = x as f32 * inv_size;
                    let p = y * size + x;
                    let o = p * 4;
                    let strata = tile_fbm_2d(u, v * 2.5, 4, 8, 3, seed.wrapping_add(17));
                    let fracture = tile_worley_2d(u, v, 8, 8, seed.wrapping_add(89));
                    let micro = tile_fbm_2d(u, v, 24, 24, 2, seed.wrapping_add(173));
                    let crevice = smooth_range(0.28, 0.02, fracture);
                    let moss = clamp01(
                        moss_amt * smooth_range(0.42, 0.78, strata) * smooth_range(0.35, 0.85, v),
                    );
                    let tide_wet = clamp01(wet_amt * (smooth_range(0.55, 0.0, v) * 0.85 + 0.25));
                    let shade = 0.72 + 0.36 * strata + (micro - 0.5) * 0.18 - crevice * 0.35;
                    let mut r = clamp01(lerp(base_r * shade, 0.18, moss));
                    let mut g = clamp01(lerp(base_g * shade, 0.31, moss));
                    let mut b = clamp01(lerp(base_b * shade, 0.16, moss));
                    let mut roughness = clamp01(0.84 + 0.12 * (1.0 - strata) - tide_wet * 0.55);
                    let ao = clamp01(0.96 - crevice * 0.45 - (1.0 - strata) * 0.14);
                    if tide_wet > 0.001 {
                        let darken = 1.0 - tide_wet * 0.34;
                        r *= darken;
                        g *= darken;
                        b *= darken;
                        roughness = lerp(roughness, 0.12, tide_wet * 0.78);
                    }
                    height[p] = clamp01(
                        0.5 + (strata - 0.5) * 0.32 - crevice * 0.32 + (micro - 0.5) * 0.12,
                    );
                    base_color[o] = to_byte(r);
                    base_color[o + 1] = to_byte(g);
                    base_color[o + 2] = to_byte(b);
                    base_color[o + 3] = 255;
                    orm[o] = to_byte(ao);
                    orm[o + 1] = to_byte(roughness);
                    orm[o + 2] = 0;
                    orm[o + 3] = 255;
                    coat[o] = to_byte(tide_wet * 0.85);
                    coat[o + 1] = to_byte(0.08 + (1.0 - tide_wet) * 0.22);
                    coat[o + 2] = 255;
                    coat[o + 3] = 255;
                }
            }
            1.6
        }
        _ => unreachable!(),
    };

    height_to_normal(&height, size, normal_strength, normal);
    Ok(packet)
}

/// Pure-Rust ergonomic wrapper returning separated RGBA8 planes.
pub fn bake_material(
    preset: u32,
    resolution: u32,
    seed: u32,
    params: &[f32],
) -> Result<BakedPbrMaps, &'static str> {
    let packet = bake_material_packet(preset, resolution, seed, params)?;
    let plane = (resolution as usize) * (resolution as usize) * 4;
    Ok(BakedPbrMaps {
        size: resolution,
        base_color: packet[0..plane].to_vec(),
        normal: packet[plane..2 * plane].to_vec(),
        orm: packet[2 * plane..3 * plane].to_vec(),
        coat: packet[3 * plane..4 * plane].to_vec(),
    })
}

/// Binary archive formats:
/// - `TFORGE1\0` (version 1): uncompressed 4-plane RGBA8 packets
/// - `TFORGE2\0` (version 2): supports `ARCHIVE_CODEC_RGBA8 (0)` and `ARCHIVE_CODEC_BC7 (1)` (4:1 GPU block compression)
pub const BAKE_ARCHIVE_MAGIC: &[u8; 8] = b"TFORGE1\0";
pub const BAKE_ARCHIVE_MAGIC_V2: &[u8; 8] = b"TFORGE2\0";
pub const BAKE_ARCHIVE_VERSION: u32 = 1;
pub const BAKE_ARCHIVE_VERSION_V2: u32 = 2;
pub const ARCHIVE_CODEC_RGBA8: u32 = 0;
pub const ARCHIVE_CODEC_BC7: u32 = 1;

/// Compress a 4-plane RGBA8 Forge material packet into 4 contiguous BC7 Mode 6 planes (4x smaller).
pub fn compress_material_packet_bc7(
    rgba_packet: &[u8],
    resolution: u32,
) -> Result<Vec<u8>, &'static str> {
    let plane = (resolution as usize) * (resolution as usize) * 4;
    if rgba_packet.len() != plane * 4 {
        return Err("Expected 4-plane RGBA8 Forge material packet");
    }
    let mut out = Vec::with_capacity(plane);
    for p in 0..4 {
        let slice = &rgba_packet[p * plane..(p + 1) * plane];
        let bc7 = crate::forge_ktx2::encode_bc7_mode6(slice, resolution, resolution)?;
        out.extend_from_slice(&bc7);
    }
    Ok(out)
}

/// Decompress a 4-plane BC7 Mode 6 Forge material packet back to 4 RGBA8 planes.
pub fn decompress_material_packet_bc7(
    bc7_packet: &[u8],
    resolution: u32,
) -> Result<Vec<u8>, &'static str> {
    let bc7_plane = (resolution as usize) * (resolution as usize);
    if bc7_packet.len() != bc7_plane * 4 {
        return Err("Expected 4-plane BC7 Forge material packet");
    }
    let mut out = Vec::with_capacity(bc7_plane * 16);
    for p in 0..4 {
        let slice = &bc7_packet[p * bc7_plane..(p + 1) * bc7_plane];
        let rgba = crate::forge_ktx2::decode_bc7_mode6(slice, resolution, resolution)?;
        out.extend_from_slice(&rgba);
    }
    Ok(out)
}

/// One entry stored inside a [`BakedArchive`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BakedArchiveEntry {
    pub key: String,
    pub preset: u32,
    pub resolution: u32,
    pub seed: u32,
    /// Packed 4-plane RGBA8 payload (`4 * resolution * resolution * 4` bytes).
    pub packet: Vec<u8>,
}

/// Deterministic offline-baked procedural asset archive (`TFORGE1`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BakedArchive {
    pub entries: Vec<BakedArchiveEntry>,
}

impl BakedArchive {
    pub fn push_baked(
        &mut self,
        key: impl Into<String>,
        preset: u32,
        resolution: u32,
        seed: u32,
        params: &[f32],
    ) -> Result<(), &'static str> {
        let packet = bake_material_packet(preset, resolution, seed, params)?;
        self.entries.push(BakedArchiveEntry {
            key: key.into(),
            preset,
            resolution,
            seed,
            packet,
        });
        Ok(())
    }

    pub fn get(&self, key: &str) -> Option<&BakedArchiveEntry> {
        self.entries.iter().find(|e| e.key == key)
    }

    /// Encode this archive into the deterministic little-endian `TFORGE1` binary format.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(BAKE_ARCHIVE_MAGIC);
        out.extend_from_slice(&BAKE_ARCHIVE_VERSION.to_le_bytes());
        out.extend_from_slice(&(self.entries.len() as u32).to_le_bytes());
        for entry in &self.entries {
            let key_bytes = entry.key.as_bytes();
            out.extend_from_slice(&(key_bytes.len() as u32).to_le_bytes());
            out.extend_from_slice(&entry.preset.to_le_bytes());
            out.extend_from_slice(&entry.resolution.to_le_bytes());
            out.extend_from_slice(&entry.seed.to_le_bytes());
            out.extend_from_slice(&(entry.packet.len() as u32).to_le_bytes());
            out.extend_from_slice(key_bytes);
            out.extend_from_slice(&entry.packet);
        }
        out
    }

    /// Encode this archive into the deterministic `TFORGE2` BC7 compressed binary format (4x smaller).
    pub fn to_bytes_bc7(&self) -> Result<Vec<u8>, &'static str> {
        let mut out = Vec::new();
        out.extend_from_slice(BAKE_ARCHIVE_MAGIC_V2);
        out.extend_from_slice(&BAKE_ARCHIVE_VERSION_V2.to_le_bytes());
        out.extend_from_slice(&(self.entries.len() as u32).to_le_bytes());
        out.extend_from_slice(&ARCHIVE_CODEC_BC7.to_le_bytes());
        for entry in &self.entries {
            let compressed = compress_material_packet_bc7(&entry.packet, entry.resolution)?;
            let key_bytes = entry.key.as_bytes();
            out.extend_from_slice(&(key_bytes.len() as u32).to_le_bytes());
            out.extend_from_slice(&entry.preset.to_le_bytes());
            out.extend_from_slice(&entry.resolution.to_le_bytes());
            out.extend_from_slice(&entry.seed.to_le_bytes());
            out.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
            out.extend_from_slice(key_bytes);
            out.extend_from_slice(&compressed);
        }
        Ok(out)
    }

    /// Decode and validate a `TFORGE1` (RGBA8) or `TFORGE2` (RGBA8 or BC7) binary archive.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, &'static str> {
        if bytes.len() < 16 {
            return Err("Invalid TFORGE archive header");
        }
        let is_v1 = &bytes[0..8] == BAKE_ARCHIVE_MAGIC;
        let is_v2 = &bytes[0..8] == BAKE_ARCHIVE_MAGIC_V2;
        if !is_v1 && !is_v2 {
            return Err("Invalid TFORGE1/TFORGE2 archive magic");
        }
        let version = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
        if (is_v1 && version != BAKE_ARCHIVE_VERSION)
            || (is_v2 && version != BAKE_ARCHIVE_VERSION_V2)
        {
            return Err("Unsupported TFORGE archive version");
        }
        let count = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]) as usize;
        let (codec, mut cursor) = if is_v2 {
            if bytes.len() < 20 {
                return Err("Truncated TFORGE2 header");
            }
            (
                u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]),
                20usize,
            )
        } else {
            (ARCHIVE_CODEC_RGBA8, 16usize)
        };
        if codec != ARCHIVE_CODEC_RGBA8 && codec != ARCHIVE_CODEC_BC7 {
            return Err("Unsupported TFORGE2 codec");
        }
        let mut entries = Vec::with_capacity(count.min(4096));
        for _ in 0..count {
            if cursor + 20 > bytes.len() {
                return Err("Truncated TFORGE entry header");
            }
            let key_len =
                u32::from_le_bytes(bytes[cursor..cursor + 4].try_into().unwrap()) as usize;
            let preset = u32::from_le_bytes(bytes[cursor + 4..cursor + 8].try_into().unwrap());
            let resolution = u32::from_le_bytes(bytes[cursor + 8..cursor + 12].try_into().unwrap());
            let seed = u32::from_le_bytes(bytes[cursor + 12..cursor + 16].try_into().unwrap());
            let pkt_len =
                u32::from_le_bytes(bytes[cursor + 16..cursor + 20].try_into().unwrap()) as usize;
            cursor += 20;
            if !(32..=1024).contains(&resolution) {
                return Err("Invalid TFORGE entry resolution");
            }
            let expected_pkt = if codec == ARCHIVE_CODEC_BC7 {
                (resolution as usize) * (resolution as usize) * 4
            } else {
                (resolution as usize) * (resolution as usize) * 16
            };
            if pkt_len != expected_pkt || cursor + key_len + pkt_len > bytes.len() {
                return Err("Truncated or mismatched TFORGE entry payload");
            }
            let key = std::str::from_utf8(&bytes[cursor..cursor + key_len])
                .map_err(|_| "Invalid UTF-8 key in TFORGE archive")?
                .to_owned();
            cursor += key_len;
            let payload = &bytes[cursor..cursor + pkt_len];
            cursor += pkt_len;
            let packet = if codec == ARCHIVE_CODEC_BC7 {
                decompress_material_packet_bc7(payload, resolution)?
            } else {
                payload.to_vec()
            };
            entries.push(BakedArchiveEntry {
                key,
                preset,
                resolution,
                seed,
                packet,
            });
        }
        Ok(Self { entries })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn painted_steel_rust_and_wetness_couple_physically() {
        let clean = bake_material(
            PRESET_PAINTED_STEEL,
            64,
            123,
            &[0.14, 0.35, 0.51, 0.72, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0],
        )
        .unwrap();
        let rusted = bake_material(
            PRESET_PAINTED_STEEL,
            64,
            123,
            &[0.14, 0.35, 0.51, 0.72, 0.6, 0.8, 0.9, 0.8, 0.2, 0.0, 1.0],
        )
        .unwrap();
        let wet = bake_material(
            PRESET_PAINTED_STEEL,
            64,
            123,
            &[
                0.14, 0.35, 0.51, 0.72, 0.35, 0.55, 0.2, 0.45, 0.18, 0.95, 1.0,
            ],
        )
        .unwrap();

        let avg = |buf: &[u8], ch: usize| -> f32 {
            let sum: u64 = buf.iter().skip(ch).step_by(4).map(|&b| b as u64).sum();
            sum as f32 / ((buf.len() / 4) as f32 * 255.0)
        };

        assert!(avg(&rusted.orm, 1) > avg(&clean.orm, 1) + 0.12);
        assert!(avg(&wet.orm, 1) < avg(&clean.orm, 1));
        assert!(avg(&wet.coat, 0) > 0.4);
    }

    #[test]
    fn rejects_invalid_resolution_or_preset() {
        assert!(bake_material_packet(PRESET_PAINTED_STEEL, 16, 1, &[]).is_err());
        assert!(bake_material_packet(99, 64, 1, &[]).is_err());
    }

    #[test]
    fn tforge1_binary_archive_round_trips_and_validates() {
        let mut archive = BakedArchive::default();
        archive
            .push_baked(
                "material:asphalt",
                PRESET_ASPHALT,
                32,
                77,
                &[0.18, 0.19, 0.21, 0.4, 0.3, 0.6],
            )
            .unwrap();
        archive
            .push_baked(
                "material:rock",
                PRESET_ROCK,
                32,
                88,
                &[0.38, 0.36, 0.33, 0.25, 0.5],
            )
            .unwrap();
        let bytes = archive.to_bytes();
        let decoded = BakedArchive::from_bytes(&bytes).unwrap();
        assert_eq!(decoded, archive);
        assert!(decoded.get("material:asphalt").is_some());
        let bc7_bytes = archive.to_bytes_bc7().unwrap();
        assert!(
            bc7_bytes.len() < bytes.len() / 3,
            "Expected ~4x BC7 compression: {} vs {}",
            bc7_bytes.len(),
            bytes.len()
        );
        let decoded_bc7 = BakedArchive::from_bytes(&bc7_bytes).unwrap();
        assert_eq!(decoded_bc7.entries.len(), archive.entries.len());
        assert!(BakedArchive::from_bytes(b"BADMAGIC").is_err());
    }
}
