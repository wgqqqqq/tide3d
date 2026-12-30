// Run from the repository root with the desktop QuickJS host. No GPU needed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

function entry(load = 'game.load()') {
  return `
    import { Game, audio } from '@tide3d/engine';
    import { Scene, PerspectiveCamera } from '@tide3d/three';
    const scene = new Scene();
    const game = new Game({ systems: [audio], scene, camera: new PerspectiveCamera(), saveKey: '灯塔',
      keys: { KeyD: 'right', KeyP: 'save' } });
    const state = scene.userData.trial = ${load} ?? { x: 0, uses: 0, presses: 0 };
    game.input.on('right', () => state.presses++);
    game.input.on('interact', () => { state.uses++; game.audio.play('pickup'); });
    game.onTick(() => {
      if (game.input.held('right')) state.x++;
      if (game.input.held('save')) game.save(state);
    });
    game.start();
  `;
}

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'save-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

async function check(
  t,
  { source = entry(), input = 'D:2,-:2,D:1,DEP:1', fields = 'x,uses,presses', code } = {},
) {
  const dir = await setup(t);
  const game = join(dir, 'main.ts');
  await writeFile(game, source);
  // A user's real save location must neither be read nor modified.
  const slot = 'slot-' + Buffer.from('灯塔').toString('hex') + '.json';
  await writeFile(join(dir, slot), 'leave intact');
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, 'check-save.mjs'), game, '--input', input, '--fields', fields],
    { encoding: 'utf8', env: { ...process.env, TMPDIR: dir, TIDE_SAVE_DIR: dir } },
  );
  assert.equal(result.status, code ? 1 : 0, result.stderr + result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, !code);
  assert.equal(report.error?.code, code, result.stdout);
  assert.equal(await readFile(join(dir, slot), 'utf8'), 'leave intact');
  assert.deepEqual((await readdir(dir)).sort(), ['main.ts', slot]);
  return report;
}

test('QuickJS saves on a keyboard edge and a fresh process restores before tick one', async (t) => {
  const result = await check(t);
  assert.equal(result.runtime, 'QuickJS');
  assert.equal(result.headless, true);
  assert.notEqual(result.save.pid, result.reload.pid);
  assert.equal(result.save.tick, 6);
  assert.equal(result.reload.tick, 0);
  assert.deepEqual(result.initial, { x: 0, uses: 0, presses: 0 });
  assert.deepEqual(result.saved, { x: 4, uses: 1, presses: 2 });
  assert.deepEqual(result.restored, result.saved);
  assert.deepEqual(result.differences, []);
  assert.equal(result.slot.key, '灯塔');
  assert.ok(result.slot.bytes > 0);
  assert.equal(result.save.io[0].hit, false);
  assert.equal(result.reload.io[0].hit, true);
});

test('wait for initialization registered on renderer.ready just after start', async (t) => {
  const source = `
    import { Game, audio } from '@tide3d/engine';
    import { Scene, PerspectiveCamera } from '@tide3d/three';
    const scene = new Scene();
    const game = new Game({ systems: [audio], scene, camera: new PerspectiveCamera(), saveKey: '灯塔',
      keys: { KeyP: 'save' } });
    game.start();
    game.renderer.ready.then(() => {
      const state = scene.userData.trial = game.load() ?? { x: 0 };
      game.onTick(() => {
        state.x++;
        if (game.input.held('save')) game.save(state);
      });
    });
  `;
  const result = await check(t, { source, input: 'P:1', fields: 'x' });
  assert.deepEqual(result.initial, { x: 0 });
  assert.deepEqual(result.saved, { x: 1 });
  assert.deepEqual(result.restored, result.saved);
});

test('detect a ready callback that overwrites restored state before the first tick', async (t) => {
  const source = entry() + 'game.renderer.ready.then(() => { state.x = 0; });';
  const result = await check(t, { source, code: 'RESTORE_MISMATCH' });
  assert.deepEqual(result.differences, ['x']);
  assert.equal(result.saved.x, 4);
  assert.equal(result.restored.x, 0);
});

test('reject a missing or stale save', async (t) => {
  for (const input of ['D:5', 'DP:1,D:4']) await check(t, { input, code: 'NO_SAVE' });
});

test('distinguish no read, ignored read, missing observation and unchanged state', async (t) => {
  await check(t, { source: entry('undefined'), code: 'NO_LOAD' });
  const wrong = await check(t, {
    source: entry('(game.load(), undefined)'),
    code: 'RESTORE_MISMATCH',
  });
  assert.deepEqual(wrong.differences, ['x', 'uses', 'presses']);
  await check(t, { fields: 'x,missing', code: 'MISSING_FIELD' });
  await check(t, { input: 'P:1', code: 'UNCHANGED' });
});

test('headless requests without explicit opt-in have no storage or GPU', async (t) => {
  const dir = await setup(t);
  await writeFile(join(dir, 'request.json'), JSON.stringify({ headless: true }));
  await writeFile(
    join(dir, 'bundle.js'),
    'globalThis.__tideReplayProbe = !!(globalThis.__tideStorage || __native.render);',
  );
  const host = resolve(process.env.CARGO_TARGET_DIR || 'target', 'release/tide-agent');
  const result = spawnSync(host, [dir], {
    encoding: 'utf8',
    env: { ...process.env, TIDE_SAVE_DIR: dir },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(join(dir, 'result.json'), 'utf8'), 'false');
});
