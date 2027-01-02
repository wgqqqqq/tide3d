// Run from the repository root. No cloud credentials or uploads.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { auditTrace, plans, trend, validatePlayer } from './harbor/windows-lab.mjs';
import { levels, trial } from './harbor/mission.mjs';

const source = 'tools/three/reference/harbor/windows-lab';
const entry = 'examples/tide-harbor/main.ts';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
const [mode, ...args] = process.argv.slice(2);

async function pack(output, monitor, ...inputs) {
  const labels = inputs.map(x => x.split('=')[0]);
  const players = labels.map(x => x.split('@')[0]);
  const policies = labels.some(x => x.includes('@')) ? Object.fromEntries(
    labels.filter(x => x.includes('@')).map(x => x.split('@'))) : undefined;
  const manifest = { version: policies ? 2 : 1, players, policies, plans: plans(players, policies), files: {} };
  const zip = resolve(output);
  assert.match(zip, /\.zip$/i);
  await mkdir(dirname(zip), { recursive: true });
  const folder = await mkdtemp(join(dirname(zip), 'lab-'));
  try {
    const save = (file, data) => writeFile(join(folder, file), data);
    const pm = await readFile(join(monitor, 'PresentMon.exe'));
    // Intel PresentMon 2.6.1 x64 console, running alongside native ARM64 players.
    assert.equal(sha(pm), '809c339627136cb618b1c702a330045614d90bed42a9a4c74f0d817d8142845a');
    await save('PresentMon.exe', pm);
    await copyFile(join(monitor, 'PresentMon-LICENSE.txt'), join(folder, 'PresentMon-LICENSE.txt'));
    const hashes = new Set();
    for (const [i, player] of players.entries()) {
      const policy = Object.hasOwn(policies ?? {}, player) ? policies[player] : undefined;
      const label = player + (policy ? '@' + policy : '');
      assert.ok(inputs[i].startsWith(label + '=') && !/^(con|prn|aux|nul|lpt\d|com\d|assets)$/.test(player));
      const exe = await readFile(inputs[i].slice(label.length + 1));
      validatePlayer(exe);
      if (policy) assert.ok(exe.includes('TIDE_ADRENO_RESIZE'), 'Missing resize policies');
      const id = sha(exe) + '/' + (policy ?? 'ready');
      assert.ok(!hashes.has(id), 'Repeated executable and policy');
      hashes.add(id);
      await mkdir(join(folder, player));
      await save(join(player, 'tide-view.exe'), exe);
    }
    const { bundleGame } = await import('../native/game-bundle.mjs');
    const { stageAssetPack } = await import('../native/asset-pack.mjs');
    const { build } = await import('../../agent/host.mjs');
    const { bundle, license } = await bundleGame(entry);
    const credits = await readFile(join(dirname(entry), 'CREDITS.md'), 'utf8');
    await save('THREE-LICENSE.txt', license + '\n\n' + credits);
    await save('game.js', bundle);
    const assets = await stageAssetPack(entry, folder);
    assert.equal(assets.manifest.entries.length, 5);
    const config = { ...trial(false), levelTicks: levels };
    const tail = await readFile(join(source, 'mission.js'), 'utf8');
    await save('mission.js', 'globalThis.__tideConfig=' + JSON.stringify(config) + ';\n' +
      (await build(entry)).bundle.toString('utf8') + '\n' + tail);
    for (const name of ['go.cmd', 'run.ps1', 'measure.ps1', 'window.cs']) {
      const text = await readFile(join(source, name), 'utf8');
      assert.match(text, /^[\x00-\x7f]+$/); // Windows PowerShell 5.1, no locale dependence.
      await save(name, text.replace(/\r?\n/g, '\r\n'));
    }
    for (const name of await readdir(folder, { recursive: true, withFileTypes: true })) {
      if (!name.isFile()) continue;
      const path = join(name.parentPath, name.name);
      manifest.files[path.slice(folder.length + 1).replaceAll('\\', '/')] = sha(await readFile(path));
    }
    await save('manifest.json', JSON.stringify(manifest, null, 2));
    // Always build an empty archive so a previous candidate cannot leak in.
    const temp = folder + '.zip';
    try {
      if (process.platform === 'win32')
        execFileSync('tar.exe', ['-a', '-cf', temp, ...Object.keys(manifest.files), 'manifest.json'], { cwd: folder });
      else execFileSync('zip', ['-q', '-X', temp, ...Object.keys(manifest.files), 'manifest.json'], { cwd: folder });
      await copyFile(temp, zip);
      await copyFile(join(folder, 'manifest.json'), zip + '.json');
      console.log(zip, sha(await readFile(zip)), players);
    } finally { await rm(temp, { force: true }); }
  } finally { await rm(folder, { recursive: true, force: true }); }
}

