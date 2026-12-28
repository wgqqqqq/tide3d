//! A packet describes the whole bank. Indices are stable voice identities,
//! so changing pitch or volume between rendered frames retains waveform phase.
use std::f32::consts::TAU;

const RATE: f32 = 48_000.;
const MAX: usize = 8;
const WIDTH: usize = 4;

#[derive(Clone, Copy, Default)]
pub(super) struct Layer {
    wave: u8,
    hz: f32,
    level: f32,
    cutoff: f32,
}

pub(super) fn decode(packet: &[f32]) -> Option<Vec<Layer>> {
    let (rows, tail) = packet.as_chunks::<WIDTH>();
    if !tail.is_empty() || rows.len() > MAX {
        return None;
    }
    rows.iter()
        .map(|row| {
            let [wave, hz, level, cutoff] = *row;
            (matches!(wave, 0. | 1. | 2. | 3.)
                && (20.0..=16_000.).contains(&hz)
                && (0.0..=1.).contains(&level)
                && (20.0..=20_000.).contains(&cutoff))
            .then_some(Layer {
                wave: wave as u8,
                hz,
                level,
                cutoff,
            })
        })
        .collect()
}

#[derive(Default)]
struct Voice {
    target: Layer,
    phase: f32,
    hz: f32,
    level: f32,
    seed: u32,
    low: f32,
    high: f32,
}

#[derive(Default)]
pub(super) struct Bank([Voice; MAX]);

impl Bank {
    pub fn set(&mut self, layers: &[Layer]) {
        for (i, voice) in self.0.iter_mut().enumerate() {
            if let Some(&layer) = layers.get(i) {
                if voice.hz == 0. || voice.target.wave != layer.wave {
                    *voice = Voice {
                        hz: layer.hz,
                        seed: 398_721 * (1 + i as u32),
                        ..Voice::default()
                    };
                }
                voice.target = layer;
            } else {
                voice.target.level = 0.;
            }
        }
    }

    pub fn mix(&mut self, block: &mut [[f32; 2]]) -> bool {
        let mut active = false;
        for v in &mut self.0 {
            if v.target.level == 0. && v.level < 1e-5 {
                v.level = 0.;
                continue;
            }
            active = true;
            let noise = v.target.wave == 3;
            let alpha = |f: f32| 1. - (-TAU * f / RATE).exp();
            // Noise uses a pair of one-poles around the requested band.
            let lp = alpha(if noise {
                v.target.hz * 1.4
            } else {
                v.target.cutoff
            });
            let hp = alpha(v.target.hz * 0.7);
            for frame in &mut *block {
                v.level += (v.target.level - v.level) * 0.003;
                v.hz += (v.target.hz - v.hz) * 0.001;
                v.phase = (v.phase + v.hz / RATE).fract();
                let sample = match v.target.wave {
                    0 => (v.phase * TAU).sin(),
                    1 => 2. * v.phase - 1.,
                    2 => {
                        if v.phase < 0.5 {
                            1.
                        } else {
                            -1.
                        }
                    }
                    _ => {
                        v.seed ^= v.seed << 13;
                        v.seed ^= v.seed >> 17;
                        v.seed ^= v.seed << 5;
                        v.seed as i32 as f32 / 2_147_483_648.
                    }
                };
                v.low += (sample - v.low) * lp;
                let filtered = if noise {
                    v.high += (sample - v.high) * hp;
                    v.low - v.high
                } else {
                    v.low
                };
                let value = filtered * v.level * std::f32::consts::FRAC_1_SQRT_2;
                for ch in frame {
                    *ch = (*ch + value).clamp(-1., 1.);
                }
            }
        }
        active
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_packets() {
        assert!(decode(&[0.; 15]).is_none());
        for bad in [
            [-1., 100., 0.5, 500.],
            [3., f32::NAN, 0.5, 500.],
            [1., 400., 2., 500.],
            [0., 80., 0.2, 20_001.],
        ] {
            assert!(decode(&bad).is_none());
        }
        let valid = [0., 80., 0.2, 500.];
        assert_eq!(decode(&valid).unwrap().len(), 1);
        assert!(decode(&valid.repeat(9)).is_none());
        assert!(decode(&[]).unwrap().is_empty());
    }

    #[test]
    fn voice_keeps_phase_changes_pitch_and_fades_without_a_new_packet() {
        let mut bank = Bank::default();
        let mut layer = Layer {
            wave: 1,
            hz: 85.,
            level: 0.25,
            cutoff: 1_000.,
        };
        bank.set(&[layer]);
        let mut out = [[0.; 2]; 480];
        assert!(bank.mix(&mut out));
        let phase = bank.0[0].phase;
        assert!(phase > 0.8 && out.iter().any(|v| v[0].abs() > 0.02));
        layer.hz = 320.;
        bank.set(&[layer]);
        assert_eq!(bank.0[0].phase, phase);
        for _ in 0..20 {
            out.fill([0.; 2]);
            assert!(bank.mix(&mut out));
        }
        assert!((bank.0[0].hz - 320.).abs() < 1.);
        bank.set(&[]);
        for _ in 0..12 {
            bank.mix(&mut out);
        }
        out.fill([0.; 2]);
        assert!(!bank.mix(&mut out));
        assert_eq!(out, [[0.; 2]; 480]);
    }

    #[test]
    fn filtered_noise_and_tone_mix_stays_bounded() {
        let mut bank = Bank::default();
        let noise = Layer {
            wave: 3,
            hz: 1300.,
            level: 0.6,
            cutoff: 10_000.,
        };
        bank.set(&[noise]);
        let mut out = [[0.; 2]; 480];
        bank.mix(&mut out);
        assert!(out.iter().any(|f| f[0].abs() > 0.01));
        bank.set(
            &[Layer {
                wave: 2,
                level: 1.,
                ..noise
            }; 8],
        );
        bank.mix(&mut out);
        assert!(out.iter().all(|[a, b]| a == b && a.abs() <= 1.));
    }
}
