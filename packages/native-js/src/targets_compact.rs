//! Ordered per-attachment draw tables. Only the command tuples persist. Each
//! submission captures its own matrices and mutable material values, so two
//! renders of the same target in one tick cannot overwrite each other.
use std::collections::HashMap;

#[derive(Clone, Copy, Default)]
struct Draw {
    // program, vertex, index, instance, first, count, instances
    command: [u32; 7],
    extra: usize,
    textures: [u32; 8],
    ntex: usize,
}

#[derive(Default)]
pub(super) struct Compact {
    tables: HashMap<u32, Vec<Draw>>,
    next: Vec<Draw>,
    commands: Vec<u32>,
    uniforms: Vec<f32>,
}

impl Compact {
    pub(super) fn release(&mut self, id: u32) {
        self.tables.remove(&id);
    }

    // Private clip-space filters have no model, world or camera inputs.
    // Restore the canonical ABI here. A single compact table still governs
    // interleaved filter and ordinary draws on the same target.
    pub(super) fn clip(
        &mut self,
        id: u32,
        count: usize,
        edits: &[u32],
        values: &[f32],
    ) -> Result<(&[u32], &[f32]), &'static str> {
        if id == 0 || count != 1 || !(4..=16384 - 80).contains(&values.len()) {
            return Err("Invalid clip filter");
        }
        self.encode(id, count, edits, values, true)
    }

    // The first 40 floats are clear RGBA, view, projection, and padded eye.
    // Each draw then contributes model, model-view, a tightly packed mat3
    // and the shader's user vec4 slots. Rebuild 256-byte alignment in Rust.
    pub(super) fn expand(
        &mut self,
        id: u32,
        count: usize,
        edits: &[u32],
        values: &[f32],
    ) -> Result<(&[u32], &[f32]), &'static str> {
        self.encode(id, count, edits, values, false)
    }

    fn encode(
        &mut self,
        id: u32,
        count: usize,
        mut edits: &[u32],
        values: &[f32],
        clip: bool,
    ) -> Result<(&[u32], &[f32]), &'static str> {
        let (header, mut input) = values
            .split_at_checked(if clip { 4 } else { 40 })
            .ok_or("Missing pass camera")?;
        let matrices = if clip { 0 } else { 41 };
        if count > 1_048_576 || (!clip && count > input.len() / 41) {
            return Err("Invalid pass draw count");
        }
        self.commands.clear();
        self.uniforms.clear();
        self.uniforms.extend_from_slice(&header[..4]);
        self.next.clear();
        let previous = self.tables.get(&id);
        for i in 0..count {
            let row = if edits.first().copied() == Some(i as u32) {
                let &[
                    _,
                    p,
                    vb,
                    ix,
                    inst,
                    start,
                    n,
                    instances,
                    extra,
                    textures,
                    ref tail @ ..,
                ] = edits
                else {
                    return Err("Truncated pass edit");
                };
                if extra > 16384 - 84 || !extra.is_multiple_of(4) || textures > 8 {
                    return Err("Invalid pass edit layout");
                }
                let mut row = Draw {
                    command: [p, vb, ix, inst, start, n, instances],
                    extra: extra as usize,
                    ntex: textures as usize,
                    ..Default::default()
                };
                let (keys, remaining) = tail
                    .split_at_checked(row.ntex)
                    .ok_or("Missing pass textures")?;
                row.textures[..row.ntex].copy_from_slice(keys);
                edits = remaining;
                row
            } else {
                *previous.and_then(|v| v.get(i)).ok_or("Missing pass draw")?
            };
            let (src, tail) = input
                .split_at_checked(matrices + row.extra)
                .ok_or("Missing pass values")?;
            input = tail;
            let offset = self.uniforms.len().next_multiple_of(64);
            let size = 84 + row.extra;
            // Bound the expanded allocation independently from the input view.
            if offset + size > 64 * 1024 * 1024 {
                return Err("Pass uniform buffer too large");
            }
            self.uniforms.resize(offset + size, 0.);
            let out = &mut self.uniforms[offset..];
            if clip {
                // Write directly into the zero-padded GPU block. Four mat4
                // and one std140 mat3 are identity, eye and height are zero.
                for start in [0, 16, 32, 48] {
                    for i in 0..4 {
                        out[start + i * 5] = 1.;
                    }
                }
                for i in 0..3 {
                    out[64 + i * 5] = 1.;
                }
            } else {
                out[..16].copy_from_slice(&src[..16]);
                out[16..48].copy_from_slice(&header[4..36]);
                out[48..64].copy_from_slice(&src[16..32]);
                for column in 0..3 {
                    let a = 64 + column * 4;
                    let b = 32 + column * 3;
                    out[a..a + 3].copy_from_slice(&src[b..b + 3]);
                }
                out[80..84].copy_from_slice(&header[36..40]);
            }
            out[84..].copy_from_slice(&src[matrices..]);
            self.commands.extend_from_slice(&row.command);
            self.commands
                .extend_from_slice(&[offset as u32, size as u32]);
            self.commands.extend_from_slice(&row.textures[..row.ntex]);
            self.next.push(row);
        }
        if !edits.is_empty() || !input.is_empty() {
            return Err("Out-of-order or excess pass data");
        }
        std::mem::swap(self.tables.entry(id).or_default(), &mut self.next);
        Ok((&self.commands, &self.uniforms))
    }
}

