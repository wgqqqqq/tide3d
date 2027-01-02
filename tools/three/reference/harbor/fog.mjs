// Render the same scripted camera twice. A detailed city can still pass the
// image diversity test when the entire packed depth channel is broken.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { run } from '../../../agent/host.mjs';
import { bundleGame } from '../../native/game-bundle.mjs';
import { pixelDifference, sameState } from './audit.mjs';
import { trial } from './mission.mjs';

export async function checkFog({ host, entry, bundle, assetDir, out }) {
  const path = resolve('examples/tide-harbor/dusk.ts');
  const source = await readFile(path, 'utf8');
  const density = /\bdensity:\s*0\.0022\b/g;
  assert.equal(source.match(density)?.length, 1, 'Expected one harbor mist setting');
  const clear = await bundleGame(entry, {
    before: ['tools/agent/seed.js'],
    after: ['tools/agent/driver.js'],
    plugins: [
      {
        name: 'clear-air-control',
        setup(api) {
          api.onLoad({ filter: /dusk\.ts$/ }, (args) => {
            if (args.path === path)
              return { loader: 'ts', contents: source.replace(density, 'density: 0') };
          });
        },
      },
    ],
  });
  const shot = async (input, label) => {
    const { profile, samples, diagnostics } = await run({
      ...trial(false),
      host,
      assetDir,
      bundle: input,
      headless: false,
      ticks: 820,
      frames: 1,
      stepsPerFrame: 20,
      levelTicks: [820],
      sampleFrames: [1],
    });
    assert.deepEqual(diagnostics, []);
    assert.equal(profile.frames, 1);
    assert.equal(profile.checkpoints[0].tick, 820);
    assert.equal(samples.length, 1);
    await writeFile(join(out, 'fog-' + label + '.png'), samples[0]);
    return { profile, image: samples[0] };
  };
  const a = await shot(bundle, 'on');
  const b = await shot(clear.bundle, 'off');
  assert.equal(a.profile.adapter, b.profile.adapter);
  assert.equal(a.profile.backend, b.profile.backend);
  sameState(
    a.profile.checkpoints[0].state.components.harbor,
    b.profile.checkpoints[0].state.components.harbor,
  );
  const diff = pixelDifference(a.image, b.image);
  assert.ok(diff.mae > 4 && diff.above16 > 0.1, 'Missing volumetric mist ' + JSON.stringify(diff));
  return diff;
}
