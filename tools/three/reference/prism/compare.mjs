// Check equal inputs, then compare only frames sharing an author.
import assert from 'node:assert/strict';
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../../compare/browser.mjs';

// Preserve one-code-value differences below the official board's 4-decimal resolution.
const samples = 1280 * 800 * 3;
async function delta(page, files) {
  return page.evaluate(
    async (urls) => {
      const readPixels = async (url) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        if (img.width !== 1280 || img.height !== 800) throw Error('Unexpected image size');
        const canvas = new OffscreenCanvas(1280, 800);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, 1280, 800).data;
      };
      const [a, b] = await Promise.all(urls.map(readPixels));
      let sum = 0,
        maxChannelError = 0,
        differentPixels = 0,
        pixelsOver2 = 0,
        over16 = 0;
      for (let i = 0; i < a.length; i += 4) {
        let peak = 0;
        for (let j = i; j < i + 3; j++) {
          const v = Math.abs(a[j] - b[j]);
          sum += v;
          peak = Math.max(peak, v);
        }
        if (peak) differentPixels++;
        if (peak > 2) pixelsOver2++;
        if (peak > 16) over16++;
        maxChannelError = Math.max(maxChannelError, peak);
      }
      return {
        sum,
        differentPixels,
        maxChannelError,
        pixelsOver2,
        pctOver16: +((400 * over16) / a.length).toFixed(3),
      };
    },
    files.map((file) => 'data:image/png;base64,' + read(file).toString('base64')),
  );
}

const root = resolve(process.env.PRISM_OUT || 'target/prism');
const browser = await launch();
const result = {};
try {
  const page = await browser.newPage();
  for (const [web, mac, key = web] of [
    ['three', 'port'],
    ['three', 'port-web', 'upstreamWeb'],
    ['port-web', 'port'],
    ['tide-web', 'tide-mac'],
  ]) {
    const frames = [];
    let total = 0,
      worstSum = -1,
      worst;
    const builds = {};
    const differences = [];
    for (const suite of ['initial', 'change']) {
      const load = (mode) => JSON.parse(read(join(root, suite, mode, 'report.json'), 'utf8'));
      const a = load(web);
      const b = load(mac);
      assert.ifError(a.error);
      assert.ifError(b.error);
      const names =
        suite === 'initial'
          ? ['first', 'finish', 'clean']
          : ['first', 'upgrade', 'resume', 'clean2'];
      for (const r of [a, b])
        assert.deepEqual(
          r.parts.map((p) => p.part),
          names,
        );
      for (const [i, left] of a.parts.entries()) {
        const right = b.parts[i];
        assert(
          Object.values(left.checks).every(Boolean) && Object.values(right.checks).every(Boolean),
        );
        if (mac !== 'port-web') assert.equal(right.offscreenFramesDuringRun, 0);
        assert.equal(left.version, right.version);
        const ids = { [web]: left.playable, [mac]: right.playable };
        if (web === 'tide-web') assert.equal(left.playable, right.playable);
        assert.deepEqual(builds[left.version] ?? ids, ids);
        builds[left.version] = ids;
        const { part } = left;
        assert.deepEqual(Object.keys(left.states), Object.keys(right.states));
        for (const [tag, x] of Object.entries(left.states)) {
          const y = right.states[tag];
          assert.equal(x.steps, y.steps);
          if (
            JSON.stringify(Object.entries(x.trial).sort()) !==
            JSON.stringify(Object.entries(y.trial).sort())
          )
            differences.push({ suite, part, tag, a: x.trial, b: y.trial });
          const png = (mode) => join(root, suite, mode, part, tag + '.png');
          const { sum, ...diff } = await delta(page, [png(web), png(mac)]);
          const f = { suite, part, tag, mae: +(sum / samples).toFixed(4), ...diff };
          frames.push(f);
          total += sum;
          if (sum > worstSum) {
            worstSum = sum;
            worst = f;
          }
        }
      }
    }
    const mean = total / (samples * frames.length);
    result[key] = {
      web,
      other: mac,
      builds,
      differences,
      mean: +mean.toFixed(4),
      worst,
      frames,
      exactDecodedRgbPairs: frames.filter((f) => !f.differentPixels).length,
      maxChannelError: Math.max(...frames.map((f) => f.maxChannelError)),
      meanAbsoluteRgb: mean,
    };
    if (differences.length) process.exitCode = 1;
    console.log(
      web,
      mac,
      frames.length,
      'checkpoints',
      differences.length,
      'state diffs',
      mean,
      worst,
    );
  }
  const template = read(new URL('gallery.html', import.meta.url), 'utf8');
  write(
    join(root, 'index.html'),
    template.replace('/*RESULT*/ null', () => JSON.stringify(result).replaceAll('<', '\\u003c')),
  );
  write(join(root, 'comparison.json'), JSON.stringify(result, null, 2) + '\n');
} finally {
  await browser.close();
}
