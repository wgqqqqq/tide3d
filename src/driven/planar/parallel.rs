//! Independent 2048-row shards write directly to the final token array.
//! Only variable-length escapes need a deterministic concatenation pass.
use super::{Pose, encode_edits};

pub(super) const PACKED: u32 = 7;

#[derive(Default)]
pub(super) struct Scratch {
    #[cfg(not(target_family = "wasm"))]
    blocks: Vec<native::Block>,
}

pub(super) fn encode(
    previous: &[Pose],
    next: &[Pose],
    packet: &mut Vec<u32>,
    scratch: &mut Scratch,
) -> Result<u32, String> {
    if next.len() != previous.len() {
        return Err("Mismatched planar pose counts".into());
    }
    if next.is_empty() {
        packet.clear();
        return Ok(super::FULL);
    }
    #[cfg(target_family = "wasm")]
    {
        let _ = scratch;
        encode_edits(previous, next, packet)
    }
    #[cfg(not(target_family = "wasm"))]
    {
        let n = next.len();
        let old = bytemuck::cast_slice::<Pose, [u32; 4]>(previous);
        let new = bytemuck::cast_slice::<Pose, [u32; 4]>(next);
        // Preserve the cheaper sparse-list path for mostly idle streams.
        if [0, n / 3, n / 2, n - 1]
            .into_iter()
            .filter(|&i| old[i] == new[i])
            .count()
            >= 3
        {
            return encode_edits(previous, next, packet);
        }
        let threshold = if cfg!(any(target_os = "ios", target_os = "android")) {
            32768
        } else {
            16384
        };
        native::pack(old, new, packet, scratch, n >= threshold)
    }
}

#[cfg(not(target_family = "wasm"))]
mod native {
    use super::super::{FULL, INVALID, valid};
    use super::{PACKED, Scratch};
    use tide3d_world::Jobs;

    pub(super) const WIDTH: usize = 2048;
    type Row = [u32; 4];

    #[derive(Default)]
    pub(super) struct Block {
        tail: Vec<u32>,
        invalid: bool,
    }

    // Reuse the preceding escape's heading only on exact bit equality.
    // One local offset avoids clearing and probing a dictionary per block.
    #[inline(always)]
    fn escape(tail: &mut Vec<u32>, recent: &mut u16, row: &Row, dx: u32, dz: u32) -> u32 {
        let mut heading = usize::from(*recent);
        if heading == usize::from(u16::MAX) || tail[heading..heading + 2] != row[2..4] {
            heading = tail.len();
            *recent = heading as u16;
            tail.extend_from_slice(&row[2..4]);
        }
        let start = tail.len();
        let small = (dx.wrapping_add(32768) | dz.wrapping_add(32768)) < 65536;
        if small {
            tail.push((dx & 0xffff) | (dz << 16));
        } else {
            tail.extend_from_slice(&row[..2]);
        }
        // Each earlier row appended at most four words. Each offset has 13
        // bits and even the last uncompressed pair begins at most at 8190.
        debug_assert!(heading < 8192 && start < 8192);
        (3 << 30) | (u32::from(small) << 26) | ((heading as u32) << 13) | start as u32
    }

    fn encode_block(old: &[Row], new: &[Row], tokens: &mut [u32], block: &mut Block) {
        let mut recent = u16::MAX;
        block.invalid = false;
        block.tail.clear();
        for ((a, b), token) in old.iter().zip(new).zip(tokens) {
            if !valid(b) {
                block.invalid = true;
                return;
            }
            let x = a[0] ^ b[0];
            let z = a[1] ^ b[1];
            let straight = ((a[2] ^ b[2]) | (a[3] ^ b[3])) == 0;
            if straight & ((x == 0) | (z == 0)) & ((x | z) < (1 << 30)) {
                *token = x | z | (u32::from(z != 0) << 30);
                continue;
            }
            let dx = b[0].wrapping_sub(a[0]);
            let dz = b[1].wrapping_sub(a[1]);
            if straight & ((dx.wrapping_add(16384) | dz.wrapping_add(16384)) < 32768) {
                *token = (2 << 30) | (dx & 0x7fff) | ((dz & 0x7fff) << 15);
            } else {
                *token = escape(&mut block.tail, &mut recent, b, dx, dz);
            }
        }
    }

