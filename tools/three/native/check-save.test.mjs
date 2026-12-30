// Run from the repository root with the desktop QuickJS host. No GPU needed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { bundleGame } from './game-bundle.mjs';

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

test('world checkpoint on disk resumes in transit and again after receipt like one continuous run', async (t) => {
  // Run the public example verbatim. The test only exposes its read-only inspector.
  const dir = await setup(t);
  const docs = await readFile(
    new URL('../../../packages/engine/WORLD-SAVE.md', import.meta.url),
    'utf8',
  );
  const source = docs.split('```ts')[1].split('```')[0];
  const file = join(dir, 'workshop.ts');
  await writeFile(
    file,
    source +
      `
    Object.defineProperty(game.scene.userData, 'trial', {
      get: () => game.snapshot().components.line
    });
  `,
  );
  const { bundle } = await bundleGame(file, {
    before: [join(import.meta.dirname, 'save-probe.js')],
  });
  const host = resolve(process.env.CARGO_TARGET_DIR || 'target', 'release/tide-agent');
  const launch = async (root, input) => {
    await writeFile(join(root, 'bundle.js'), bundle);
    const request = { headless: true, checkSave: true, input };
    await writeFile(join(root, 'request.json'), JSON.stringify(request));
    const probe = spawnSync(host, [root], {
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, TIDE_SAVE_DIR: join(root, 'saves') },
    });
    assert.equal(probe.status, 0, probe.stderr);
    const state = JSON.parse(await readFile(join(root, 'result.json'), 'utf8'));
    const slot = 'slot-' + Buffer.from('workshop').toString('hex') + '.json';
    const bytes = await readFile(join(root, 'saves', slot));
    assert.equal(state.io[0].op, 'read');
    assert.equal(state.io[0].tick, 0);
    assert.equal(state.io.at(-1).op, 'write');
    assert.equal(state.io.at(-1).tick, state.tick);
    const { tick, arrival, bench } = state.final;
    t.diagnostic(
      JSON.stringify({
        pid: probe.pid,
        bytes: bytes.length,
        start: state.initial.tick,
        tick,
        arrival,
        bench,
      }),
    );
    return { ...state, bytes };
  };
  const wait = (ticks) => ({ keys: '', ticks });
  const save = { keys: 'K', ticks: 1 };
  const blocked = [wait(319), save];
  const opened = [{ keys: 'B', ticks: 1 }, wait(278), save];
  const coast = [wait(499), save];
  const a = await launch(dir, blocked);
  assert.equal(a.io[0].hit, false);
  assert.equal(a.final.tick, 320);
  assert.equal(a.final.closed, true);
  assert.equal(a.final.rack, 1);
  assert.equal(a.final.bench, 0);
  assert.equal(a.final.arrival, null);
  const b = await launch(dir, opened);
  assert.equal(b.io[0].hit, true);
  assert.deepEqual(b.initial, a.final);
  assert.equal(b.final.tick, 600);
  assert.equal(b.final.closed, false);
  assert.equal(b.final.bench, 2);
  assert.ok(b.final.arrival > 320 && b.final.arrival <= 600);
  const c = await launch(dir, coast);
  assert.equal(c.io[0].hit, true);
  assert.deepEqual(c.initial, b.final);
  assert.equal(c.final.tick, 1100);
  assert.equal(c.final.bench, 2);
  assert.equal(c.final.arrival, b.final.arrival);
  const control = await launch(await setup(t), [...blocked, ...opened, ...coast]);
  assert.equal(control.io[0].hit, false);
  assert.deepEqual(c.final, control.final);
  assert.deepEqual(c.bytes, control.bytes);
});
