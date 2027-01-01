import type { GameAudio } from '@tide3d/engine';

// Short mono foley, synthesized once per game and decoded by the SDK.
// The metal bell uses inharmonic modes with independent decay times.
const tau = 2 * Math.PI;
const sine = (cycles: number) => Math.sin(tau * cycles);
const cues = {
  barrier(t: number) {
    const pulse = t % 0.31;
    const phase = pulse * (385 + 310 * pulse);
    return (
      Math.min(1, pulse * 90, (0.31 - pulse) * 21) *
      (0.54 * sine(phase) + 0.18 * sine(2.01 * phase))
    );
  },
  repel(t: number, noise: number) {
    const hit = Math.max(0, t - 0.064);
    return (
      noise * (0.22 * Math.sin(Math.min(1, t * 8) * Math.PI) + 0.24 * Math.exp(-48 * hit)) +
      (0.57 * sine(45 * hit + 6 * (1 - Math.exp(-30 * hit))) + 0.12 * sine(1524 * hit)) *
        Math.exp(-14 * hit)
    );
  },
  bell(t: number, noise: number) {
    return (
      0.45 * sine(607 * t) * Math.exp(-3.2 * t) +
      0.26 * sine(963 * t) * Math.exp(-5 * t) +
      0.16 * sine(1812 * t) * Math.exp(-8 * t) +
      0.12 * noise * Math.exp(-124 * t)
    );
  },
  ignition(t: number, noise: number) {
    const glow = Math.min(1, t * 4) * Math.exp(-1.9 * t);
    const phase = 252 * t + 27 * Math.exp(-7.6 * t);
    return (
      noise * (0.28 * Math.exp(-8 * t) + 0.1 * glow) +
      glow * (0.72 * sine(phase) + 0.31 * sine(phase * 2.02) + 0.23 * sine(phase * 4.03))
    );
  },
};
type Cue = keyof typeof cues;
const lengths = { barrier: 0.62, repel: 0.38, bell: 1.25, ignition: 1.6 };

export function effect(name: Cue) {
  const rate = 16000;
  const n = Math.round(lengths[name] * rate);
  const bytes = new Uint8Array(44 + n * 2);
  const w = new DataView(bytes.buffer);
  w.setUint32(0, 0x52494646); // RIFF
  w.setUint32(4, bytes.length - 8, true);
  w.setUint32(8, 0x57415645); // WAVE
  w.setUint32(12, 0x666d7420); // fmt
  w.setUint32(16, 16, true);
  w.setUint16(20, 1, true);
  w.setUint16(22, 1, true);
  w.setUint32(24, rate, true);
  w.setUint32(28, rate * 2, true);
  w.setUint16(32, 2, true);
  w.setUint16(34, 16, true);
  w.setUint32(36, 0x64617461); // data
  w.setUint32(40, n * 2, true);
  let seed = 17;
  const sample = cues[name];
  for (let i = 0; i < n; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const fade = Math.min(1, i / 40, (n - i - 1) / 320);
    w.setInt16(
      44 + i * 2,
      Math.round(30000 * fade * sample(i / rate, seed / 2147483648 - 1)),
      true,
    );
  }
  return bytes;
}

export function loadSounds(audio: GameAudio) {
  for (const cue of Object.keys(cues) as Cue[]) audio.load(cue, effect(cue), { volume: 0.38 });
}

export function watchSounds(audio: GameAudio) {
  const counts = { barrier: 0, repel: 0, bell: 0, ignition: 0 };
  let queued = 0;
  return {
    emit(name: Cue) {
      counts[name]++;
      if (audio.play(name)) queued++;
    },
    inspect: () => ({ counts: { ...counts }, queued }),
  };
}