    pub(super) fn pack(
        old: &[Row],
        new: &[Row],
        packet: &mut Vec<u32>,
        scratch: &mut Scratch,
        parallel: bool,
    ) -> Result<u32, String> {
        let n = new.len();
        let count = n.div_ceil(WIDTH);
        let blocks = &mut scratch.blocks;
        if blocks.len() < count {
            blocks.resize_with(count, Block::default);
        }
        let blocks = &mut blocks[..count];
        packet.resize(n + count, 0);
        let fill = |i: usize, tokens: &mut [u32], block: &mut Block| {
            let start = i * WIDTH;
            let end = start + tokens.len();
            encode_block(&old[start..end], &new[start..end], tokens, block);
        };
        if parallel {
            Jobs::shared_chunks(&mut packet[..n], WIDTH, blocks, fill);
        } else {
            for (i, (tokens, block)) in packet[..n].chunks_mut(WIDTH).zip(&mut *blocks).enumerate()
            {
                fill(i, tokens, block);
            }
        }
        let mut size = packet.len();
        for block in &*blocks {
            if block.invalid {
                return Err(INVALID.into());
            }
            size += block.tail.len();
        }
        if size >= 4 * n || size > u32::MAX as usize {
            packet.clear();
            return Ok(FULL);
        }
        packet.reserve(size - packet.len());
        for (i, block) in blocks.iter().enumerate() {
            packet[n + i] = packet.len() as u32;
            packet.extend_from_slice(&block.tail);
        }
        Ok(PACKED)
    }
}

#[cfg(all(test, not(target_family = "wasm")))]
mod tests {
    use super::super::{FULL, INVALID, SPARSE};
    use super::*;

    type Row = [u32; 4];
    const BASE: Row = [0x4300_0000, 0x4210_0000, 0x3f80_0000, 0];

    fn mixed_row(i: usize) -> Row {
        let [x, z, h, l] = BASE;
        match i % 10 {
            0 => [x - 9, z, h, l],
            1 => [x, z + 123, h, l],
            2 => [x - 16384, z + 16383, h, l],
            3 => [x + 16384, z - 16385, h, l],
            4 => [x - 32768, z + 32767, 0x8000_0000, h],
            5 => [x - 32769, z + 32768, 0x8000_0000, h],
            6 => [0x8000_0000, 0x7f7f_ffff, 0x8000_0001, h],
            7 => BASE,
            _ => [x + 33, z - 17, h, l],
        }
    }

    fn decode(before: &[Row], packet: &[u32]) -> Vec<Row> {
        let mut after = before.to_vec();
        for (i, row) in after.iter_mut().enumerate() {
            let token = packet[i];
            match token >> 30 {
                axis @ (0 | 1) => row[axis as usize] ^= token & 0x3fff_ffff,
                2 => {
                    row[0] = row[0].wrapping_add_signed((token << 17) as i32 >> 17);
                    row[1] = row[1].wrapping_add_signed((token << 2) as i32 >> 17);
                }
                _ => {
                    let base = packet[before.len() + (i >> 11)] as usize;
                    let at = base + (token as usize & 8191);
                    let dir = base + ((token as usize >> 13) & 8191);
                    row[2..].copy_from_slice(&packet[dir..dir + 2]);
                    if token & (1 << 26) != 0 {
                        let word = packet[at];
                        row[0] = row[0].wrapping_add_signed(word as i16 as i32);
                        row[1] = row[1].wrapping_add_signed(word as i32 >> 16);
                    } else {
                        row[..2].copy_from_slice(&packet[at..at + 2]);
                    }
                }
            }
        }
        after
    }

    #[test]
    fn sharded_and_serial_packets_match_bit_for_bit_across_short_tails_and_reuse() {
        let mut scratch = Scratch::default();
        let mut actual = Vec::new();
        for n in [100_003, 10_000, 2049, 2048, 33, 65_537] {
            let old = vec![BASE; n];
            let new: Vec<_> = (0..n).map(mixed_row).collect();
            let mut expected = Vec::new();
            assert_eq!(
                native::pack(&old, &new, &mut expected, &mut scratch, false),
                Ok(PACKED)
            );
            assert_eq!(
                native::pack(&old, &new, &mut actual, &mut scratch, true),
                Ok(PACKED)
            );
            assert_eq!(actual, expected);
            assert!(actual.len() < 4 * n);
            assert_eq!(decode(&old, &actual), new);
            assert_eq!(actual[4] >> 13 & 8191, actual[5] >> 13 & 8191);
            assert_ne!(actual[4] & (1 << 26), 0);
            assert_eq!(actual[5] & (1 << 26), 0);
        }
    }

    #[test]
    fn last_escape_fits_at_word_8190_and_full_fallback_still_validates_the_tail() {
        let mut scratch = Scratch::default();
        let mut packet = Vec::new();
        let old = vec![BASE; 4096];
        let mut new: Vec<_> = (0..4096)
            .map(|i| [0x8000_0000, 0, 0x3f00_0000 + i, 0])
            .collect();
        assert_eq!(
            native::pack(&old, &new, &mut packet, &mut scratch, true),
            Ok(FULL)
        );
        assert!(packet.is_empty());
        new[4095][3] = f32::NEG_INFINITY.to_bits();
        assert_eq!(
            native::pack(&old, &new, &mut packet, &mut scratch, true).unwrap_err(),
            INVALID
        );
        new[2048..].fill(BASE);
        assert_eq!(
            native::pack(&old, &new, &mut packet, &mut scratch, true),
            Ok(PACKED)
        );
        assert_eq!(packet[2047] & 8191, 8190);
        assert_eq!(decode(&old, &packet), new);
    }

