// Run from the repository root. See examples/dusk-gallery/README.md.
import { bundleGame } from '../native/game-bundle.mjs';
import { launch } from '../../compare/browser.mjs';
import { native, captureWeb, width, height, frameDiff } from './capture-run.mjs';
import {
  mkdirSync,
  readFileSync as read,
  writeFileSync as write,
  mkdtempSync,
  rmSync,
  copyFileSync,
  existsSync,
} from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import assert from 'node:assert/strict';
const v1 = process.env.DUSK_V1_DIR;
const migrate = process.env.DUSK_UPGRADE === '1';
if (migrate) assert.ok(v1, 'Set DUSK_V1_DIR to the two frozen entries for save migration');
const root = resolve(
  process.env.DUSK_OUT ||
    (migrate ? 'target/dusk-upgrade' : v1 ? 'target/dusk-first' : 'target/dusk'),
);
const html =
  '<!doctype html><meta charset=utf-8><title>Dusk Gallery · three.js r188</title><style>body{margin:0;background:#090d12;display:grid;height:100dvh;place-items:center}canvas{display:block}</style><body><script type=module src="./game.js"></script>';
const entry = (pure, first = v1) =>
  first
    ? resolve(v1, pure ? 'vanilla' : 'engine', 'main.ts')
    : pure
      ? 'tools/three/reference/dusk-vanilla/main.ts'
      : 'examples/dusk-gallery/main.ts';
