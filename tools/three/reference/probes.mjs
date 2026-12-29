// Offline linear-light downsample of the r188 sample HDRIs. Source and credits in examples/showcase.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = resolve(process.env.THREE_DIR || '../three.js');
const { HDRLoader } = await import(pathToFileURL(join(root, 'examples/jsm/loaders/HDRLoader.js')));
const T = await import(pathToFileURL(join(root, 'build/three.module.js')));
for (const [name, stem] of Object.entries({
  studio: 'ferndale_studio_04',
  forest: 'spruit_sunrise',
  night: 'pedestrian_overpass',
})) {
  const src = readFileSync(join(root, 'examples/textures/equirectangular/' + stem + '_1k.hdr'));
  const { width, height, data } = new HDRLoader()
    .setDataType(T.FloatType)
    .parse(Uint8Array.from(src).buffer);
  const w = 256,
    h = 128;
  const out = Buffer.alloc(w * h * 8);
  let peak = 0,
    avg = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let k = 0; k < 4; k++) {
        let sum = 0,
          n = 0;
        for (let j = Math.floor((y * height) / h); j < Math.floor(((y + 1) * height) / h); j++)
          for (let i = Math.floor((x * width) / w); i < Math.floor(((x + 1) * width) / w); i++) {
            sum += data[(j * width + i) * 4 + k];
            n++;
          }
        const v = k === 3 ? 1 : Math.min(65504, sum / n);
        if (k !== 3) {
          peak = Math.max(v, peak);
          avg += v / (3 * w * h);
        }
        out.writeUInt16LE(T.DataUtils.toHalfFloat(v), ((y * w + x) * 4 + k) * 2);
      }
  writeFileSync('examples/showcase/' + name + '.bin', out);
  console.log({ name, width, height, peak, avg });
}
