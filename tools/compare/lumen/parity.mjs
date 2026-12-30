// Additional camera samples outside the timed runs. Render both revisions
// with exactly one copy of the scene script and a shared WebGL reference.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { launch } from '../browser.mjs';
import { frameDiff } from '../../three/reference/capture-run.mjs';
import { native, web, stills } from './hosts.mjs';

const [folder, previousBinary, previousSDK, previous] = process.argv.slice(2);
assert(previousBinary && previousSDK, 'parity.mjs out previous-offscreen-throughput previous-sdk');
const out = resolve(folder);
mkdirSync(out, { recursive: true });
const width = 1920,
  height = 1080;
const browser = await launch(),
  rows = [];
try {
  const page = await browser.newPage();
  for (const chapter of [2, 0, 1, 3]) {
    // The close-up at zero and a reverse view put different fragments in
    // front of the background and behind the dispersive glass.
    for (const time of [0, stills[chapter], 6.7]) {
      const capture = async (host, prior = false) => {
        const shot = join(
          out,
          [host, chapter, time, prior ? 'before' : 'after'].join('-') + '.png',
        );
        const job = await (host === 'native' ? native : web)({
          host,
          browser,
          width,
          height,
          out,
          chapter,
          shot,
          time,
          warmup: 3,
          ...(prior ? { binary: previousBinary, sdk: previousSDK, previous } : {}),
        });
        await job.close();
        return shot;
      };
      const original = await capture('three');
      for (const host of ['web', 'native']) {
        const a = await capture(host, true),
          b = await capture(host);
        const compare = (x, y) => frameDiff(page, x, y, width, height);
        const before = await compare(original, a),
          after = await compare(original, b),
          delta = await compare(a, b);
        console.log(chapter, time, host, before.mae, after.mae, delta.changedPixels);
        rows.push({ chapter, time, host, before, after, delta });
        writeFileSync(join(out, 'parity.json'), JSON.stringify({ width, height, rows }, null, 2));
      }
    }
  }
} finally {
  await browser.close();
}
