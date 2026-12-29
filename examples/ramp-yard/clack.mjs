// Rebuild the short mechanical latch fixture with node examples/ramp-yard/clack.mjs.
import { writeFileSync } from 'node:fs';
const rate = 24000;
const bytes = Buffer.alloc(44 + rate / 2);
bytes.write('RIFF');
bytes.writeUInt32LE(bytes.length - 8, 4);
bytes.write('WAVEfmt ', 8);
bytes.writeUInt32LE(16, 16);
bytes.writeUInt16LE(1, 20);
bytes.writeUInt16LE(1, 22);
bytes.writeUInt32LE(rate, 24);
bytes.writeUInt32LE(rate * 2, 28);
bytes.writeUInt16LE(2, 32);
bytes.writeUInt16LE(16, 34);
bytes.write('data', 36);
bytes.writeUInt32LE(bytes.length - 44, 40);
let seed = 8;
for (let i = 0; i < rate / 4; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
  const t = i / rate;
  const click = (s) =>
    s < 0
      ? 0
      : (seed / 2 ** 31) * 0.29 * Math.exp(-s * 160) +
        0.21 * Math.sin(s * 3620) * Math.exp(-s * 39) +
        0.12 * Math.sin(s * 11207) * Math.exp(-s * 30);
  bytes.writeInt16LE(Math.round(32767 * (click(t) + 0.65 * click(t - 0.069))), 44 + 2 * i);
}
writeFileSync(new URL('clack.wav', import.meta.url), bytes);
