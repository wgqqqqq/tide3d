// RFC v1 section 6. Use the public CLI implementation, real hosts, and a temporary
// faulty copy. Never modify the working example or patch an archived bundle.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execute } from './cli.mjs';
import { difference } from '../compare/frame-metrics.mjs';
import { launch } from '../compare/browser.mjs';

const root = 'examples/alpha-1',
  entry = join(root, 'main.ts');
await mkdir('target/agent', { recursive: true });
const out = await mkdtemp('target/agent/verification-');
const fixed = await readFile(entry, 'utf8');
const fault = fixed.replace('roughness: 0.32,', 'roughness: 1.4,');
assert.notEqual(fault, fixed, 'Update the fault injection when editing the water material');
await writeFile(join(out, 'broken.ts'), fault);
await copyFile(join(root, 'island.ts'), join(out, 'island.ts'));
await copyFile(join(root, 'replay.json'), join(out, 'replay.json'));

async function invoke(name, args, expected = 0) {
  const { report, status } = await execute([...args, '--json']);
  await writeFile(join(out, name + '.json'), JSON.stringify(report, null, 2) + '\n');
  assert.equal(status, expected, name + ' ' + JSON.stringify(report.error ?? report.diagnostics));
  if (report.png) await copyFile(report.png, join(out, name + '.png'));
  console.error(name, report.runId ?? report.error.code);
  return report;
}
const scenario = ['--input', join(root, 'replay.json'), '--seed', '42', '--ticks', '180'];
const versions = [];
for (const bad of [true, false]) {
  const stage = bad ? 'before' : 'after';
  const code = bad ? 2 : 0;
  const mode = bad ? ['--diagnostic'] : [];
  const logic = await invoke(
    stage + '-logic',
    ['simulate', '--headless', '--entry', bad ? join(out, 'broken.ts') : entry, ...scenario],
    code,
  );
  const from = ['--run', logic.runId];
  assert.equal(logic.profile.backend, null);
  assert.equal(logic.profile.simulationBridge.calls, 181);
  const materials = await invoke(stage + '-materials', [
    'inspect',
    'materials',
    ...from,
    '--tick',
    '0',
  ]);
  const lagoon = materials.materials.find((m) => m.name === 'lagoon');
  assert.equal(lagoon.roughness, bad ? 1.4 : 0.32);
  const scene = logic.final.scene;
  const find = (name) => scene.find((o) => o.name === name);
  if (bad) {
    const [issue] = logic.diagnostics;
    assert.equal(issue.code, 'MAT_RANGE');
    assert.equal(issue.tick, 0);
    assert.equal(issue.objectId, find('sea').id);
    assert.equal(issue.materialId, lagoon.id);
    assert.equal(issue.evidence.property, 'roughness');
    assert(issue.suggestion);
    const strict = await invoke('before-strict', ['simulate', ...from, '--host', 'macos'], 1);
    assert.match(strict.error.message, /MAT_RANGE/);
  } else {
    assert.deepEqual(logic.diagnostics, []);
    assert.notEqual(logic.buildId, versions[0].buildId);
    assert.notEqual(logic.runId, versions[0].runId);
    assert.equal(logic.engineId, versions[0].engineId);
    assert.deepEqual(logic.events, versions[0].events);
    const jump = await invoke('jump', ['inspect', 'scene', ...from, '--tick', '48']);
    assert.equal(jump.source, 'replay');
    assert(jump.scene.find((o) => o.name === 'player').worldPosition[1] > 1.3);
    assert.equal(jump.hud.gems, 1);
  }
  const hero = find('player');
  assert.deepEqual(
    logic.events.filter((e) => e.type === 'sensorEnter').map((e) => e.tick),
    [20, 59, 98],
  );
  assert(
    logic.events.some((e) => e.type === 'collision' && e.b === find('pier').id && e.tick === 70),
  );
  assert(
    logic.events.some((e) => e.type === 'collision' && e.b === find('east').id && e.tick === 139),
  );
  assert.equal(logic.final.hud.gems, 3);
  for (const [i, x] of [4.75, 0.5, 0.8].entries())
    assert(Math.abs(hero.worldPosition[i] - x) < 1e-5);
  for (let i = 1; i <= 3; i++) assert.equal(find('sunstone-' + i).visible, false);
  for (const host of ['macos', 'web']) {
    const args = [...from, '--host', host, ...mode];
    const frame = await invoke(stage + '-' + host, ['simulate', ...args], code);
    const timed = await invoke(
      stage + '-' + host + '-profile',
      ['profile', ...args, '--frames', '180'],
      code,
    );
    for (const run of [frame, timed]) {
      assert.equal(run.buildId, logic.buildId);
      assert.equal(run.engineId, logic.engineId);
      assert.deepEqual(run.events, logic.events);
      assert.deepEqual(run.diagnostics, logic.diagnostics);
      assert.deepEqual(run.final.hud, logic.final.hud);
      assert.deepEqual(
        run.final.scene.find((o) => o.name === 'player'),
        hero,
      );
    }
    assert.equal(timed.profile.steppedFrames, 180);
    assert.equal(timed.profile.lastFrame.geometryBytes, 0);
    assert.equal(timed.profile.lastFrame.textureBytes, 0);
    assert(timed.profile.firstFrame.geometryBytes > 0);
    assert(timed.profile.firstFrame.textureBytes > 0);
    if (!bad)
      for (const tick of [0, 48]) {
        await invoke('tick-' + tick + '-' + host, [
          'screenshot',
          ...args,
          '--tick',
          String(tick),
          '--camera',
          'player',
        ]);
      }
  }
  versions.push(logic);
}

// Decode both PNG encodings through the same browser before comparing RGB.
const browser = await launch();
const metrics = {};
try {
  const page = await browser.newPage();
  async function pixels(name) {
    const data = await readFile(join(out, name + '.png'));
    const raw = await page.evaluate(
      async (url) => {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const bytes = ctx.getImageData(0, 0, image.width, image.height).data;
        let binary = '';
        for (let i = 0; i < bytes.length; i += 16384)
          binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
        return btoa(binary);
      },
      'data:image/png;base64,' + data.toString('base64'),
    );
    const bytes = Buffer.from(raw, 'base64');
    assert.equal(bytes.length, 640 * 400 * 4);
    return bytes;
  }
  const frames = {};
  for (const scene of ['before', 'after', 'tick-0', 'tick-48']) {
    const a = await pixels(scene + '-macos'),
      b = await pixels(scene + '-web');
    metrics[scene] = difference(a, b);
    assert(metrics[scene].mae < 2, 'Cross-host RGB drift: ' + scene);
    frames[scene] = a;
  }
  metrics.repair = difference(frames.before, frames.after);
  assert(metrics.repair.changed > 0, 'The preview and fixed image should differ');
  function hud(frame) {
    return Buffer.concat(
      Array.from({ length: 34 }, (_, i) =>
        frame.subarray(((14 + i) * 640 + 14) * 4, ((14 + i) * 640 + 104) * 4),
      ),
    );
  }
  metrics.hud = difference(hud(frames['tick-0']), hud(frames.after));
  assert(metrics.hud.changed > 10, 'HUD did not update');
  assert(difference(frames['tick-0'], frames.after).changed > 500, 'Missing gameplay changes');
} finally {
  await browser.close();
}
const summary = {
  version: 1,
  ok: true,
  engineId: versions[0].engineId,
  runs: versions.map(({ runId, buildId }) => ({ runId, buildId })),
  metrics,
};
await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({ ...summary, out }));
