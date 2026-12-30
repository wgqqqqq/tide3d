import { attachDiagnostics, diagnosticPanel } from './diagnostics-panel.mjs';
import assert from 'node:assert/strict';
import { existsSync, readFileSync as read, writeFileSync as write, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { attachTransforms, transformPanel } from './transform-panel.mjs';
import { summarize } from './stats.mjs';
const { build } = createRequire(resolve('tools/three/native/package.json'))('esbuild');
const root = resolve(process.argv[2] || 'target/lumen-perf');
const dest = resolve(process.argv[3] || root);
mkdirSync(dest, { recursive: true });
const sdk = resolve('target/tide3d-three');
const three = resolve(process.env.THREE_DIR || '../three.js', 'build');
const src = resolve('tools/compare/lumen');
const results = JSON.parse(read(join(root, 'results.json')));
const metrics = summarize(results);
const transforms = join(root, 'transforms.json');
if (existsSync(transforms)) attachTransforms(metrics, JSON.parse(read(transforms)));
const optional = (file) => {
  const path = join(root, file);
  if (existsSync(path)) return JSON.parse(read(path));
};
const replay = optional('beacon/summary.json');
attachDiagnostics(metrics, {
  study: optional('attribution.json'),
  cadence: optional('cadence.json'),
  beacon: replay,
  repeat: optional('beacon-repeat/summary.json'),
});
const samples = results.runs.map(({ host, round, chapter, timestamp, before, paced, after }) => ({
  host,
  round,
  chapter,
  timestamp,
  before,
  paced: { energy: paced.energy, watts: paced.watts, cpuBusy: paced.cpuBusy, ms: paced.ms },
  after,
}));
write(join(dest, 'energy.json'), JSON.stringify({ meta: results.meta, samples }, null, 2));
const switches = join(root, 'switch.json');
if (existsSync(switches)) {
  const { meta, rows } = JSON.parse(read(switches));
  assert.equal(meta.rev, metrics.meta.tide, 'Lifecycle samples belong to a different revision');
  assert.equal(meta.chrome, metrics.meta.chrome);
  assert.equal(meta.width, metrics.meta.width);
  assert.equal(meta.height, metrics.meta.height);
  for (const row of metrics.rows) {
    const current = rows.find((x) => x.mode === row.host && x.chapter === row.chapter);
    assert(current && current.returns === meta.rounds * (meta.cycles - 1));
    row.visits = current;
    row.priorVisits = rows.find((x) => x.mode === row.host + '-prior' && x.chapter === row.chapter);
  }
}
write(join(dest, 'summary.json'), JSON.stringify(metrics, null, 2));
const previous = join(root, 'baseline.json');
const baseline = existsSync(previous) ? JSON.parse(read(previous)) : null;
if (baseline) {
  for (const k of ['width', 'height', 'frames', 'warm', 'revision', 'adapter']) {
    assert.deepEqual(baseline.meta[k], metrics.meta[k], 'Incompatible baseline field ' + k);
  }
  assert.deepEqual(baseline.meta.stills, metrics.meta.stills.slice(0, baseline.meta.stills.length));
  assert.equal(baseline.rows.length, baseline.meta.stills.length * 3);
}
let js = 'const report=' + JSON.stringify({ ...metrics, baseline }) + ';\n';
js += 'const bytes="' + read(join(sdk, 'backend_bg.wasm')).toString('base64') + '";\n';
for (const mode of ['web', 'three']) {
  const tide = mode === 'web';
  const result = await build({
    stdin: {
      contents: `
     import * as T from '@tide3d/three';
     import {createShowcase} from './tools/compare/lumen/workloads.js';
     ${tide ? "import init from './target/tide3d-three/backend.js';" : ''}
     export async function create(canvas){
       ${tide ? 'await init({module_or_path:Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))});' : ''}
       const renderer=new T.WebGLRenderer({canvas,antialias:false});
       renderer.setSize(1920,1080,false);
       await renderer.ready;
       return createShowcase(renderer,[0,1,2,3]);
     }`,
      resolveDir: process.cwd(),
    },
    alias: { '@tide3d/three': tide ? sdk + '/index.js' : three + '/three.module.js' },
    format: 'iife',
    globalName: mode,
    platform: 'browser',
    target: 'es2022',
    bundle: true,
    minify: true,
    write: false,
    define: { 'import.meta.url': 'location.href' },
  });
  js += result.outputFiles[0].text + '\n';
}
js += read(join(src, 'viewer.js'), 'utf8');
const license = read(join(sdk, 'THREE-LICENSE.txt'), 'utf8');
const html = read(join(src, 'viewer.html'), 'utf8')
  .replace('/* transform-style */', read(join(src, 'transform-panel.css'), 'utf8'))
  .replace('<!--transforms-->', transformPanel(metrics) + diagnosticPanel(metrics))
  .replace(
    '<!--script-->',
    () =>
      `<!--${license}-->\n<script type="module">${js.replace(/<\/script/gi, '<\\/script')}</script>`,
  );
write(join(dest, 'Compare.html'), html);

// A second offline document keeps the uncompressed captures out of live playback.
// Always use the measured PNGs. No rendering, resizing or color transforms here.
const images = metrics.meta.stills.map((_, chapter) =>
  Object.fromEntries(
    ['three', 'web', 'native'].map((host) => [
      host,
      'data:image/png;base64,' + read(join(root, host + chapter + '.png')).toString('base64'),
    ]),
  ),
);
// Two-host replays have no WebGL control. Keep them outside the three-way
// performance rows and show the source dimensions and comparison pair.
const pair = replay && {
  label: '风灯群岛',
  left: 'WebGPU',
  right: 'Metal',
  size: replay.resolution,
  frames: [replay.stillTick, replay.ticks].map((tick) => {
    const image = (name) =>
      'data:image/png;base64,' +
      read(join(root, 'beacon', name + '-' + tick + '.png')).toString('base64');
    return { tick, left: image('web'), right: image('macos'), mae: replay.crossHost[tick].mae };
  }),
};
const captures = JSON.stringify({ stills: metrics.meta.stills, rows: metrics.rows, images, pair });
write(
  join(dest, 'Frames.html'),
  read(join(src, 'frames.html'), 'utf8').replace(/\/\*capture\*\/\s*null/, () => captures),
);