// The independent author's control is the only cost baseline. The matched
// renderer swap isolates image differences without changing the art direction.
const hosts = ['three', 'web', 'macos', ...(!v1 ? ['matched'] : [])];
function build(pure, replay, matched = false, first = v1) {
  const probe = {
    name: 'dusk-trial',
    setup(api) {
      api.onLoad({ filter: /[/\\]main\.ts$/ }, ({ path }) => ({
        contents:
          'import {measure} from ' +
          JSON.stringify(resolve('tools/three/reference/dusk-probe.mjs')) +
          ';\n' +
          read(path, 'utf8').replace('dusk.solarium.1', 'dusk.solarium.v2') +
          '\nmeasure({renderer,scene,camera,' +
          (pure ? 'step,draw' : 'step:()=>game.step(),draw:()=>game.render()') +
          '});',
        loader: 'ts',
        resolveDir: dirname(path),
      }));
    },
  };
  return bundleGame(entry(pure, first), {
    reference: pure || matched,
    standalone: pure,
    plugins: replay ? [probe] : [],
  });
}
function verify(states) {
  function check(tag, z, picked, charged, open, won, night = false) {
    const { trial, eye } = states[tag];
    assert.ok(Math.abs(trial.z - z) < 0.001, tag + ': ' + JSON.stringify(trial));
    assert.deepEqual(
      trial,
      {
        x: 0,
        z: trial.z,
        picked,
        ...(!v1 || (migrate && (tag === 'reload' || tag === 'reset')) ? { charged } : {}),
        open,
        won,
        night,
      },
      tag,
    );
    assert.deepEqual(eye, [0, 1.65, trial.z]);
  }
  check('hero', 6, false, false, false, false);
  check('blocked', -8.2, false, false, false, false);
  check('picked', 1.04, true, false, false, false);
  if (!v1) {
    check('sealed', -7.84, true, false, false, false);
    check('day', -4, true, false, false, false);
    check('night', -4, true, false, false, false, true);
    check('charged', -4, true, true, false, false, true);
  }
  check('open', v1 ? -7.84 : -8.08, true, true, true, false);
  check('win', v1 ? -13.28 : -13.52, true, true, true, true);
  check('reload', 6, true, true, true, true);
  check('reset', 6, false, false, false, false);
}
const save = (path, data) => write(path, JSON.stringify(data, null, 2) + '\n');
async function run(host) {
  const pure = host === 'three',
    dir = join(root, host);
  mkdirSync(dir, { recursive: true });
  const profile = mkdtempSync(join(dir, 'profile-'));
  try {
    const { bundle, buildId } = await build(pure, true, host === 'matched');
    const start = (cold, script = bundle) =>
      host === 'macos'
        ? native(dir, script, profile, cold)
        : captureWeb(
            dir,
            script,
            pure || host === 'matched',
            profile,
            pure ? html : read('tools/three/native/game.html', 'utf8'),
          );
    const result = await start(false);
    console.log(host, result.backend, result.states.win?.trial);
    assert.ok(result.states.win?.trial.won, 'Did not clear the level');
    // Preserve only the host save directory across processes, never inject a save.
    const upgrade = migrate ? await build(pure, true, false, false) : null;
    const restart = await start(true, upgrade?.bundle);
    assert.ok(restart.states.reload, 'Save did not survive restart');
    Object.assign(result.states, restart.states);
    verify(result.states);
    const times = result.states.blocked.times.slice().sort((a, b) => a - b);
    assert.equal(times.length, 120);
    assert.ok(times.every((ms) => ms > 0));
    const num = (x) => Number(x.toFixed(2));
    const fps = num((1000 * times.length) / times.reduce((x, y) => x + y, 0)),
      p50 = num(times[59]),
      p95 = num(times[113]);
    console.log(host, { fps, p50, p95 });
    save(join(dir, 'summary.json'), {
      ...result,
      buildId,
      restartBuildId: upgrade?.buildId ?? buildId,
      fps,
      p50,
      p95,
    });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
async function gallery() {
  assert.ok(!v1, 'Build the gallery from the current revision with matched captures');
  const out = resolve(process.env.SHOWCASE_GALLERY || join(root, 'gallery'));
  const count = (pure) =>
    read(entry(pure), 'utf8')
      .split('\n')
      .filter((s) => s.trim()).length;
  const data = { width, height, lines: { three: count(true), engine: count(false) }, hosts: {} };
  for (const host of hosts) {
    const record = JSON.parse(read(join(root, host, 'summary.json'), 'utf8'));
    verify(record.states);
    data.hosts[host] = record;
    const dir = join(out, 'frames/dusk', host);
    mkdirSync(dir, { recursive: true });
    for (const tag of Object.keys(record.states))
      copyFileSync(join(root, host, tag + '.png'), join(dir, tag + '.png'));
  }
  assert.equal(data.hosts.web.buildId, data.hosts.macos.buildId);
  const browser = await launch();
  try {
    const page = await browser.newPage();
    for (const name of ['web', 'macos']) {
      const h = data.hosts[name];
      h.views = {};
      for (const tag of Object.keys(h.states)) {
        const shot = (k) => join(root, k, tag + '.png');
        const diff = (k) => frameDiff(page, shot(name), shot(k));
        h.views[tag] = {
          vsMatched: await diff('matched'),
          ...(name === 'macos' ? { vsWeb: await diff('web') } : {}),
        };
      }
    }
  } finally {
    await browser.close();
  }
  save(join(out, 'dusk.json'), data);
  const dir = join(out, 'vanilla');
  mkdirSync(dir, { recursive: true });
  const { bundle, license } = await build(true, false);
  write(join(dir, 'index.html'), html);
  write(join(dir, 'game.js'), bundle);
  write(join(dir, 'THREE-LICENSE.txt'), license);
  const app = join(out, 'dusk-gallery');
  mkdirSync(app, { recursive: true });
  write(join(app, 'game.js'), (await build(false, false)).bundle);
  copyFileSync('tools/three/native/game.html', join(app, 'index.html'));
  for (const file of ['THREE-LICENSE.txt', 'backend.js', 'backend_bg.wasm'])
    copyFileSync(join('target/tide3d-three', file), join(app, file));
  const gallery = read('tools/three/reference/dusk.html', 'utf8');
  write(
    join(out, 'index.html'),
    existsSync(join(out, 'port.html'))
      ? gallery
      : gallery.replace(/<a href="port\.html">[^<]+<\/a>/, ''),
  );
}
const target = process.argv[2] || 'all';
if (target === 'gallery') await gallery();
else {
  assert.ok(target === 'all' || hosts.includes(target));
  for (const host of hosts) if (target === 'all' || target === host) await run(host);
}