// Input attributes borrow the JS buffers. Do not retain a pointer after the
// call. An empty column is an absent attribute, and short UV tails read zero.
pub(super) fn interleave(
    count: usize,
    widths: &[u32],
    columns: &[&[u8]],
) -> Result<Vec<u8>, &'static str> {
    if count == 0
        || count > 1_048_576
        || widths.is_empty()
        || widths.len() > 8
        || widths.len() != columns.len()
        || widths.iter().any(|n| !(1..=4).contains(n))
    {
        return Err("Invalid pass attribute layout");
    }
    let stride = widths.iter().sum::<u32>() as usize * 4;
    let mut out = vec![0u8; count * stride];
    let mut offset = 0;
    for (&width, source) in widths.iter().zip(columns) {
        let bytes = width as usize * 4;
        if !source.len().is_multiple_of(bytes) {
            return Err("Incomplete pass attribute");
        }
        for (row, data) in out.chunks_exact_mut(stride).zip(source.chunks_exact(bytes)) {
            row[offset..offset + bytes].copy_from_slice(data);
        }
        offset += bytes;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const EDIT: [u32; 11] = [0, 10, 20, 0, 30, 0, 6, 1, 4, 1, 32];

    #[test]
    fn clip_filters_share_the_table_without_inheriting_a_camera_or_stale_data() {
        let mut compact = Compact::default();
        let mut data = [2.; 8];
        let (_, first) = compact.clip(4, 1, &EDIT, &data).unwrap();
        assert_eq!(&first[64..68], &[1., 0., 0., 0.]);
        assert_eq!(&first[64 + 84..], &[2.; 4]);
        let (_, ordinary) = compact.expand(4, 1, &[], &[5.; 85]).unwrap();
        assert_eq!(ordinary[64], 5.);
        data[4] = 3.;
        let (_, after) = compact.clip(4, 1, &[], &data).unwrap();
        assert_eq!(after[64 + 16], 1.);
        assert_eq!(after[64 + 84], 3.);
        assert!(compact.clip(4, 1, &[], &[0.; 7]).is_err());
        assert!(compact.clip(0, 1, &EDIT, &data).is_err());
        compact.release(4);
        assert!(compact.clip(4, 1, &[], &data).is_err());
    }

    #[test]
    fn clip_matches_the_full_camera_packet_including_padding() {
        let mut compact = Compact::default();
        let mut packet = [0.; 85];
        packet[..4].copy_from_slice(&[0.5, 0.25, 0.75, 1.]);
        for start in [4, 20, 40, 56] {
            for i in 0..4 {
                packet[start + i * 5] = 1.;
            }
        }
        packet[72] = 1.;
        packet[76] = 1.;
        packet[80] = 1.;
        packet[81..].copy_from_slice(&[4., 2., 3., 1.]);
        let (words, values) = compact.expand(2, 1, &EDIT, &packet).unwrap();
        let expected = (words.to_vec(), values.to_vec());
        compact.expand(2, 1, &[], &[7.; 85]).unwrap();
        let (words, values) = compact
            .clip(2, 1, &[], &[0.5, 0.25, 0.75, 1., 4., 2., 3., 1.])
            .unwrap();
        assert_eq!(words, expected.0);
        assert_eq!(values, expected.1);
    }

    #[test]
    fn retains_draws_but_rebuilds_aligned_uniforms_each_pass() {
        let mut compact = Compact::default();
        let mut edits = EDIT.to_vec();
        edits.extend_from_slice(&[1, 11, 25, 0, 30, 0, 6, 1, 0, 0]);
        let mut data = (0..40 + 45 + 41).map(|i| i as f32).collect::<Vec<_>>();
        let expected = [
            10, 20, 0, 30, 0, 6, 1, 64, 88, 32, 11, 25, 0, 30, 0, 6, 1, 192, 84,
        ];
        let (cmd, t) = compact.expand(7, 2, &edits, &data).unwrap();
        assert_eq!(cmd, expected);
        assert_eq!(&t[..4], &data[..4]);
        assert_eq!(t[64], 40.);
        assert_eq!(t[64 + 16], 4.);
        assert_eq!(t[64 + 32], 20.);
        assert_eq!(t[64 + 48], 56.);
        assert_eq!(
            &t[64 + 64..64 + 76],
            &[72., 73., 74., 0., 75., 76., 77., 0., 78., 79., 80., 0.]
        );
        assert_eq!(
            &t[64 + 80..64 + 88],
            &[36., 37., 38., 39., 81., 82., 83., 84.]
        );
        assert_eq!(&t[152..192], &[0.; 40]);
        assert_eq!(t[192], 85.);
        data[4] = -4.;
        data[81] = 0.;
        let (cmd, t) = compact.expand(7, 2, &[], &data).unwrap();
        assert_eq!(cmd, expected);
        assert_eq!(t[64 + 16], -4.);
        assert_eq!(t[192 + 16], -4.);
        assert_eq!(t[64 + 84], 0.);
        let (cmd, t) = compact
            .expand(7, 2, &[0, 8, 20, 0, 30, 0, 6, 1, 0, 0], &data[..122])
            .unwrap();
        assert_eq!(cmd[0], 8);
        assert_eq!(cmd[9], 11);
        assert_eq!(t[192], data[81]);
    }

    #[test]
    fn failed_edit_is_atomic_and_targets_are_independent() {
        let mut compact = Compact::default();
        let data = [0.; 85];
        compact.expand(0, 1, &EDIT, &data).unwrap();
        assert!(compact.expand(1, 1, &[], &data).is_err());
        let mut edit = EDIT;
        edit[1] = 100;
        compact.expand(1, 1, &edit, &data).unwrap();
        let mut invalid = edit.to_vec();
        invalid.push(0);
        assert!(compact.expand(0, 1, &invalid, &data).is_err());
        assert!(compact.expand(0, 1, &edit[..10], &data).is_err());
        assert!(compact.expand(0, 1, &edit, &data[..84]).is_err());
        assert_eq!(compact.expand(0, 1, &[], &data).unwrap().0[0], 10);
        assert_eq!(compact.expand(1, 1, &[], &data).unwrap().0[0], 100);
        compact.expand(0, 0, &[], &data[..40]).unwrap();
        assert!(compact.expand(0, 1, &[], &data).is_err());
        compact.release(1);
        assert!(compact.expand(1, 1, &[], &data).is_err());
    }

    #[test]
    fn interleave_preserves_bits_and_zero_fills_short_or_absent_inputs() {
        assert_eq!(
            interleave(
                2,
                &[1, 1, 1],
                &[&[1, 2, 3, 4, 5, 6, 7, 8], &[], &[9, 10, 11, 12]]
            )
            .unwrap(),
            [
                1, 2, 3, 4, 0, 0, 0, 0, 9, 10, 11, 12, 5, 6, 7, 8, 0, 0, 0, 0, 0, 0, 0, 0
            ]
        );
        assert!(interleave(1, &[3], &[&[1, 2, 3, 4]]).is_err());
        assert!(interleave(1, &[3], &[]).is_err());
        assert!(interleave(1, &[0], &[&[]]).is_err());
    }
}
