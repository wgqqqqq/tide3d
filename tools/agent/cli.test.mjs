import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { execute } from './cli.mjs';
import { hash } from './archive.mjs';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXv8AAAAASUVORK5CYII=',
  'base64',
);
const input = {
  version: 1,
  events: [
    { tick: 1, action: 'right', pressed: true },
    { tick: 1, action: 'right', pressed: false },
    { tick: 5, action: 'jump', pressed: true },
  ],
};

// Real host coverage lives in verify.mjs. Force the CLI tests to work offline,
// even when there is no JS build toolchain, browser, Rust compiler or GPU.
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'tide-agent-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const path = join(root, 'replay.json');
  await writeFile(path, JSON.stringify(input));
  const calls = [];
  const runtime = {
    engineId: () => 'test-revision',
    build(entry) {
      const bundle = Buffer.from(entry);
      return { bundle, buildId: hash(bundle) };
    },
    run(request) {
      calls.push(request);
      const snapshot = (tick) => ({
        tick,
        scene: [{ x: tick }],
        materials: [{ id: 9 }],
        hud: { score: tick },
        components: { sonar: { stage: tick } },
        campaigns: { hero: { coins: tick } },
        parties: { guards: { status: 'active' } },
        zones: { gate: tick === 0 },
      });
      return {
        snapshots: [snapshot(0), snapshot(request.ticks)],
        events: request.events,
        diagnostics: [],
        profile: {
          frames: request.headless ? 0 : Math.max(request.frames, 1),
          gpuMs: null,
          cpuMs: { samples: Array(request.frames).fill(1) },
          queueMs: { samples: Array(request.frames).fill(2) },
        },
        png: request.capture ? png : null,
      };
    },
  };
  const run = (...args) => execute([...args, '--json'], { root, runtime });
  return {
    root,
    runtime,
    calls,
    path,
    run,
    file: (id, file) => join(root, 'target', 'agent', 'runs', id, file),
  };
}