    #[test]
    fn sparse_and_bad_inputs_have_a_safe_fallback() {
        let mut scratch = Scratch::default();
        let mut packet = Vec::new();
        let old = vec![[0.; 4]; 100_003];
        let mut new = old.clone();
        new[9][0] = -0.;
        assert_eq!(encode(&old, &new, &mut packet, &mut scratch), Ok(SPARSE));
        assert_eq!(packet, [9, 0x8000_0000, 0, 0, 0]);
        new[8192][1] = f32::NAN;
        assert_eq!(
            encode(&old, &new, &mut packet, &mut scratch).unwrap_err(),
            INVALID
        );
        new.fill([1.; 4]);
        for lane in 0..4 {
            new[100002][lane] = f32::INFINITY;
            assert_eq!(
                encode(&old, &new, &mut packet, &mut scratch).unwrap_err(),
                INVALID
            );
            new[100002][lane] = 1.;
        }
        assert!(encode(&old, &new[1..], &mut packet, &mut scratch).is_err());
        assert_eq!(encode(&[], &[], &mut packet, &mut scratch), Ok(FULL));
    }
    #[test]
    #[ignore = "requires compute and storage buffers"]
    fn exact_packed_gpu_records() -> Result<(), Box<dyn std::error::Error>> {
        use super::super::unpack;
        use crate::{
            Mat4, Material, Mesh, Vertex,
            driven::{Allocation, DrivenRenderer, Key, STRIDE, Usage, gpu},
        };
        const N: usize = 100_003;
        const SLOT: u32 = 173;
        let adapter =
            pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
        let info = adapter.get_info();
        eprintln!("{} {:?}, {N} planar records", info.name, info.backend);
        #[cfg(target_os = "macos")]
        assert_eq!(info.backend, gpu::Backend::Metal);
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
        let mesh = Mesh {
            vertices: [[0., 0., 0.], [0., 1., 0.], [1., 0., 0.]]
                .map(|position| Vertex {
                    position,
                    normal: [0., 0., 1.],
                    uv: [0.; 2],
                })
                .to_vec(),
            indices: vec![0, 1, 2],
            material: Material::default(),
            transform: Mat4::IDENTITY,
        };
        let mut renderer = DrivenRenderer::new(&device);
        renderer.upload_key(&device, &queue, Key::External(1), &mesh, &mesh)?;
        let buffer = |usage| {
            device.create_buffer(&gpu::BufferDescriptor {
                label: None,
                size: N as u64 * STRIDE,
                mapped_at_creation: false,
                usage,
            })
        };
        let source = buffer(Usage::VERTEX | Usage::STORAGE | Usage::COPY_SRC | Usage::COPY_DST);
        renderer.batches[0].data = Some(Allocation {
            source: source.clone(),
            lists: None,
        });
        let readback = buffer(Usage::MAP_READ | Usage::COPY_DST);
        let base = vec![BASE.map(f32::from_bits); N];
        let mixed: Vec<_> = (0..N)
            .map(|i| {
                let bits = if i < native::WIDTH {
                    // Force the last escape in this shard to address offset 8190.
                    [0x8000_0000, 0, 0x3f00_0000 + i as u32, 0]
                } else if i == N - 1 {
                    [0x8000_0000, 0x8000_0001, 0x8000_0000, 0x3f80_0000]
                } else {
                    mixed_row(i)
                };
                bits.map(f32::from_bits)
            })
            .collect();
        let mut staging = Vec::new();
        for (expected, mode) in [(&base, FULL), (&mixed, PACKED), (&base, PACKED)] {
            staging.clone_from(expected);
            let stats =
                renderer.sync_planar_parallel_owned(&device, &queue, 1, &mut staging, SLOT)?;
            let stream = renderer.batches[0].planar.as_ref().unwrap();
            assert_eq!(stream.params[1] >> 8, mode);
            if mode == PACKED {
                assert!(stats.bytes < N * 16);
                assert_eq!(stats.bytes, stream.packet.len() * 4);
                if std::ptr::eq(expected, &mixed) {
                    assert_eq!(stream.packet[2047] & 8191, 8190);
                }
            }
            let mut encoder = device.create_command_encoder(&Default::default());
            renderer.expand_planar(&mut encoder);
            encoder.copy_buffer_to_buffer(&source, 0, &readback, 0, source.size());
            queue.submit([encoder.finish()]);
            let (tx, rx) = std::sync::mpsc::channel();
            readback
                .slice(..)
                .map_async(gpu::MapMode::Read, move |s| tx.send(s).unwrap());
            device.poll(gpu::PollType::wait_indefinitely())?;
            rx.recv()??;
            let data = readback.slice(..).get_mapped_range()?;
            assert_eq!(data.len(), expected.len() * STRIDE as usize);
            for (i, &pose) in expected.iter().enumerate() {
                let offset = i * STRIDE as usize;
                assert_eq!(
                    &data[offset..offset + STRIDE as usize],
                    bytemuck::bytes_of(&unpack(pose, SLOT)),
                    "GPU record {i}"
                );
            }
            drop(data);
            readback.unmap();
        }
        Ok(())
    }
}
