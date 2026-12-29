//! Short effects only. Downmix once at load time and share decoded PCM across voices.
use std::sync::Arc;

/// A 48 kHz mono effect, suitable for positional playback. Cloning shares PCM.
#[derive(Clone, Debug)]
pub struct SoundClip(pub(super) Arc<[f32]>);

impl SoundClip {
    pub const RATE: u32 = 48_000;
    /// Create an effect from finite, normalized mono samples at 48 kHz.
    pub fn from_mono(samples: impl Into<Arc<[f32]>>) -> Result<Self, &'static str> {
        let samples = samples.into();
        if samples.is_empty()
            || samples.len() > Self::RATE as usize * 10
            || samples.iter().any(|s| !(-1.0..=1.0).contains(s))
        {
            return Err("expected 0–10 seconds of mono PCM in [-1,1]");
        }
        Ok(Self(samples))
    }
    /// Accept a RIFF/WAVE buffer with mono or stereo PCM (8/16/24/32-bit
    /// integer, or 32-bit float), 8–96 kHz and no more than ten seconds.
    pub fn from_wav(bytes: &[u8]) -> Result<Self, &'static str> {
        if bytes.len() < 12 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
            return Err("expected a RIFF/WAVE file");
        }
        let size = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
        if size < 4 || size > bytes.len() - 8 || size > 8 * 1024 * 1024 {
            return Err("invalid or oversized RIFF length");
        }
        let mut rest = &bytes[12..size + 8];
        let (mut format, mut data) = (None, None);
        while !rest.is_empty() {
            let header = rest.get(..8).ok_or("truncated WAV chunk")?;
            let len = u32::from_le_bytes(header[4..8].try_into().unwrap()) as usize;
            rest = &rest[8..];
            let chunk = rest.get(..len).ok_or("invalid WAV chunk length")?;
            match &header[..4] {
                b"fmt " if format.is_none() => format = Some(chunk),
                b"data" if data.is_none() => data = Some(chunk),
                b"fmt " | b"data" => return Err("duplicate WAV chunk"),
                _ => {}
            }
            rest = &rest[len..];
            if len % 2 == 1 && !rest.is_empty() {
                rest = &rest[1..];
            }
        }
        let fmt = format
            .filter(|f| f.len() >= 16)
            .ok_or("missing WAV format")?;
        let pcm = data.ok_or("missing WAV data")?;
        let word = |i: usize| u16::from_le_bytes([fmt[i], fmt[i + 1]]);
        let (encoding, channels, bits) = (word(0), word(2), word(14));
        let rate = u32::from_le_bytes(fmt[4..8].try_into().unwrap());
        if !(8000..=96000).contains(&rate)
            || !(1..=2).contains(&channels)
            || !matches!((encoding, bits), (1, 8 | 16 | 24 | 32) | (3, 32))
        {
            return Err("expected 8–96 kHz mono/stereo PCM or float32 WAV");
        }
        let width = usize::from(bits / 8);
        let stride = usize::from(channels) * width;
        if usize::from(word(12)) != stride || pcm.is_empty() || !pcm.len().is_multiple_of(stride) {
            return Err("invalid PCM frame boundary");
        }
        let frames = pcm.len() / stride;
        if frames > rate as usize * 10 {
            return Err("WAV effect exceeds 10 seconds");
        }
        let decode = |s: &[u8]| -> Result<f32, &'static str> {
            Ok(match (encoding, bits) {
                (1, 8) => (s[0] as f32 - 128.) / 128.,
                (1, 16) => i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.,
                (1, 24) => i32::from_le_bytes([0, s[0], s[1], s[2]]) as f32 / 2147483648.,
                (1, 32) => i32::from_le_bytes(s.try_into().unwrap()) as f32 / 2147483648.,
                _ => {
                    let v = f32::from_le_bytes(s.try_into().unwrap());
                    if !v.is_finite() {
                        return Err("non-finite WAV sample");
                    }
                    v.clamp(-1., 1.)
                }
            })
        };
        let mut mono = Vec::with_capacity(frames);
        for frame in pcm.chunks_exact(stride) {
            let left = decode(&frame[..width])?;
            mono.push(if channels == 1 {
                left
            } else {
                (left + decode(&frame[width..])?) * 0.5
            });
        }
        if rate == Self::RATE {
            return Ok(Self(mono.into()));
        }
        let count = (frames as u64 * Self::RATE as u64).div_ceil(rate as u64) as usize;
        let resampled: Vec<_> = (0..count)
            .map(|n| {
                let t = n as f64 * rate as f64 / Self::RATE as f64;
                let i = t as usize;
                let a = mono[i];
                a + (mono[(i + 1).min(frames - 1)] - a) * t.fract() as f32
            })
            .collect();
        Ok(Self(resampled.into()))
    }
    pub fn samples(&self) -> &[f32] {
        &self.0
    }
}

#[cfg(test)]
mod tests {
    use super::SoundClip;
    use crate::gameplay::SoundMixer;
    fn stereo() -> Vec<u8> {
        let mut wav = b"RIFF\0\0\0\0WAVEJUNK\x01\0\0\0x\0fmt \x10\0\0\0\x01\0\x02\0".to_vec();
        wav.extend(24000u32.to_le_bytes());
        wav.extend(96000u32.to_le_bytes());
        wav.extend(b"\x04\0\x10\0data\x08\0\0\0");
        for n in [0i16, 0, 16384, 0] {
            wav.extend(n.to_le_bytes());
        }
        let len = (wav.len() - 8) as u32;
        wav[4..8].copy_from_slice(&len.to_le_bytes());
        wav
    }
    #[test]
    fn stereo_downmix_resample_and_pan_without_redecoding() {
        let clip = SoundClip::from_wav(&stereo()).unwrap();
        assert_eq!(clip.samples(), &[0., 0.125, 0.25, 0.25]);
        let mut mixer = SoundMixer::<()>::new(48_000, 1);
        mixer.play_clip(&clip, 1., -1.).unwrap();
        mixer.play_clip(&clip, 0.5, 1.).unwrap();
        drop(clip);
        let mut block = [[0.; 2]; 5];
        assert_eq!(mixer.mix(&mut block), 0);
        assert_eq!(block[2], [0., 0.125]);
        assert_eq!(block[4], [0., 0.]);
    }
    #[test]
    fn invalid_input_never_allocates_unbounded_buffers() {
        let mut wav = stereo();
        for i in 0..wav.len() {
            assert!(SoundClip::from_wav(&wav[..i]).is_err());
        }
        wav[16..20].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(SoundClip::from_wav(&wav).is_err());
        let mut wav = stereo();
        wav[30] = 3;
        wav[32] = 1;
        wav[44] = 32;
        wav[54..58].copy_from_slice(&f32::NAN.to_le_bytes());
        assert!(
            SoundClip::from_wav(&wav)
                .unwrap_err()
                .contains("non-finite")
        );
    }
}
