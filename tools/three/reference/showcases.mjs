// Run from repository root after building the Web SDK and release tide-view.
import { launch } from '../../compare/browser.mjs';
import { width, height, native, captureWeb, frameDiff } from './capture-run.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import {
  readFileSync as read,
  writeFileSync as write,
  mkdirSync,
  readdirSync,
  copyFileSync,
  mkdtempSync,
  rmSync,
} from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';

const night = process.argv[2] === 'nightport';
const helios = process.argv[2] === 'helios';
const root = resolve(
  process.env.SHOWCASE_OUT ||
    (night ? 'target/nightport' : helios ? 'target/helios' : 'target/showcases'),
);
const demos = night
    ? ['nightport']
    : helios
      ? ['helios-drift']
      : ['neon-rain', 'apex-drive', 'verdant-reach'],
  hosts = ['three', 'web', 'macos'];
const [which = 'all', where = 'all'] = process.argv.slice(night || helios ? 3 : 2);
const html =
  '<!doctype html><meta charset="utf-8"><title>three.js r188</title><style>body{margin:0;background:#090d12;display:grid;height:100dvh;place-items:center}canvas{display:block}</style><body><script type=module src="./game.js"></script>';
const probe = {
  name: 'measure',
  setup(api) {
    if (night) {
      api.onLoad({ filter: /nightport[/\\]main\.ts$/ }, ({ path }) => ({
        contents:
          'import {measure} from "../../tools/three/reference/nightport-probe.mjs";\n' +
          read(path, 'utf8') +
          '\nmeasure({renderer,scene,camera,game,path,cold:broken,toggleLamp,toggleWindows,cycleDepth});',
        loader: 'ts',
        resolveDir: resolve('examples/nightport'),
      }));
      return;
    }
    api.onLoad({ filter: /(?:showcase|helios-drift)[/\\]runtime\.ts$/ }, ({ path }) => {
      const source = read(path, 'utf8');
      const marker = source.indexOf('  renderer.setAnimationLoop(');
      assert.ok(marker > 0);
      return {
        contents:
          'import {measure} from "../../tools/three/reference/' +
          (helios ? 'helios' : 'showcase') +
          '-probe.mjs";\n' +
          source.slice(0, marker) +
          (helios
            ? '  measure({renderer,scene,camera,keys,update,draw,bloom});\n}'
            : '  measure({ renderer, scene, camera, mirror, keys, update, draw, setting });\n}'),
        loader: 'ts',
        resolveDir: resolve(helios ? 'examples/helios-drift' : 'examples/showcase'),
      };
    });
  },
};
const save = (path, obj) => write(path, JSON.stringify(obj, null, 2) + '\n');
const load = (path) => JSON.parse(read(path, 'utf8'));
const folder = (demo, host) => join(root, demo, host);
function shell(reference) {
  const host = read('tools/three/native/game.html', 'utf8');
  if (!reference) return host;
  // Share simulation but give the reference its own localStorage key even
  // when both interactive builds are served from the same gallery origin.
  return night
    ? host.replace('<title>Tide3D', '<title>three.js r188').replace(
        '= localStorage;',
        `= {
   getItem:k=>localStorage.getItem('reference.'+k),
   setItem:(k,v)=>localStorage.setItem('reference.'+k,v)
 };`,
      )
    : html;
}
async function gallery() {
  const out = resolve(process.env.SHOWCASE_GALLERY || join(root, 'gallery'));
  const data = load(join(root, 'report.json'));
  mkdirSync(out, { recursive: true });
  copyFileSync('tools/three/reference/showcase.html', join(out, 'index.html'));
  copyFileSync(join(root, 'report.json'), join(out, 'report.json'));
  for (const demo of demos) {
    for (const host of hosts) {
      const dir = join(out, 'frames', demo, host);
      mkdirSync(dir, { recursive: true });
      for (const tag of Object.keys(data.demos[demo].hosts[host].states)) {
        copyFileSync(join(folder(demo, host), tag + '.png'), join(dir, tag + '.png'));
      }
    }
    for (const reference of [false, true]) {
      const dir = join(out, reference ? 'reference' : '', demo);
      mkdirSync(dir, { recursive: true });
      write(join(dir, 'index.html'), shell(reference));
      write(
        join(dir, 'game.js'),
        (await bundleGame('examples/' + demo + '/main.ts', { reference })).bundle,
      );
      const files = ['THREE-LICENSE.txt'];
      if (!reference || night) files.push('backend.js', 'backend_bg.wasm');
      for (const file of files) copyFileSync(join('target/tide3d-three', file), join(dir, file));
    }
  }
  console.log(out);
}
async function voyage(host, dir, bundle) {
  const profile = night ? mkdtempSync(join(dir, 'profile-')) : undefined;
  const run = (cold) =>
    host === 'macos'
      ? native(dir, bundle, profile, cold)
      : captureWeb(dir, bundle, host === 'three', profile, shell(host === 'three'));
  try {
    const first = await run(false);
    if (night) console.log('Restarting', host, first.states.return?.harbor);
    if (!night) return first;
    const { hero, blocked, broken, motion, drive, return: back } = first.states;
    assert.ok(hero.harbor.mesh && hero.harbor.hit && !hero.harbor.broken);
    assert.ok(blocked.harbor.blocked > 0 && blocked.harbor.hit && blocked.harbor.mesh);
    assert.ok(motion.samples.some((s) => s.changing));
    assert.ok(!drive.harbor.inPort && drive.harbor.z < -40);
    assert.ok(back.harbor.inPort && back.harbor.visits > 1 && Math.abs(back.harbor.z) < 0.5);
    const second = await run(true);
    assert.equal(first.backend, second.backend);
    assert.ok(second.states.cold?.harbor.z < -12, 'No saved passage after restart');
    assert.equal(second.states.reload.harbor.visits, 1);
    for (const { harbor: h } of [
      broken,
      motion,
      drive,
      back,
      second.states.reload,
      second.states.cold,
    ]) {
      assert.ok(h.broken && !h.mesh && !h.hit);
      assert.equal(h.loaded - h.retired, h.live);
    }
    Object.assign(first.states, second.states);
    return first;
  } finally {
    if (profile) rmSync(profile, { recursive: true, force: true });
  }
}
if (which === 'gallery') await gallery();
else if (which !== 'report') {
  assert.ok(which === 'all' || demos.includes(which));
  assert.ok(where === 'all' || hosts.includes(where));
  for (const demo of demos.filter((d) => which === 'all' || which === d)) {
    const entry = 'examples/' + demo + '/main.ts';
    let tide;
    for (const host of hosts.filter((h) => where === 'all' || h === where)) {
      const dir = folder(demo, host);
      mkdirSync(dir, { recursive: true });
      console.log(new Date().toISOString(), demo, host);
      const reference = host === 'three';
      const { bundle } = await bundleGame(entry, { reference, plugins: [probe] });
      if (host === 'web') tide = bundle;
      if (host === 'macos' && tide) assert.ok(bundle.equals(tide));
      const run = await voyage(host, dir, bundle);
      const { times } = run.states.motion;
      assert.equal(times.length, 120);
      assert.ok(times.every((x) => Number.isFinite(x) && x > 0));
      assert.ok(run.states.drive);
      if (helios) {
        const { motion, vista, reset } = run.states;
        assert.ok(motion.flight.collected >= 1);
        assert.ok(vista.flight.collected >= 3 && vista.flight.retired > 0);
        assert.equal(reset.flight.z, 0);
        assert.equal(reset.flight.collected, vista.flight.collected);
        assert.equal(vista.flight.live, vista.flight.loaded - vista.flight.retired);
      }
      if (demo === 'verdant-reach') {
        assert.ok(run.states.stream.woodland.retired > 0);
        assert.equal(run.states.gate.woodland.aperture, 1);
      }
      const sorted = times.slice().sort((a, b) => a - b);
      const round = (n) => Number(n.toFixed(2));
      run.fps = round((1000 * times.length) / times.reduce((a, b) => a + b, 0));
      run.p50 = round(sorted[59]);
      run.p95 = round(sorted[113]);
      save(join(dir, 'run.json'), run);
      console.log(run.backend, run.fps, run.p95);
    }
  }
}

