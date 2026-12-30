//! Compiled state for the current three palette. The eight wire words and
//! the presence of tone mapping completely determine a slot. Camera-specific
//! clipping, shader programs and coverage still come from this view.
use super::{App, HostView};
use crate::StandardMaterial;

#[derive(Default)]
pub(in crate::app) struct ThreePalette {
    words: Vec<[u32; 8]>,
    // Keep the staging allocation local to the owning App. Its length is
    // bounded by MAX_MATERIALS, even during a tone-mapping change.
    pending: Vec<(usize, StandardMaterial, u32)>,
    tone_mapped: bool,
    options: [[u32; 32]; 8],
    casters: [u32; 8],
    receivers: [u32; 8],
    vertex_colors: [u32; 8],
}

impl ThreePalette {
    fn set_state(&mut self, i: usize, flags: u32, options: u32) {
        let word = i / 32;
        let bit = 1 << (i % 32);
        self.options[word][i % 32] = options;
        for (mask, flag) in [
            (&mut self.casters, 4),
            (&mut self.receivers, 8),
            (&mut self.vertex_colors, 16),
        ] {
            mask[word] = (mask[word] & !bit) | if flags & flag != 0 { bit } else { 0 };
        }
    }
}

// The caller checks the packet length and slot limit. Compare exact bytes,
// including signed zero. Only validated rows can enter the cache.
pub(super) fn sync(app: &mut App, host: &mut HostView, palette: &[f32]) -> Result<usize, String> {
    let words: &[[u32; 8]] = bytemuck::cast_slice(palette);
    let tone_mapped = host.exposure.is_some();
    let cache = app.three_palette.get_or_insert_with(Default::default);
    // Rust callers may append their own materials between host draws.
    // App::material drops the cache before handing out a mutable reference.
    let reusable = cache.tone_mapped == tone_mapped && cache.words.len() == app.materials.len();
    let mut changed = 0;
    if !reusable || cache.words != words {
        // Stage changes first. An invalid late row must not change the
        // meaning of a slot that the next valid submission reuses.
        cache.pending.clear();
        for (i, row) in words.iter().enumerate() {
            if reusable && cache.words.get(i) == Some(row) {
                continue;
            }
            let (material, options) = compile(row.map(f32::from_bits), tone_mapped)?;
            cache.pending.push((i, material, options));
        }
        changed = cache.pending.len();
        for i in words.len()..cache.words.len() {
            cache.set_state(i, 0, 0);
        }
        cache.words.resize(words.len(), [0; 8]);
        cache.tone_mapped = tone_mapped;
        app.materials
            .resize(words.len(), StandardMaterial::default());
        // Take the validated rows before mutating the cached masks.
        let mut updates = std::mem::take(&mut cache.pending);
        for (i, material, options) in updates.drain(..) {
            cache.words[i] = words[i];
            cache.set_state(i, palette[8 * i + 3] as u32, options);
            app.materials[i] = material;
        }
        cache.pending = updates;
    }
    host.material_slots = words.len();
    host.options = cache.options;
    host.casters = cache.casters;
    host.receivers = cache.receivers;
    host.vertex_colors = cache.vertex_colors;
    Ok(changed)
}

