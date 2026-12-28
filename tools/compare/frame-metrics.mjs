import { crc32, deflateSync } from 'node:zlib';
import assert from 'node:assert/strict';
export const width = 768,
  height = 512;
const u32 = (n) => {
  const word = Buffer.alloc(4);
  word.writeUInt32BE(n);
  return word;
};
export function png(pixels, imageWidth = width, imageHeight = height) {
  return encode(pixels, imageWidth, imageHeight);
}
function encode(pixels, width, height) {
  assert.equal(pixels.length, width * height * 4);
  function chunk(tag, bytes = Buffer.alloc(0)) {
    const body = Buffer.concat([Buffer.from(tag), bytes]);
    return Buffer.concat([u32(bytes.length), body, u32(crc32(body))]);
  }
  const pitch = width * 4;
  const rows = Buffer.alloc((pitch + 1) * height);
  for (let i = 0; i < height; i++) {
    const offset = i * (pitch + 1);
    rows[offset] = 1;
    for (let j = 0; j < pitch; j++) {
      const k = i * pitch + j;
      rows[offset + 1 + j] = pixels[k] - (j >= 4 ? pixels[k - 4] : 0);
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(width), u32(height), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND'),
  ]);
}
export function difference(reference, actual) {
  assert.equal(reference.length, actual.length);
  let sum = 0,
    changed = 0,
    peak = 0,
    over16 = 0;
  for (let i = 0; i < actual.length; i += 4) {
    let max = 0;
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(reference[i + c] - actual[i + c]);
      sum += d;
      max = Math.max(max, d);
    }
    changed += max > 0;
    over16 += max > 16;
    peak = Math.max(peak, max);
  }
  return { mae: +(sum / (actual.length * 0.75)).toFixed(8), changed, peak, over16 };
}
export function summary(values) {
  assert(values.every((v) => Number.isFinite(v) && v >= 0));
  const sorted = values.toSorted((a, b) => a - b);
  const rank = (p) => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(3);
  return { p50: rank(0.5), p95: rank(0.95) };
}
