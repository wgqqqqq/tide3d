// Read the two existing simulator screenshots without rescaling or recoloring.
// Supply the y coordinate of the NSH viewport in screenshot pixels.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { launch } from '../../../compare/browser.mjs';
const top = Number(process.argv[2]);
assert(Number.isInteger(top) && top >= 0, 'Pass the viewport top in physical pixels');
const count = process.argv.includes('--count')
  ? Number(process.argv[process.argv.indexOf('--count') + 1])
  : 100;
const dir = resolve(
  process.env.CITY_RESULTS || (count > 100 ? 'target/city/scale/' + count : 'target/city/results'),
  'ios-simulator',
);
const paths = process.argv.includes('--paths');
const against = process.argv.includes('--against')
  ? process.argv[process.argv.indexOf('--against') + 1]
  : null;
if (against !== null)
  assert(typeof against === 'string' && /^[a-z0-9]+$/.test(against) && against !== 'gpu');
const modes = against ? ['gpu', against] : paths ? ['direct', 'driven'] : ['gpu', 'three'];
const results = JSON.parse(readFileSync(join(dir, 'compare.json')));
const [gpu, three] = modes.map((key) => results[key]);
assert(gpu && three, 'Use compare.mjs --variants to capture Direct and GPU paths');
assert.deepEqual(gpu.states, three.states);
const browser = await launch();
try {
  const page = await browser.newPage();
  const errors = [];
  for (const { capture, width, height } of gpu.states) {
    const frames = modes.map((mode) =>
      readFileSync(join(dir, mode + '-' + capture + '.png')).toString('base64'),
    );
    const result = await page.evaluate(
      async ({ top, width, height, frames }) => {
        const arrays = [];
        for (const data of frames) {
          const image = new Image();
          image.src = 'data:image/png;base64,' + data;
          await image.decode();
          if (image.width !== width || image.height < top + height)
            throw Error('Unexpected screenshot dimensions');
          const c = document.createElement('canvas');
          c.width = width;
          c.height = height;
          const ctx = c.getContext('2d');
          ctx.drawImage(image, 0, -top);
          arrays.push(ctx.getImageData(0, 0, width, height).data);
        }
        let total = 0,
          bad = 0;
        const [a, b] = arrays;
        for (let i = 0; i < a.length; i += 4) {
          let peak = 0;
          for (let j = i; j < i + 3; j++) {
            const delta = Math.abs(a[j] - b[j]);
            total += delta;
            peak = Math.max(peak, delta);
          }
          if (peak > 16) bad++;
        }
        return { rgbMAE: total / (width * height * 3), fractionOver16: bad / (width * height) };
      },
      { top, width, height, frames },
    );
    errors.push({ capture, width, height, top, ...result });
  }
  console.table(errors);
  writeFileSync(
    join(dir, against ? 'vs-' + against + '.json' : paths ? 'paths.json' : 'pixels.json'),
    JSON.stringify(errors, null, 2) + '\n',
  );
  if (process.argv.includes('--exact'))
    assert(
      errors.every((e) => e.rgbMAE === 0),
      'pixel values differ',
    );
} finally {
  await browser.close();
}
