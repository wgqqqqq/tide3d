//! Only retain small, validated shader passes. A snapshot owns its original
//! immutable uniform binding. Queue writes to a shared buffer would run before
//! *all* the draws in one submission, including earlier draws to the same target.
//! Retiring an entry drops our references, never destroys an encoded resource.
use super::{Format, Layer};

const MAX_PASSES: usize = 16;
const MAX_WORDS: usize = 144; // at most 16 draws (9 header words each)
const MAX_UNIFORM_BYTES: usize = 16 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Attachment {
    pub id: u32,
    pub format: Format,
    pub depth: bool,
    pub samples: u32,
    pub size: (u32, u32),
}

struct Snapshot {
    target: Attachment,
    commands: Box<[u32]>,
    values: Box<[u8]>,
    layer: Layer,
}

#[derive(Default)]
pub(super) struct Cache {
    entries: Vec<Snapshot>,
    #[cfg(any(feature = "frame-tape", test))]
    pub(super) stats: [u64; 5],
}

impl Cache {
    pub(super) fn invalidate(&mut self, id: u32) {
        // The command stream includes every program, buffer, and sampled
        // texture ID. A numeric collision with a non-ID word is a safe miss.
        self.entries
            .retain(|s| s.target.id != id && !s.commands.contains(&id));
    }

    pub(super) fn lookup(
        &mut self,
        target: Attachment,
        commands: &[u32],
        values: &[u8],
    ) -> Option<&Layer> {
        if commands.is_empty() || commands.len() > MAX_WORDS || values.len() > MAX_UNIFORM_BYTES {
            return None;
        }
        // Use bytes, including signed zero and NaN payloads. Texture contents
        // stay live: bind groups reference the current GPU views, not pixels.
        let i = self.entries.iter().rposition(|s| {
            s.target == target && &*s.commands == commands && &*s.values == values
        })?;
        self.entries[i..].rotate_left(1);
        let entry = self.entries.last().unwrap();
        #[cfg(any(feature = "frame-tape", test))]
        {
            self.stats[0] += 1;
            self.stats[4] += entry.layer.draws.len() as u64;
        }
        Some(&entry.layer)
    }

    pub(super) fn insert(
        &mut self,
        target: Attachment,
        commands: &[u32],
        values: &[u8],
        layer: Layer,
    ) {
        if commands.is_empty() {
            return;
        }
        #[cfg(any(feature = "frame-tape", test))]
        {
            self.stats[1] += 1;
            self.stats[2] += values.len() as u64;
            self.stats[3] += layer.draws.len() as u64;
        }
        if commands.len() > MAX_WORDS || values.len() > MAX_UNIFORM_BYTES {
            return;
        }
        if self.entries.len() == MAX_PASSES {
            self.entries.remove(0);
        }
        self.entries.push(Snapshot {
            target,
            commands: commands.into(),
            values: values.into(),
            layer,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TARGET: Attachment = Attachment {
        id: 42,
        format: Format::Rgba8Unorm,
        depth: false,
        samples: 1,
        size: (32, 16),
    };
    const DRAW: [u32; 10] = [50, 51, 52, 53, 0, 3, 1, 64, 4, 54];

    fn layer() -> Layer {
        Layer {
            draws: Vec::new(),
            #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
            samples: 1,
        }
    }

    #[test]
    fn distinguishes_layout_and_bitwise_values_and_retires_dependencies() {
        let mut c = Cache::default();
        let bytes = [0u32, 0x7fc00001];
        let values = bytemuck::cast_slice(&bytes);
        c.insert(TARGET, &DRAW, values, layer());
        for target in [
            Attachment { id: 43, ..TARGET },
            Attachment {
                size: (64, 16),
                ..TARGET
            },
            Attachment {
                format: Format::Rgba16Float,
                ..TARGET
            },
            Attachment {
                depth: true,
                ..TARGET
            },
            Attachment {
                samples: 4,
                ..TARGET
            },
        ] {
            assert!(c.lookup(target, &DRAW, values).is_none());
        }
        for i in 0..DRAW.len() {
            let mut edited = DRAW;
            edited[i] += 1;
            assert!(c.lookup(TARGET, &edited, values).is_none());
        }
        for different in [[0x80000000u32, bytes[1]], [0, 0x7fc00002]] {
            assert!(
                c.lookup(TARGET, &DRAW, bytemuck::cast_slice(&different))
                    .is_none()
            );
        }
        c.invalidate(80);
        for id in [42, 50, 51, 52, 53, 54] {
            assert!(c.lookup(TARGET, &DRAW, values).is_some());
            c.invalidate(id);
            assert!(c.lookup(TARGET, &DRAW, values).is_none());
            c.insert(TARGET, &DRAW, values, layer());
        }
    }

    #[test]
    fn bounds_uniform_and_binding_residency_under_churn() {
        let mut c = Cache::default();
        c.insert(TARGET, &[], &[0; 16], layer());
        c.insert(TARGET, &[0; MAX_WORDS + 1], &[0; 16], layer());
        c.insert(TARGET, &DRAW, &[0; MAX_UNIFORM_BYTES + 4], layer());
        assert!(c.entries.is_empty());
        c.insert(TARGET, &DRAW, &[0; 16], layer());
        for n in 1..=64 {
            c.insert(TARGET, &DRAW, &[n; 16], layer());
            assert!(c.lookup(TARGET, &DRAW, &[0; 16]).is_some());
            assert!(c.entries.len() <= MAX_PASSES);
        }
        assert_eq!(c.entries.len(), MAX_PASSES);
        assert!(c.lookup(TARGET, &DRAW, &[1; 16]).is_none());
        assert_eq!(
            c.stats[..3],
            [64, 67, (66 * 16 + MAX_UNIFORM_BYTES + 4) as u64]
        );
    }
}
