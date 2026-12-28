// Run the original Hillclimb engine, stage, input and renderer in the local
// QuickJS test host. Keep the transient JS bundle in memory via a named pipe.
import { nativeGeometryCore } from '../native/geometry-core.mjs';
import { createRequire } from 'node:module';
import { constants } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve, join, relative } from 'node:path';
import { mkdir, writeFile, readFile, mkdtemp, rm, copyFile, access } from 'node:fs/promises';
import assert from 'node:assert/strict';

// Drivers from the host replay API submit keyboard edges, not direct edits
// to vehicle state. Verify all three controls and a measurable displacement.
function verify(result, roadOnly) {
  assert.deepEqual([result.width, result.height, result.frames, result.warmup], [640, 400, 36, 6]);
  assert.equal(result.cpu.length, 30);
  assert.equal(result.completion.length, 30);
  assert.equal(result.probe.stage, 'borbera-sprint');
  assert.equal(result.probe.car, 'weiss-blau-30');
  assert.equal(result.probe.samples, 1941);
  assert.equal(result.probe.terrain, !roadOnly);
  assert.ok(result.instances > 0 && result.draws > 0);
  const snaps = result.probe.snapshots;
  assert.deepEqual(
    snaps.map((s) => s.tick),
    [0, 5, 13, 21, 28, 35],
  );
  assert.ok(snaps.every((s) => s.timer === 'running'));
  const [initial, , , turn, fast, brake] = snaps;
  assert.ok(fast.throttle > 0.9 && fast.speed > initial.speed && fast.z > initial.z);
  assert.ok(Math.abs(turn.steer) > 0 && Math.abs(fast.x - initial.x) > 0.001);
  assert.ok(brake.speed < fast.speed && brake.brake > 0);
}
if (process.argv[2] === '--verify') {
  const files = process.argv.slice(3);
  assert(files.length, 'Expected replay report paths');
  let hash, road, initial;
  for (const file of files) {
    const result = JSON.parse(await readFile(file, 'utf8'));
    const digest =
      result.bundleSHA256 ??
      result.sha256 ??
      JSON.parse(await readFile(resolve(file, '../manifest.json'), 'utf8')).sha256;
    assert.match(digest, /^[a-f0-9]{64}$/);
    hash ??= digest;
    assert.equal(digest, hash, 'Mixed bundle hashes');
    road ??= !result.probe.terrain;
    verify(result, road);
    initial ??= result.probe.snapshots;
    for (const [i, sample] of result.probe.snapshots.entries()) {
      for (const key of ['x', 'y', 'z', 'speed', 'steer', 'throttle', 'brake']) {
        assert(
          Math.abs(sample[key] - initial[i][key]) < 1e-5,
          'Divergent ' + key + ' at tick ' + sample.tick + ' in ' + file,
        );
      }
    }
    console.log(file, result.backend, road ? 'road-only' : 'terrain', digest);
  }
  process.exit(0);
}

