// QuickJS offscreen host input check, separate from the deterministic replay.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { run } from '../../agent/host.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const out = process.argv[2] || 'target/r51/harbor';
const { bundle, buildId } = await bundleGame('examples/lantern-harbor/main.ts', {
  before: ['tools/three/reference/harbor-pointer-probe.js'],
});
const { id, pedestrian, views, truck, cycle } = await run({
  bundle,
  host: 'macos',
  headless: true,
});
const result = { buildId, id, pedestrian, views, truck, cycle };
assert.equal(pedestrian.selected, id);
assert.deepEqual(
  views.map((v) => v.wide),
  [false, true, false],
);
assert(views.every((v) => v.selected === id && v.slot >= 0));
assert.notEqual(views[0].slot, views[1].slot);
assert.notEqual(views[1].slot, views[2].slot);
assert.equal(truck.selected, 'truck-2');
assert.equal(cycle[96], id);
assert.deepEqual(cycle.slice(-3), ['truck-0', 'truck-1', 'truck-2']);
assert.deepEqual(
  new Set(cycle.slice(0, 97)),
  new Set(Array.from({ length: 97 }, (_, i) => 'walker-' + (i + 1))),
);
await mkdir(out, { recursive: true });
await writeFile(join(out, 'pointer.json'), JSON.stringify(result, null, 2));
console.log({ id, pedestrian, views, truck, unique: new Set(cycle).size });
