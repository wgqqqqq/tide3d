//! Two bounded draw plans per attachment. Keep the fully encoded commands
//! and uniform destinations, never a JS pointer. Each submit still encodes
//! a real pass with current resources, even if its packet has not changed.
use std::collections::{HashMap, hash_map::Entry};

type Snapshot = Option<[f64; 32]>;

enum Inputs<'a> {
    Clip,
    Packed,
    // Unobserved draws have an immutable view/model pair. Other draws
    // retain their original 41 floats at their position in the stream.
    Batch(&'a [Snapshot]),
}

#[derive(Default)]
struct Plan {
    commands: Vec<u32>,
    // The kth draw starts at commands[starts[k]]. Its immutable words
    // include the destination and size of its aligned GPU uniform block.
    starts: Vec<usize>,
    floats: usize,
    // Only private single-quad filters may reuse complete uniform blocks.
    clip: Vec<f32>,
}

impl Plan {
    fn compile(&mut self, old: &Self, count: usize, mut edits: &[u32]) -> Result<(), &'static str> {
        self.commands.clear();
        self.starts.clear();
        self.floats = 4;
        self.clip.clear();
        for i in 0..count {
            let (command, size, textures) = if edits.first().copied() == Some(i as u32) {
                let (edit, tail) = edits.split_at_checked(10).ok_or("Truncated pass edit")?;
                let extra = edit[8];
                let textures = edit[9] as usize;
                if extra > 16384 - 84 || !extra.is_multiple_of(4) || textures > 8 {
                    return Err("Invalid pass edit layout");
                }
                let (keys, remaining) = tail
                    .split_at_checked(textures)
                    .ok_or("Missing pass textures")?;
                edits = remaining;
                (&edit[1..8], 84 + extra as usize, keys)
            } else {
                let start = *old.starts.get(i).ok_or("Missing pass draw")?;
                let end = old.starts.get(i + 1).copied().unwrap_or(old.commands.len());
                let row = &old.commands[start..end];
                (&row[..7], row[8] as usize, &row[9..])
            };
            // Earlier edits may shift the offsets of otherwise unchanged draws.
            let offset = self.floats.next_multiple_of(64);
            self.floats = offset + size;
            if self.floats > 64 * 1024 * 1024 {
                return Err("Pass uniform buffer too large");
            }
            self.starts.push(self.commands.len());
            self.commands.extend_from_slice(command);
            self.commands
                .extend_from_slice(&[offset as u32, size as u32]);
            self.commands.extend_from_slice(textures);
        }
        if !edits.is_empty() {
            return Err("Out-of-order or excess pass data");
        }
        Ok(())
    }

    fn prepare(
        &mut self,
        scratch: &mut Vec<f32>,
        values: &[f32],
        inputs: Inputs<'_>,
    ) -> Result<(), &'static str> {
        if matches!(inputs, Inputs::Clip) {
            // First block always starts at float 64. Initialize the clip-space
            // matrices once and patch only clear color and live shader fields.
            if values.len() + 64 + 84 - 4 != self.floats {
                return Err("Invalid filter values");
            }
            if self.clip.is_empty() {
                self.clip.resize(self.floats, 0.);
                for start in [0, 16, 32, 48] {
                    for i in 0..4 {
                        self.clip[64 + start + i * 5] = 1.;
                    }
                }
                for i in 0..3 {
                    self.clip[64 + 64 + i * 5] = 1.;
                }
            }
            self.clip[..4].copy_from_slice(&values[..4]);
            self.clip[64 + 84..].copy_from_slice(&values[4..]);
            return Ok(());
        }

        let (header, mut input) = values.split_at_checked(40).ok_or("Missing pass camera")?;
        scratch.clear();
        scratch.extend_from_slice(&header[..4]);
        for (i, &start) in self.starts.iter().enumerate() {
            let offset = self.commands[start + 7] as usize;
            let size = self.commands[start + 8] as usize;
            let snapshot = match inputs {
                Inputs::Batch(rows) => rows[i].as_ref(),
                _ => None,
            };
            let matrices = if snapshot.is_some() { 0 } else { 41 };
            let (src, tail) = input
                .split_at_checked(matrices + size - 84)
                .ok_or("Missing pass values")?;
            input = tail;
            scratch.resize(offset + size, 0.);
            let out = &mut scratch[offset..];
            let packed;
            let matrix = if let Some(snapshot) = snapshot {
                packed = super::prepare::from_snapshot(snapshot);
                &packed[..]
            } else {
                src
            };
            out[..16].copy_from_slice(&matrix[..16]);
            out[16..48].copy_from_slice(&header[4..36]);
            out[48..64].copy_from_slice(&matrix[16..32]);
            for column in 0..3 {
                let a = 64 + column * 4;
                let b = 32 + column * 3;
                out[a..a + 3].copy_from_slice(&matrix[b..b + 3]);
            }
            out[80..84].copy_from_slice(&header[36..40]);
            out[84..].copy_from_slice(&src[matrices..]);
        }
        if !input.is_empty() {
            return Err("Excess pass data");
        }
        self.clip.clear();
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Compact {
    tables: HashMap<(u32, bool), Plan>,
    next: Plan,
    uniforms: Vec<f32>,
}

