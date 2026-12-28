// Compare real inputs and simulated motion. The fixed view does not qualify.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
const [web, ...selected] = process.argv.slice(2);
const root = resolve(process.env.TIDE_JS_OUT || 'target/reference/ox');
const read = async (path) => JSON.parse(await readFile(path, 'utf8'));
const ref = await read(web);
const manifest = await read(join(root, 'manifest.json'));
const bundle = createHash('sha256')
  .update(await readFile(join(root, 'entry.js')))
  .digest('hex');
assert.equal(bundle, manifest.cases[0].sha256);
assert.equal(manifest.rev, ref.rev);
assert(ref.fixed && ref.unchanged && !ref.capture && !ref.errors.length && ref.state === 'racing');
assert.equal(ref.passesPerFrame, 8);
for (const p of selected.length ? selected : ['macos', 'ios', 'android']) {
  assert(['macos', 'ios', 'android'].includes(p));
  const a = await read(join(root, 'results', p, 'entry.json'));
  if (p !== 'macos') assert.equal(a.bundleSHA256, bundle);
  assert.deepEqual(
    [a.width, a.height, a.frames, a.warmup, a.cpu.length, a.completion.length],
    [640, 400, 36, 6, 30, 30],
  );
  assert(!a.debug && a.draws > 0 && a.instances > 0);
  assert.equal(a.probe.mode, ref.state);
  assert.equal(a.probe.passes, ref.passesPerFrame);
  assert(Math.abs(a.probe.displacement - ref.displacement) < 1e-5);
  const frames = await Promise.all(
    ['entry-5.rgba', 'entry.rgba'].map((f) => readFile(join(root, 'results', p, f))),
  );
  assert(frames.every((f) => f.length === a.width * a.height * 4));
  assert(!frames[0].equals(frames[1]));
  console.log(p, a.backend, a.probe.mode, a.probe.displacement, a.draws, a.instances);
}