// Only read paths derived from the validated plan. A copied summary without
// the underlying recordings is not sufficient to produce a trend.
async function checkFiles({ dir, summary }, history) {
  for (const [i, r] of summary.results.entries()) {
    const name = String(i + 1).padStart(2, '0') + '-' + r.job.player;
    assert.equal(r.name, name);
    const folder = join(dir, name);
    assert.deepEqual(await json(join(folder, 'result.json')), r);
    if (r.job.policy) {
      const log = await readFile(join(folder, 'adapter.txt'), 'utf8');
      assert.ok(log.split(/\r?\n/).includes('Adreno resize policy: ' + r.job.policy));
      if (r.job.at.length) {
        const applied = [...log.matchAll(/Adreno maximize applied: (\d+x\d+) after (\d+\.\d+) ms/g)];
        assert.equal(applied.length, r.job.at.length / 2);
        assert.ok(applied.every(hit => hit[1] === summary.extent));
        assert.deepEqual(applied.map(hit => Number(hit[2])), r.maximizeMs);
      }
    }
    if (r.job.kind === 'timed') {
      const interior = auditTrace(await readFile(join(folder, 'present.csv'), 'utf8'), r);
      if (r.job.at.length) {
        const row = history.find(x => x.run === summary.tag && x.job === name);
        row.maximizedInterior = interior;
        if (r.job.policy) row.maximizeAppliedMs = r.maximizeMs;
      }
    } else if (r.job.kind === 'picture') {
      const names = await readdir(folder);
      for (const [phase, sample] of r.samples.entries()) {
        const prefix = 'client-' + (phase + 1) + '-';
        const images = names.filter(n => n.startsWith(prefix) && n.endsWith('.jpg'));
        assert.equal(images.length, sample.count, 'Incomplete capture');
        assert.ok(images.includes(prefix + String(sample.filledMs).padStart(6, '0') + '.jpg'));
      }
    }
    if (r.job.frames === 1600) {
      const frame = await json(join(folder, 'step-1600.json'));
      const pixels = await readFile(join(folder, 'step-1600.rgba'));
      assert.equal(pixels.length, 1280 * 720 * 4);
      assert.equal(sha(pixels).toUpperCase(), r.rgba);
      assert.equal(r.rgba, summary.rgba);
      assert.ok(frame.surface && frame.offscreenFrames === 0 && frame.state.done);
      assert.equal(frame.state.result, 'won');
      assert.equal(frame.state.violations, 0);
      assert.equal(frame.state.agents, 10000);
      assert.equal(frame.state.order.arrivedTick, 1505);
      assert.equal(frame.state.order.destinationStock, 64);
    }
  }
}

if (mode === 'local' && !args.length) {
  const start = performance.now();
  function run(bin, ...flags) {
    execFileSync(bin, flags, { stdio: 'inherit', env: { ...process.env, RUSTUP_TOOLCHAIN: 'stable' } });
  }
  run('cargo', 'test', '--locked', '-p', 'tide3d-js', '--bin', 'tide-view');
  run(process.execPath, '--test', 'tools/three/reference/harbor-windows.test.mjs');
  run(process.execPath, 'tools/three/reference/beta4-harbor-desktop.mjs', 'logic');
  run(process.execPath, 'tools/three/reference/beta4-harbor-desktop.mjs', 'render');
  console.log('Local seconds', ((performance.now() - start) / 1000).toFixed(2));
} else if (mode === 'pack' && args.length >= 4) {
  await pack(...args);
} else if (mode === 'report' && args.length) {
  const seen = new Set();
  const runs = [];
  for (const dir of args) {
    const manifest = await json(join(dir, 'manifest.json'));
    const summary = await json(join(dir, 'summary.json'));
    assert.ok(!seen.has(summary.tag), 'Duplicate run');
    seen.add(summary.tag);
    runs.push({ dir, manifest, summary });
  }
  const history = trend(runs);
  for (const run of runs) await checkFiles(run, history);
  console.log(JSON.stringify(history, null, 2));
} else {
  throw Error('Expected local | pack OUT.zip MONITOR_DIR base=EXE next=EXE [other=EXE ...] | report RUN_DIR ...');
}