const repo = resolve(process.argv[2] || '../hillclimb');
const roadOnly = process.argv[3] === '--road-only';
assert(!process.argv[3] || roadOnly, 'Expected --road-only or no mode');
const output = resolve(
  process.env.TIDE_HILL_NATIVE_OUT || 'target/reference/hill/quickjs' + (roadOnly ? '-road' : ''),
);
const src = join(repo, 'src');
const sdk = resolve('packages/three');
const rev = 'd96aff341aef9ce7e31f3fe7f741f42d114af35a';
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const check = () => {
  assert.equal(git('rev-parse', 'HEAD'), rev);
  assert.equal(git('status', '--porcelain'), '');
};
check();
assert(relative(repo, output).startsWith('..'));
const { build } = createRequire(new URL('../native/package.json', import.meta.url))('esbuild');
const input = `
import { installDocument } from './document.js';
import { Engine } from '@/game/Engine';
import { TrackSpline } from '@/game/track/TrackSpline';
import { getStageDef } from '@/game/track/stages';
import { GameRenderer } from '@/game/renderer/GameRenderer';
import { CAR_DEFS, DEFAULT_CAR_ID } from '@/game/vehicle/cars';
installDocument('<html><body><canvas></canvas></body></html>');
const started=Date.now();
const canvas=document.querySelector('canvas');
canvas.width=innerWidth;canvas.height=innerHeight;
const spline=new TrackSpline(getStageDef('borbera-sprint'));
const engine=new Engine(DEFAULT_CAR_ID);
engine.setSpline(spline);
const view=new GameRenderer(canvas,CAR_DEFS[DEFAULT_CAR_ID],0,spline);
const carReady=Date.now();
${roadOnly ? 'view.prepareTrack(spline);' : 'view.rebuildTrack(spline);'}
const stageReady=Date.now();
const report=globalThis.__tideReplayProbe={
  stage:spline.stage.id,car:DEFAULT_CAR_ID,terrain:view.hasTrack(),
  setupMs:carReady-started,stageMs:stageReady-carReady,samples:spline.getAllSamples().length,snapshots:[]
};
engine.startCountdown();
for(let step=0;step<300 && engine.timer.state!=='running';step++)engine.update(1/60);
if(engine.timer.state!=='running')throw new Error('countdown did not finish');
let tick=0;
__keyboard('ArrowUp',true);
view.start(engine,(s)=>{
  if(tick===13)__keyboard('ArrowRight',true);
  if(tick===21)__keyboard('ArrowRight',false);
  if(tick===28){
    __keyboard('ArrowUp',false);
    __keyboard('ArrowDown',true);
  }
  if([0,5,13,21,28,35].includes(tick))
    report.snapshots.push({tick,timer:engine.timer.state,speed:s.speedMs,
       x:s.pos.x,y:s.pos.y,z:s.pos.z,steer:s.steer,throttle:s.throttle,brake:s.brake});
  tick++;
});
`;
const bundle = await build({
  stdin: { contents: input, resolveDir: resolve('tools/three/native') },
  alias: { '@': src },
  nodePaths: [resolve('target/hill-deps/node_modules')],
  write: false,
  bundle: true,
  metafile: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  define: { 'process.env.NODE_ENV': '"production"' },
  inject: [resolve('tools/three/text-decoder.js')],
  banner: { js: '/* tide3d:large-scene */' },
  plugins: [
    {
      name: 'native-client',
      setup(api) {
        api.onLoad({ filter: /\/three\.core\.js$/, namespace: 'file' }, async ({ path }) => ({
          contents: nativeGeometryCore(await readFile(path)),
          loader: 'js',
        }));
        api.onResolve({ filter: /^three$/ }, () => ({ path: join(sdk, 'index.js') }));
        api.onResolve({ filter: /^\.\/three\.core\.js$/ }, () => ({
          path: resolve('target/tide3d-three/three.core.js'),
        }));
        api.onResolve({ filter: /^\.\/backend\.js$/ }, (a) =>
          a.resolveDir === sdk ? { path: resolve('tools/three/native/binding.js') } : null,
        );
      },
    },
  ],
});
const code = bundle.outputFiles[0].contents;
const meta = {
  rev,
  roadOnly,
  sha256: createHash('sha256').update(code).digest('hex'),
  modules: Object.keys(bundle.metafile.inputs).filter((f) => resolve(f).startsWith(src + '/'))
    .length,
  width: 640,
  height: 400,
  frames: 36,
  warmup: 6,
  cases: [{ name: 'hill' }],
};
if (process.env.TIDE_JS_OUT) {
  const dir = resolve(process.env.TIDE_JS_OUT);
  assert(relative(repo, dir).startsWith('..'), 'Select a separate scratch directory');
  meta.cases = [{ name: 'entry', sha256: meta.sha256 }];
  check();
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'entry.js'), code, { flag: 'wx', mode: 0o600 });
  await copyFile('target/tide3d-three/THREE-LICENSE.txt', join(dir, 'THREE-LICENSE.txt'));
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(meta, null, 2), { flag: 'wx' });
  console.log(meta);
  process.exit(0);
}
console.log(meta);
await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(output, '.probe-'));
try {
  await writeFile(join(temp, 'manifest.json'), JSON.stringify(meta));
  const pipe = join(temp, 'hill.js');
  execFileSync('mkfifo', [pipe]);
  const runner = resolve(process.env.TIDE_JS_BIN || 'target/release/tide-js');
  await access(runner, constants.X_OK);
  const child = spawn(runner, [temp], { stdio: 'inherit' });
  const done = new Promise((ok, fail) => {
    child.once('error', fail);
    child.once('exit', (code, signal) =>
      code === 0 ? ok() : fail(new Error('tide-js failed ' + (code ?? signal))),
    );
  });
  await Promise.all([done, writeFile(pipe, code)]);
  for (const file of ['hill.json', 'hill-5.rgba', 'hill.rgba'])
    await copyFile(
      join(temp, 'results', process.platform === 'darwin' ? 'macos' : process.platform, file),
      join(output, file),
    );
  const result = JSON.parse(await readFile(join(output, 'hill.json'), 'utf8'));
  console.log(result.probe);
  verify(result, roadOnly);
  await writeFile(join(output, 'manifest.json'), JSON.stringify(meta, null, 2));
} finally {
  await rm(temp, { recursive: true, force: true });
  check();
}