function countLines(file) {
  const lines = read(file, 'utf8').trimEnd().split('\n');
  return { lines: lines.length, nonblank: lines.filter((line) => line.trim()).length };
}

async function report() {
  const browser = await launch();
  const page = await browser.newPage();
  try {
    const diff = (a, b) => frameDiff(page, a, b);
    const report = {
      size: [width, height],
      warmup: 30,
      intervals: 120,
      stepHz: 60,
      shared:
        night || helios ? { lines: 0, nonblank: 0 } : countLines('examples/showcase/runtime.ts'),
      demos: {},
    };
    for (const demo of demos) {
      const src = join('examples', demo);
      const files = readdirSync(src).filter((f) => f.endsWith('.ts'));
      const lines = files
        .map((f) => countLines(join(src, f)))
        .reduce((a, b) => ({ lines: a.lines + b.lines, nonblank: a.nonblank + b.nonblank }));
      const data = (report.demos[demo] = { ...lines, hosts: {} });
      const shot = (h, t) => join(folder(demo, h), t + '.png');
      for (const host of hosts) {
        const run = (data.hosts[host] = load(join(folder(demo, host), 'run.json')));
        const { states } = run;
        run.effects = {};
        for (const effect of night
          ? ['nospot', 'nowindows', 'always', 'never', 'restored']
          : helios
            ? ['nobloom', 'restored']
            : ['nomirror', 'nohdr', 'noshadow', ...(states.bare ? ['bare'] : []), 'restored']) {
          run.effects[effect] = await diff(shot(host, 'hero'), shot(host, effect));
        }
        for (const [feature, difference] of Object.entries(run.effects)) {
          if (feature === 'restored')
            assert.ok(difference.mae < 0.05, 'Scene did not return to baseline');
          else assert.ok(difference.pixelsOver2 > 0, 'No pixel response to ' + feature);
        }
        run.views = {};
        for (const tag of [
          'hero',
          'motion',
          'drive',
          ...(helios ? ['vista', 'reset'] : []),
          ...(night
            ? [
                'blocked',
                'broken',
                'return',
                'reload',
                'cold',
                'nospot',
                'nowindows',
                'always',
                'never',
              ]
            : []),
          ...(states.gate ? ['gate'] : []),
        ]) {
          assert.ok(
            states[tag].eye.every(
              (v, i) => Math.abs(v - data.hosts.three.states[tag].eye[i]) < 1e-5,
            ),
          );
          if (helios)
            for (const key of ['collected', 'live', 'loaded', 'retired'])
              assert.equal(states[tag].flight[key], data.hosts.three.states[tag].flight[key]);
          const view = (run.views[tag] = {});
          if (host !== 'three') view.vsThree = await diff(shot(host, tag), shot('three', tag));
          if (host === 'macos') view.vsWeb = await diff(shot(host, tag), shot('web', tag));
        }
        console.log(
          demo,
          host,
          run.fps,
          run.p95,
          run.maxRendererRssMiB || run.peakRssMiB,
          Object.values(run.effects)
            .map((e) => e.pixelsOver2)
            .join('/'),
          run.views.hero.vsThree?.mae,
          run.views.drive.vsThree?.mae,
          run.views.hero.vsWeb?.mae,
        );
      }
    }
    save(join(root, 'report.json'), report);
  } finally {
    await browser.close();
  }
}
if (which === 'report' || (which === 'all' && where === 'all')) await report();