impl Compact {
    pub(super) fn release(&mut self, id: u32) {
        self.tables.remove(&(id, false));
        self.tables.remove(&(id, true));
    }

    // Private clip-space filters have no model, world or camera inputs.
    // Ordinary draws and the primary clip filter share the first slot.
    pub(super) fn clip(
        &mut self,
        key: (u32, bool),
        count: usize,
        edits: &[u32],
        values: &[f32],
    ) -> Result<(&[u32], &[f32]), &'static str> {
        if key.0 == 0 || count != 1 || !(4..=16384 - 80).contains(&values.len()) {
            return Err("Invalid clip filter");
        }
        self.encode(key, count, edits, values, Inputs::Clip)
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
        self.encode((id, false), count, edits, values, Inputs::Packed)
    }

    pub(super) fn batch(
        &mut self,
        id: u32,
        count: usize,
        edits: &[u32],
        values: &[f32],
        rows: &[Snapshot],
    ) -> Result<(&[u32], &[f32]), &'static str> {
        if rows.len() != count || count > super::prepare::MAX_SNAPSHOTS {
            return Err("Invalid pass matrix count");
        }
        self.encode((id, false), count, edits, values, Inputs::Batch(rows))
    }

    pub(super) fn replay_clip(&self, key: (u32, bool)) -> Result<(&[u32], &[f32]), &'static str> {
        let plan = self
            .tables
            .get(&key)
            .filter(|p| !p.clip.is_empty())
            .ok_or("Missing filter plan")?;
        Ok((&plan.commands, &plan.clip))
    }

    fn encode(
        &mut self,
        key: (u32, bool),
        count: usize,
        edits: &[u32],
        values: &[f32],
        inputs: Inputs<'_>,
    ) -> Result<(&[u32], &[f32]), &'static str> {
        if count > 1_048_576
            || (matches!(inputs, Inputs::Packed) && count > values.len().saturating_sub(40) / 41)
        {
            return Err("Invalid pass draw count");
        }
        // Never publish a partial layout or create an entry for a failed
        // first draw. An attachment may shrink, grow or change its schema.
        let active = match self.tables.entry(key) {
            Entry::Occupied(entry) => {
                let active = entry.into_mut();
                if edits.is_empty() && active.starts.len() == count {
                    active.prepare(&mut self.uniforms, values, inputs)?;
                } else {
                    self.next.compile(active, count, edits)?;
                    self.next.prepare(&mut self.uniforms, values, inputs)?;
                    std::mem::swap(active, &mut self.next);
                }
                active
            }
            Entry::Vacant(entry) => {
                let mut plan = Plan::default();
                plan.compile(&Plan::default(), count, edits)?;
                plan.prepare(&mut self.uniforms, values, inputs)?;
                entry.insert(plan)
            }
        };
        Ok((
            &active.commands,
            if active.clip.is_empty() {
                &self.uniforms
            } else {
                &active.clip
            },
        ))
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
    fn alternating_filter_slots_are_isolated_and_released_together() {
        let mut pass = Compact::default();
        pass.clip((4, false), 1, &EDIT, &[1.; 8]).unwrap();
        pass.clip((4, true), 1, &EDIT, &[2.; 8]).unwrap();
        assert_eq!(pass.replay_clip((4, false)).unwrap().1[0], 1.);
        assert!(pass.clip((4, true), 1, &[], &[5.; 7]).is_err());
        pass.expand(4, 1, &[], &[0.; 85]).unwrap();
        assert!(pass.replay_clip((4, false)).is_err());
        assert_eq!(pass.replay_clip((4, true)).unwrap().1[0], 2.);
        pass.release(4);
        assert!(pass.replay_clip((4, true)).is_err());
        assert!(pass.clip((4, false), 1, &[], &[0.; 8]).is_err());
    }

    #[test]
    fn replay_reuses_native_commands_and_live_filter_values_until_replaced() {
        let mut pass = Compact::default();
        assert!(pass.replay_clip((4, false)).is_err());
        assert!(pass.clip((4, false), 1, &[], &[1.; 8]).is_err());
        assert!(!pass.tables.contains_key(&(4, false)));
        let (cmd, data) = pass.clip((4, false), 1, &EDIT, &[2.; 8]).unwrap();
        let buffers = (cmd.as_ptr(), data.as_ptr());
        pass.clip((7, false), 1, &EDIT, &[4.; 8]).unwrap();
        let (cmd, data) = pass.clip((4, false), 1, &[], &[5.; 8]).unwrap();
        assert_eq!(buffers, (cmd.as_ptr(), data.as_ptr()));
        assert!(pass.clip((4, false), 1, &[], &[9.; 7]).is_err());
        assert!(pass.clip((4, false), 1, &EDIT[..10], &[9.; 8]).is_err());
        let (cmd, data) = pass.replay_clip((4, false)).unwrap();
        assert_eq!(buffers, (cmd.as_ptr(), data.as_ptr()));
        assert_eq!(&data[..4], &[5.; 4]);
        assert_eq!(&data[64 + 84..], &[5.; 4]);
        assert_eq!(pass.replay_clip((7, false)).unwrap().1[0], 4.);
        // Changing only the input form keeps command memory, but cannot
        // inherit a filter's last uniform block in an ordinary pass.
        assert_eq!(
            pass.expand(4, 1, &[], &[3.; 85]).unwrap().0.as_ptr(),
            buffers.0
        );
        assert!(pass.replay_clip((4, false)).is_err());
        pass.release(7);
        assert!(pass.replay_clip((7, false)).is_err());
    }

    #[test]
    fn an_earlier_resize_relocates_all_following_draws_without_rebinding_them() {
        let mut pass = Compact::default();
        let mut edits = EDIT.to_vec();
        edits.extend_from_slice(&[1, 11, 21, 7, 31, 0, 6, 2, 0, 2, 9, 10]);
        let data = (0..126).map(|i| i as f32).collect::<Vec<_>>();
        let (commands, _) = pass.expand(0, 2, &edits, &data).unwrap();
        assert_eq!(commands[17], 192);
        let mut changed = EDIT;
        changed[8] = 64;
        let longer = (0..186).map(|i| i as f32).collect::<Vec<_>>();
        let (commands, gpu) = pass.expand(0, 2, &changed, &longer).unwrap();
        assert_eq!(&commands[10..], &[11, 21, 7, 31, 0, 6, 2, 256, 84, 9, 10]);
        assert_eq!(gpu[256], 145.);
        let stable = commands.as_ptr();
        let (commands, gpu) = pass.expand(0, 2, &[], &[1.; 186]).unwrap();
        assert_eq!(stable, commands.as_ptr());
        assert_eq!(gpu[256], 1.);
        pass.expand(0, 1, &[], &longer[..145]).unwrap();
        assert!(pass.expand(0, 2, &[], &longer).is_err());
    }

    #[test]
    fn mixed_snapshots_match_visible_matrix_packets_bit_for_bit() {
        let mut compact = Compact::default();
        let mut edits = EDIT.to_vec();
        edits.extend_from_slice(&[1, 11, 25, 0, 30, 0, 6, 1, 0, 0]);
        edits.extend_from_slice(&[2, 12, 26, 0, 30, 0, 6, 1, 4, 0]);
        let mut row = [0.; 32];
        for diagonal in [0, 5, 10, 15] {
            row[diagonal] = 1.;
            row[16 + diagonal] = 1.;
        }
        row[12] = -1.;
        row[28] = 1.0000000001;
        row[21] = 2.;
        let mut singular = row;
        singular[16] = 0.;
        singular[12] = 2.;
        let rows = [Some(row), None, Some(singular)];
        let mut data = vec![7.; 40];
        data.extend_from_slice(&[1., 2., 3., 4.]);
        data.extend_from_slice(&[8.; 41]);
        data.extend_from_slice(&[5., 6., 7., 8.]);
        let mut packed = data[..40].to_vec();
        packed.extend_from_slice(&super::super::prepare::from_snapshot(&row));
        packed.extend_from_slice(&data[40..85]);
        packed.extend_from_slice(&super::super::prepare::from_snapshot(&singular));
        packed.extend_from_slice(&data[85..]);
        let (cmd, gpu) = compact.expand(1, 3, &edits, &packed).unwrap();
        let expected = (
            cmd.to_vec(),
            gpu.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
        );
        assert!(compact.batch(1, 3, &[], &data, &rows[..2]).is_err());
        assert!(compact.batch(1, 3, &[], &data[..88], &rows).is_err());
        let (cmd, gpu) = compact.batch(1, 3, &[], &data, &rows).unwrap();
        assert_eq!(cmd, expected.0);
        assert_eq!(
            gpu.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            expected.1
        );
        assert_eq!(gpu[64 + 60], (row[28] - 1.) as f32);
        assert_eq!(gpu[64 + 69], 0.5);
        assert_eq!(&gpu[320 + 64..320 + 76], &[0.; 12]);
    }

    #[test]
    fn clip_filters_share_the_table_without_inheriting_a_camera_or_stale_data() {
        let mut compact = Compact::default();
        let mut data = [2.; 8];
        let (_, first) = compact.clip((4, false), 1, &EDIT, &data).unwrap();
        assert_eq!(&first[64..68], &[1., 0., 0., 0.]);
        assert_eq!(&first[64 + 84..], &[2.; 4]);
        let (_, ordinary) = compact.expand(4, 1, &[], &[5.; 85]).unwrap();
        assert_eq!(ordinary[64], 5.);
        data[4] = 3.;
        let (_, after) = compact.clip((4, false), 1, &[], &data).unwrap();
        assert_eq!(after[64 + 16], 1.);
        assert_eq!(after[64 + 84], 3.);
        assert!(compact.clip((4, false), 1, &[], &[0.; 7]).is_err());
        assert!(compact.clip((0, false), 1, &EDIT, &data).is_err());
        compact.release(4);
        assert!(compact.clip((4, false), 1, &[], &data).is_err());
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
            .clip((2, false), 1, &[], &[0.5, 0.25, 0.75, 1., 4., 2., 3., 1.])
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
