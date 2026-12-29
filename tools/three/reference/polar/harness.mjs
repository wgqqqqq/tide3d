// Run at the repo root. A published game is built without the observer.
import {
  mkdirSync,
  readFileSync as read,
  writeFileSync as write,
  rmSync,
  mkdtempSync,
  existsSync,
  copyFileSync as copy,
} from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { bundleGame } from '../../native/game-bundle.mjs';
import { captureWeb, native } from '../capture-run.mjs';

const source = import.meta.dirname;
export const out = resolve(process.env.POLAR_OUT || 'target/polar');
const pureHTML =
  '<!doctype html><html lang="zh-CN"><meta charset=utf-8><meta name="viewport" content="width=device-width,initial-scale=1"><title>极夜温室 · three.js</title><style>html,body{margin:0;background:#061320;overflow:hidden}canvas{display:block}</style><body><script src="./game.js"></script></body></html>';
export const html = (pure) =>
  pure
    ? pureHTML
    : read('tools/three/native/game.html', 'utf8').replace(
        '<title>Tide3D</title>',
        '<title>极夜温室 · Tide3D</title>',
      );
export function main(pure, version) {
  const author = pure ? 'vanilla' : 'engine';
  if (process.env.POLAR_AUTHORS)
    return resolve(process.env.POLAR_AUTHORS, version, author, 'main.ts');
  return version === 'v1'
    ? join(source, 'v1', author, 'main.ts')
    : resolve(pure ? join(source, 'vanilla/main.ts') : 'examples/polar-greenhouse/main.ts');
}
export async function build(pure, version, sequence, realTime = false) {
  const entry = main(pure, version);
  const plug = {
    name: 'polar-replay',
    setup(api) {
      api.onLoad({ filter: /[/\\]main\.ts$/ }, ({ path }) => {
        if (path !== entry) return;
        const args = pure ? 'step,draw' : 'step:()=>game.step(),draw:()=>game.render()';
        return {
          contents:
            read(path, 'utf8').replace('polar-garden-07-v1', 'polar-garden-07-v2') +
            (realTime
              ? '\n;(' + sequence + ')(scene,' + pure + ');'
              : '\nimport { replay as observePolar } from ' +
                JSON.stringify(join(source, 'probe.mjs')) +
                ';\nobservePolar({scene,camera,renderer,' +
                args +
                '},' +
                sequence +
                ');'),
          loader: 'ts',
          resolveDir: dirname(path),
        };
      });
    },
  };
  return bundleGame(entry, { reference: pure, standalone: pure, plugins: sequence ? [plug] : [] });
}
export async function publish(pure, version, folder) {
  const { bundle, license, buildId } = await build(pure, version);
  mkdirSync(folder, { recursive: true });
  write(join(folder, 'game.js'), bundle);
  write(join(folder, 'THREE-LICENSE.txt'), license);
  write(join(folder, 'index.html'), html(pure));
  if (!pure)
    for (const name of ['backend.js', 'backend_bg.wasm'])
      copy('target/tide3d-three/' + name, join(folder, name));
  return buildId;
}

export function webkit(dir, bundle, store) {
  const path = join(dir, 'index.html');
  write(
    path,
    pureHTML.replace(
      '<body>',
      '<body><script>window.onerror=m=>window.__fault=String(m);window.onunhandledrejection=e=>window.__fault=String(e.reason)</script>',
    ),
  );
  write(join(dir, 'game.js'), bundle);
  execFileSync(resolve(process.env.POLAR_WEBKIT || join(out, 'Polar-WebKit')), [path, dir, store], {
    encoding: 'utf8',
    timeout: 220000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const states = {};
  // Never pick up screenshots left by a prior attempt. One clean folder per part.
  for (const tag of JSON.parse(read(join(dir, 'expected.json')))) {
    assert.ok(existsSync(join(dir, tag + '.png')), tag + ' not captured');
    const frame = read(join(dir, tag + '.png'));
    assert.equal(frame.readUInt32BE(16), 1280);
    assert.equal(frame.readUInt32BE(20), 800);
    states[tag] = JSON.parse(read(join(dir, tag + '.json')));
  }
  return { backend: 'WKWebView / WebGL2', states };
}

export async function run(host, version, suite, segments) {
  const pure = ['three', 'webkit'].includes(host);
  const base = join(out, version, host, suite);
  mkdirSync(base, { recursive: true });
  for (const file of ['result.json', 'checks.json']) rmSync(join(base, file), { force: true });
  const profile = mkdtempSync(join(base, 'profile-')),
    store = randomUUID();
  const proof = { host, version, suite, parts: [] };
  try {
    for (const [part, sequence, from = version] of segments) {
      const commands = sequence(pure);
      const labels = commands.flatMap(([, , name]) => (name ? [name] : []));
      assert.equal(labels.length, new Set(labels).size);
      assert.ok(commands.at(-1)[2] && labels.every((x) => /^[a-z0-9-]+$/.test(x)));
      const dir = join(base, part);
      mkdirSync(dir, { recursive: true });
      for (const tag of labels)
        for (const ext of ['json', 'png', 'rgba'])
          rmSync(join(dir, tag + '.' + ext), { force: true });
      const script = '(' + sequence.toString() + ')(' + pure + ')';
      const { bundle, buildId } = await build(pure, from, script);
      const playable = (await build(pure, from)).buildId;
      const cold = labels[0] === 'reload';
      write(join(dir, 'expected.json'), JSON.stringify(labels));
      const output =
        host === 'metal'
          ? native(dir, bundle, profile, cold)
          : host === 'webkit'
            ? webkit(dir, bundle, store)
            : await captureWeb(dir, bundle, pure, profile, html(pure));
      assert.deepEqual(Object.keys(output.states), labels);
      for (const [name, state] of Object.entries(output.states)) {
        assert.ok(state.trial && Number.isFinite(state.trial.tick), name);
        console.log(host, suite, part, name, JSON.stringify(state.trial));
      }
      proof.parts.push({ part, from, playable, buildId, ...output });
      write(join(base, 'result.json'), JSON.stringify(proof, null, 2) + '\n');
    }
    return proof;
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
