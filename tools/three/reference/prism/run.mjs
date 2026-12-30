// Window regression for the frozen author submissions. No state writes.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { build, types, visit } from './harness.mjs';
import assert from 'node:assert/strict';

const out = resolve(process.env.PRISM_OUT || 'target/prism');
const entry = (author, version) => join(import.meta.dirname, version, author, 'main.ts');
const up = 'ArrowUp',
  down = 'ArrowDown',
  left = 'ArrowLeft',
  right = 'ArrowRight',
  press = 'Space';
const open = [
  [4, '', 'hero'],
  [55, up, 'wall'],
  [12, right, 'slide'],
  [12, left],
  [32, down],
  [75, left],
  [90, up, 'west'],
  [1, press],
  [3, '', 'lit'],
  [1, press],
  [2, '', 'duplicate'],
  [1, 'KeyP', 'save'],
];
const east = [
  [1, '', 'reload'],
  [150, right],
  [1, press],
  [3, '', 'both'],
];
const end = [
  [1, 'KeyR'],
  [3, '', 'reset'],
  [2701, '', 'timeout'],
  [1, 'KeyR'],
  [3, '', 'again'],
];
const routes = {
  first: ['v1', open],
  clean: [
    'v1',
    [
      [1, '', 'hero'],
      [144, right, 'boundary'],
    ],
  ],
  clean2: [
    'v2',
    [
      [1, '', 'hero'],
      [144, right, 'boundary'],
    ],
  ],
  finish: ['v1', [...east, [75, left, 'won'], ...end]],
  upgrade: [
    'v2',
    [
      ...east,
      [75, left, 'locked'],
      [75, right],
      [69, down],
      [75, left, 'south'],
      [1, press],
      [3, '', 'active'],
      [1, 'KeyP', 'saved2'],
    ],
  ],
  resume: ['v2', [[1, '', 'reload'], [75, right], [69, up], [75, left, 'won'], ...end]],
};
const check = (rows, part, save) => {
  const s = Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.trial]));
  const near = (a, b, e = 0.18) => Math.abs(a - b) <= e;
  const checks = {};
  if (part === 'clean' || part === 'clean2') {
    checks.clear =
      near(s.hero.x, 0) &&
      near(s.hero.z, 3) &&
      !s.hero.west &&
      !s.hero.east &&
      near(s.hero.remaining, 45, 0.05) &&
      s.hero.phase === 'play' &&
      (part === 'clean' || s.hero.calibrated === false);
    checks.boundary = near(s.boundary.x, 6.65, 0.03) && near(s.boundary.z, 3);
  } else if (part === 'first') {
    checks.spawn = near(s.hero.x, 0) && near(s.hero.z, 3) && s.hero.phase === 'play';
    checks.solid = near(s.wall.z, 0.85, 0.12) && near(s.wall.x, 0);
    checks.slide = near(s.slide.x, 0.8) && near(s.slide.z, 0.85, 0.12);
    checks.arrival = near(s.west.x, -5) && near(s.west.z, -3) && !s.west.west;
    checks.trigger = s.lit.west === true && s.lit.east === false;
    checks.noRepeat =
      s.duplicate.west === true && !s.duplicate.east && s.duplicate.phase === 'play';
    checks.save = s.save.west === true && !s.save.east && s.save.remaining < 42;
  } else {
    const r = s.reload;
    checks.position = near(r.x, save.x, 0.08) && near(r.z, save.z, 0.08);
    checks.resume =
      near(r.remaining, save.remaining, 0.09) &&
      r.west === save.west &&
      r.east === save.east &&
      r.phase === 'play';
    if (part !== 'resume')
      checks.both = s.both.east === true && s.both.west === true && s.both.phase === 'play';
    if (part === 'upgrade') {
      checks.legacy = r.calibrated === false;
      checks.locked =
        near(s.locked.x, 0) &&
        near(s.locked.z, -3) &&
        s.locked.phase === 'play' &&
        s.locked.calibrated === false;
      checks.socket = near(s.south.x, 0) && near(s.south.z, 1.6) && s.south.calibrated === false;
      checks.charge =
        s.active.calibrated === true && s.saved2.calibrated === true && s.saved2.phase === 'play';
    } else {
      if (part === 'resume') checks.restoreSocket = r.calibrated === true;
      checks.win =
        s.won.phase === 'won' && s.won.west && s.won.east && Math.hypot(s.won.x, s.won.z + 3) < 1.1;
      const fresh = (q) =>
        q.phase === 'play' &&
        near(q.remaining, 45, 0.14) &&
        near(q.x, 0) &&
        near(q.z, 3) &&
        !q.west &&
        !q.east &&
        (part !== 'resume' || q.calibrated === false);
      checks.reset = fresh(s.reset);
      checks.timeout = s.timeout.phase === 'lost' && s.timeout.remaining <= 0.05;
      checks.again = fresh(s.again);
    }
  }
  return checks;
};
async function run(mode, suite) {
  const author = ['adapter', 'three', 'canvas', 'port', 'port-web'].includes(mode)
    ? 'three'
    : 'tide';
  const parts =
    suite === 'initial' ? ['first', 'finish', 'clean'] : ['first', 'upgrade', 'resume', 'clean2'];
  const folder = join(out, suite, mode);
  mkdirSync(folder, { recursive: true });
  const profile = mkdtempSync(join(folder, 'profile-'));
  const result = { mode, suite, parts: [] };
  let save;
  try {
    for (const part of parts) {
      const [version, commands] = routes[part];
      const file =
        mode === 'port'
          ? join(import.meta.dirname, version + '-port.js')
          : mode === 'canvas'
            ? join(import.meta.dirname, version + '-host.js')
            : entry(author, version);
      const dir = join(folder, part);
      rmSync(dir, { recursive: true, force: true });
      const { states, backend, buildId, playable, offscreenFramesDuringRun } = await visit(
        file,
        ['canvas', 'port'].includes(mode) ? 'adapter' : mode,
        dir,
        profile,
        commands,
      );
      const checks = check(states, part, save);
      const view = Object.values(states);
      checks.renderer = view.every(
        (x) =>
          x.backend ===
          ({ three: 'r188 WebGPU', 'tide-web': 'Tide WebGPU', 'port-web': 'Tide WebGPU' }[mode] ??
            'Metal'),
      );
      checks.extent = view.every((x) => x.width === 1280 && x.height === 800);
      result.parts.push({
        part,
        version,
        backend,
        buildId,
        playable,
        offscreenFramesDuringRun,
        checks,
        states,
      });
      const failed = Object.keys(checks).filter((k) => !checks[k]);
      console.log(mode, suite, part, view.length, 'frames', JSON.stringify(failed));
      if (failed.length) process.exitCode = 1;
      save = (states.save ?? states.saved2)?.trial;
    }
  } catch (e) {
    result.error = String(e).slice(0, 1600);
    console.error(mode, suite, result.error);
    process.exitCode = 1;
  } finally {
    rmSync(profile, { recursive: true, force: true });
    writeFileSync(join(folder, 'report.json'), JSON.stringify(result, null, 2) + '\n');
  }
}
async function direct(version) {
  const app = entry('three', version);
  const { bundle, buildId } = await build(app, 'three');
  const folder = join(out, 'direct', version);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'raw.js');
  writeFileSync(file, bundle);
  const r = spawnSync('target/release/tide-view', [file], {
    encoding: 'utf8',
    timeout: 15000,
    env: {
      ...process.env,
      TIDE_FRAME_LIMIT: '6',
      TIDE_VIEW_SIZE: '1280x800',
      TIDE_SAVE_DIR: folder,
    },
  });
  const note = {
    buildId,
    status: r.status,
    signal: r.signal,
    stderr: r.stderr.replaceAll(folder, '<trial>').slice(-1200),
  };
  console.log(note);
  writeFileSync(join(folder, 'status.json'), JSON.stringify(note, null, 2));
}
const [arg = 'all', list = 'three,tide-web,tide-mac,port,port-web'] = process.argv.slice(2);
assert.ok(['initial', 'change', 'all'].includes(arg));
const modes = list.split(',');
for (const mode of modes)
  assert.ok(
    ['three', 'adapter', 'canvas', 'port', 'port-web', 'tide-web', 'tide-mac'].includes(mode),
  );
for (const suite of arg === 'all' ? ['initial', 'change'] : [arg]) {
  const version = suite === 'initial' ? 'v1' : 'v2';
  for (const author of ['three', 'tide']) types(entry(author, version), author === 'three');
  if (modes.includes('adapter')) await direct(version);
  for (const mode of modes) await run(mode, suite);
}