fn compile(row: [f32; 8], tone_mapped: bool) -> Result<(StandardMaterial, u32), String> {
    if !row.iter().all(|v| v.is_finite()) {
        return Err("Invalid view or material data".into());
    }
    let [r, g, b, flags, metal, rough, emission, intensity] = row;
    if !(0.0..=16_777_215.0).contains(&flags) || flags.fract() != 0. {
        return Err("Invalid material flags".into());
    }
    // Lower 24 bits are exact integers in f32 (shader/shadow bits,
    // transparent, !depthWrite, !depthTest, inverse opacity, alphaTest).
    // Keep metallic in 0..=1 and use multiples of 2 for material switches.
    let flags = flags as u32;
    let switches = (metal * 0.5).floor();
    let metal = metal - switches * 2.;
    if !(0.0..=4095.0).contains(&switches)
        || switches as u32 & 1536 == 1536
        || (switches as u32 & 128 != 0 && !tone_mapped)
        || metal > 1.
    {
        return Err("Invalid metallic factor or material switches".into());
    }
    // +256 opts out of active tone mapping. +512 restores vertex gain.
    let options = switches as u32;
    // Reuse redundant lighting, caster and vertex-color bits for face
    // culling and flat shading. Unmarked Rust draws remain two-sided.
    let mut bits = (flags & !(2 | 4 | 16))
        | ((options & 2048) >> 9)
        | ((options & 512) >> 8)
        | ((options & 1024) >> 6)
        | ((options & 127) << 24)
        | ((options & 256) << 23);
    if tone_mapped {
        bits = (bits & !1) | ((options >> 7) & 1);
    }
    let m = StandardMaterial::new()
        .linear_color([r, g, b])
        .roughness(rough)
        .metallic(metal)
        .emissive(emission as u32, intensity);
    let material = match flags & 3 {
        0 => m.unlit(),
        1 => m.lambert(),
        2 => m.toon(),
        _ => m,
    };
    Ok((material, bits))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sparse_edits_replace_masks_and_match_a_fresh_decode() {
        let mut app = App::new();
        let mut rows = [1., 0.5, 0.25, 31., 1024.5, 0.4, 0., 1.].repeat(255);
        let mut host = HostView::default();
        assert_eq!(sync(&mut app, &mut host, &rows), Ok(255));
        assert_eq!(sync(&mut app, &mut host, &rows), Ok(0));

        let staging = app.three_palette.as_ref().unwrap().pending.capacity();
        rows[3] = 0.;
        rows[32 * 8 + 3] = 1.;
        rows[254 * 8 + 4] = 2048.75;
        assert_eq!(sync(&mut app, &mut host, &rows), Ok(3));
        let pending = &app.three_palette.as_ref().unwrap().pending;
        assert!(pending.is_empty());
        assert_eq!(pending.capacity(), staging);
        assert_eq!(app.materials[254].metallic, 0.75);
        assert_eq!(host.options[7][30] & 18, 16);
        for mask in [host.casters, host.receivers, host.vertex_colors] {
            assert_eq!(mask[0], !1);
            assert_eq!(mask[1], !1);
        }

        assert_eq!(sync(&mut app, &mut host, &rows[..32 * 8]), Ok(0));
        assert_eq!(host.casters[1..], [0; 7]);
        assert_eq!(host.options[7][30], 0);
        assert_eq!(sync(&mut app, &mut host, &rows), Ok(223));
        let mut fresh = App::new();
        let expected = super::super::decode(&mut fresh, &[0.; 56], &rows).unwrap();
        assert_eq!(app.materials, fresh.materials);
        assert_eq!(host.options, expected.options);
        assert_eq!(host.receivers, expected.receivers);
        assert_eq!(host.casters, expected.casters);
        assert_eq!(host.vertex_colors, expected.vertex_colors);
        assert_eq!(sync(&mut app, &mut host, &[]), Ok(0));
        assert_eq!(host.options, [[0; 32]; 8]);
        assert!(app.materials.is_empty());
    }

    #[test]
    fn tone_mapping_switch_and_invalid_edits_are_transactional() {
        let mut app = App::new();
        let mut host = HostView {
            exposure: Some(1.),
            ..Default::default()
        };
        let rows = [1., 0., 0., 3., 256., 1., 0., 0.].repeat(2);
        assert_eq!(sync(&mut app, &mut host, &rows), Ok(2));
        host.exposure = None;
        assert!(sync(&mut app, &mut host, &rows).is_err());
        host.exposure = Some(0.25);
        for (index, value) in [(8, f32::NAN), (11, -1.), (12, 1.5)] {
            let mut bad = rows.clone();
            bad[0] = 0.5;
            bad[3] = 7.;
            bad[index] = value;
            assert!(sync(&mut app, &mut host, &bad).is_err());
            assert_eq!(sync(&mut app, &mut host, &rows), Ok(0));
            assert_eq!(app.materials[0].base_color[0], 1.);
            assert_eq!(host.casters[0], 0);
        }
    }

    #[test]
    fn direct_rust_edits_and_appends_cannot_poison_an_identical_packet() {
        let mut app = App::new();
        let first = app.add_material(StandardMaterial::default());
        let mut host = HostView::default();
        let row = [1., 0., 0., 3., 0.5, 1., 0., 0.];
        assert_eq!(sync(&mut app, &mut host, &row), Ok(1));
        app.material(first).metallic = 1.;
        assert_eq!(sync(&mut app, &mut host, &row), Ok(1));
        assert_eq!(app.materials[0].metallic, 0.5);
        app.add_material(StandardMaterial::default());
        assert_eq!(sync(&mut app, &mut host, &row), Ok(1));
        assert_eq!(app.materials.len(), 1);
    }
}