test('one machine-readable failure with the correct process exit status', () => {
  const cli = fileURLToPath(new URL('cli.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'simulate', '--ticks', '-1', '--json'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout.trim().split('\n').length, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.version, 1);
  assert.equal(report.ok, false);
  assert.equal(report.error.code, 'TIDE_ARGUMENTS');
  assert.equal(report.diagnostics[0].severity, 'error');
});

test('invalid commands, options and replay edges stop before host execution', async (t) => {
  const { run, calls, path } = await fixture(t);
  for (const command of [
    'inspect users --run id',
    'screenshot --camera other --run id',
    'screenshot',
    'simulate --host web --headless',
    'simulate --host ios',
    'simulate --tick 2',
    'simulate --seed 4294967296',
    'simulate --ticks 3.1',
    'simulate --ticks 1 --ticks 2',
    'simulate --run id --input other',
    'profile --headless',
    'profile --frames 0',
  ]) {
    assert.equal((await run(...command.split(' '))).report.error.code, 'TIDE_ARGUMENTS', command);
  }
  for (const text of [
    '{',
    '{"version":2,"events":[]}',
    '{"events":[]}',
    '{"version":1,"events":[null]}',
    JSON.stringify({ version: 1, events: [...input.events].reverse() }),
    ...[{ tick: 0 }, { action: ' ' }, { pressed: 'yes' }, { unknown: true }].map((change) =>
      JSON.stringify({ version: 1, events: [{ ...input.events[0], ...change }] }),
    ),
  ]) {
    await writeFile(path, text);
    assert.equal((await run('simulate', '--input', path)).report.error.code, 'TIDE_INPUT');
  }
  assert.equal(calls.length, 0);
});

test('archives input and exact code, replays only the requested prefix, reads endpoints without a host', async (t) => {
  const { run, path, runtime, file, calls } = await fixture(t);
  const { report, status } = await run(
    'simulate',
    '--input',
    path,
    '--ticks',
    '4',
    '--headless',
    '--seed',
    '0',
  );
  assert.equal(status, 0);
  const id = report.runId;
  assert.match(id, /^run-[0-9a-f]{64}$/);
  assert.equal(report.seed, 0);
  assert.equal(report.ignoredInputEvents, 1);
  assert.equal(report.png, null);
  assert.equal(calls[0].capture, false);
  assert.equal(calls[0].headless, true);
  assert.deepEqual(calls[0].events, input.events.slice(0, 2));
  assert.deepEqual(JSON.parse(await readFile(file(id, 'run.json'))).input, input);
  await rm(path);
  runtime.build = () => assert.fail('must not rebuild');
  const start = (await run('inspect', 'scene', '--run', id, '--tick', '0')).report;
  assert.deepEqual(start.scene, [{ x: 0 }]);
  assert.deepEqual(start.events, []);
  assert.deepEqual(start.zones, { gate: true });
  assert.equal(start.parties.guards.status, 'active');
  const end = (await run('inspect', 'materials', '--run', id)).report;
  assert.equal(end.tick, 4);
  assert.deepEqual(end.materials, [{ id: 9 }]);
  assert.equal(end.campaigns, undefined);
  assert.equal(calls.length, 1);
  assert.equal((await run('inspect', 'scene', '--run', id, '--tick', '5')).status, 1);
  const mid = (await run('inspect', 'scene', '--run', id, '--tick', '1')).report;
  assert.equal(mid.source, 'replay');
  assert.deepEqual(mid.scene, [{ x: 1 }]);
  assert.equal(mid.campaigns.hero.coins, 1);
  assert.equal(mid.components.sonar.stage, 1);
  assert.equal(mid.materials, undefined);
  assert.deepEqual(mid.events, input.events.slice(0, 2));
  assert.deepEqual(calls.at(-1).bundle, calls[0].bundle);
  assert.equal(calls.at(-1).headless, true);
  const again = (await run('simulate', '--run', id, '--host', 'web')).report;
  assert.notEqual(again.runId, id);
  assert.equal(again.parentRunId, id);
  assert.equal(again.buildId, report.buildId);
  assert.equal(again.host, 'web');
  assert.equal(again.headless, false);
  assert.deepEqual(await readFile(again.png), png);
});

test('tick zero, screenshot and profiling have distinct rendering semantics', async (t) => {
  const { run, path, calls } = await fixture(t);
  const { report } = await run('simulate', '--ticks', '0', '--input', path, '--headless');
  assert.equal(report.final.tick, 0);
  assert.deepEqual(calls[0].events, []);
  const shot = (await run('screenshot', '--run', report.runId, '--tick', '0', '--camera', 'player'))
    .report;
  assert.equal(calls.at(-1).capture, true);
  assert.equal(calls.at(-1).headless, false);
  assert.deepEqual(await readFile(shot.png), png);
  assert.equal(shot.layers, '3d+hud');
  const profile = (await run('profile', '--run', report.runId, '--frames', '7')).report;
  assert.equal(profile.parentRunId, report.runId);
  assert.equal(profile.profile.frames, 7);
  assert.equal(profile.profile.gpuMs, null);
  assert.equal(profile.png, null);
  assert.equal(calls.at(-1).capture, false);
  assert.equal(calls.at(-1).headless, false);
});

test('diagnostic runs keep evidence and remain inspectable', async (t) => {
  const { run, runtime, calls } = await fixture(t);
  const normal = runtime.run;
  const issue = { severity: 'error', tick: 2, code: 'MAT_RANGE', entityId: 9 };
  runtime.run = (request) => ({ ...normal(request), diagnostics: [issue] });
  const broken = await run('simulate', '--diagnostic');
  assert.equal(broken.status, 2);
  assert.equal(broken.report.ok, false);
  assert.equal(broken.report.diagnostic, true);
  assert.equal(calls.at(-1).diagnostic, true);
  assert.deepEqual(await readFile(broken.report.png), png);
  const inspect = await run('inspect', 'materials', '--run', broken.report.runId);
  assert.equal(inspect.status, 0);
  assert.deepEqual(inspect.report.diagnostics, [issue]);
  assert.deepEqual(
    (await run('inspect', 'scene', '--run', broken.report.runId, '--tick', '0')).report.diagnostics,
    [],
  );
  await run('screenshot', '--run', broken.report.runId);
  assert.equal(calls.at(-1).diagnostic, false);
  await run('profile', '--run', broken.report.runId, '--diagnostic');
  assert.equal(calls.at(-1).diagnostic, true);
});

test('a stale engine, edited archive or symlink cannot supply code for a replay', async (t) => {
  const { run, calls, runtime, file } = await fixture(t);
  const id = (await run('simulate')).report.runId;
  runtime.engineId = () => 'new-revision';
  assert.equal((await run('screenshot', '--run', id)).report.error.code, 'TIDE_ENGINE_CHANGED');
  assert.equal((await run('inspect', 'scene', '--run', id)).status, 0);
  for (const invalid of ['../run', id + '/other', id.slice(0, -1)]) {
    assert.equal((await run('simulate', '--run', invalid)).report.error.code, 'TIDE_ARCHIVE');
  }
  runtime.engineId = () => 'test-revision';
  for (const name of ['bundle.js', 'run.json', 'final.png']) {
    const path = file(id, name);
    const bytes = await readFile(path);
    await writeFile(path, 'changed');
    assert.equal((await run('simulate', '--run', id)).report.error.code, 'TIDE_ARCHIVE');
    await writeFile(path, bytes);
  }
  const bundle = file(id, 'bundle.js');
  await rename(bundle, bundle + '.old');
  await symlink(bundle + '.old', bundle);
  assert.equal((await run('simulate', '--run', id)).report.error.code, 'TIDE_ARCHIVE');
  assert.equal(calls.length, 1);
});

test('rejected builds, truncated snapshots or PNGs cannot report a stale success', async (t) => {
  const { run, runtime } = await fixture(t);
  const normal = runtime.run;
  const id = (await run('simulate')).report.runId;
  runtime.run = (req) => ({
    ...normal(req),
    profile: { frames: req.frames, cpuMs: { samples: [] } },
  });
  assert.equal((await run('profile', '--run', id)).report.error.code, 'TIDE_HOST');
  for (const corrupt of [{ snapshots: [] }, { png: png.subarray(0, 30) }, { profile: null }]) {
    runtime.run = (req) => ({ ...normal(req), ...corrupt });
    const failed = await run('screenshot', '--run', id);
    assert.equal(failed.status, 1);
    assert.equal(failed.report.error.code, 'TIDE_HOST');
    assert.equal(failed.report.png, undefined);
  }
  runtime.build = () => ({ bundle: Buffer.from('changed'), buildId: 'stale' });
  assert.equal((await run('simulate')).report.error.code, 'TIDE_BUILD');
});

test('a host revision change during execution invalidates the result', async (t) => {
  const { run, runtime } = await fixture(t);
  let revision = 0;
  runtime.engineId = () => 'revision-' + revision++;
  assert.equal((await run('simulate')).report.error.code, 'TIDE_ENGINE_CHANGED');
});
