// Build target/release/tide-js and target/tide3d-three first. This exercises
// the public SDK, including asynchronous HUD observations, on both hosts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../../compare/browser.mjs';
import { difference, png } from '../../../compare/frame-metrics.mjs';
import { bundleGame } from '../../native/game-bundle.mjs';
import { RoadNetwork, NetworkFlow, GpuNetworkFlow } from './network.js';

// --regions exercises the same logical schedule in two declaration orders.
const targeted = process.argv.includes('--regions');
const out = resolve(
  process.env.TIDE_KERNEL_RESULTS || (targeted ? 'target/kernel-regions' : 'target/kernel-check'),
);
const viewport = { width: 640, height: 400 };
const native = process.platform === 'darwin' ? 'macos' : process.platform;
const directory = join(out, 'results', native);
const checkpoints = [5, 6, 12, 18, 23, 35];
const options = {
  agents: [
    { from: 3, to: 4, goal: 5, progress: 16, speed: 90 },
    { from: 1, to: 4, goal: 7, progress: 16, speed: 90 },
    { from: 5, to: 4, goal: 3, progress: 16, speed: 90 },
    { from: 7, to: 4, goal: 1, progress: 16, speed: 90 },
    { from: 3, to: 4, goal: 5, progress: 12, speed: 90 },
    { from: 0, to: 1, goal: 8, progress: 4, speed: 60 },
    { from: 4, to: 5, goal: 5, progress: 12, speed: 75 },
    { from: 2, to: 1, goal: 6, progress: 4, speed: 65 },
  ],
  regions: [
    { x: -32, z: 0 },
    { x: 32, z: 0, speedScale: 0.85 },
  ],
};
if (targeted) {
  options.regions = [
    { ...options.regions[0], id: 'west' },
    { id: 'north', x: 0, z: -96, speedScale: 0.72 },
    { ...options.regions[1], id: 'east' },
  ];
}
const local = { minX: -62, minZ: -30, maxX: -2, maxZ: 30 };
const east = { ...local, minX: 2, maxX: 62 };
const empty = { ...local, minX: 80, maxX: 100 };
const both = { ...local, maxX: 62 };
const road = RoadNetwork.grid(3, 3);
const closure = road.edges.findIndex(([a, b]) => a === 4 && b === 5);
const reference = new GpuNetworkFlow(road, options);
const schedule = Array.from({ length: 36 }, (_, i) => ({
  closed: i >= 6 && i < 23 ? closure : -1,
  view: i >= 12 && i < 18 ? local : undefined,
  read: checkpoints.includes(i),
}));
if (targeted) {
  for (const [i, frame] of schedule.entries()) {
    frame.closed = i < 23 ? { region: i < 12 ? 'east' : 'west', edge: closure } : -1;
    // Start on a non-leading region. Then switch without changing count,
    // hide every region, restore a disjoint pair, and return to the west.
    frame.view = i < 6 ? east : i < 12 ? local : i < 18 ? empty : i < 23 ? both : local;
  }
}
const expected = schedule.map(({ closed, view }) => reference.advance(3, closed, view));
const control = new NetworkFlow(road, options);
const cpuStats = targeted
  ? schedule.map(({ closed, view }) => control.advance(3, closed, view))
  : [];
const counters = [
  'tick',
  'moving',
  'waiting',
  'stranded',
  'delivered',
  'rerouted',
  'occupants',
  'violations',
  'visible',
  'poseBytes',
];
mkdirSync(out, { recursive: true });
const probe = join(out, 'clock.js');
writeFileSync(
  probe,
  `
import { WebGLRenderer } from '@tide3d/three';
const prototype = WebGLRenderer.prototype;
const setLoop = prototype.setAnimationLoop;
const frames = globalThis.__tideReplayProbe = [];
prototype.setAnimationLoop = function (update) {
  if (!update) return setLoop.call(this,null);
  setLoop.call(this,()=>{
    const i=frames.length;
    if (i===6 && !globalThis.__native && !globalThis.resume) return;
    update(50*i);
    const {adapter,retainedScene,boundInstances,instanceBytes,transferBytes}=this.info.tide;
    frames.push({adapter,retainedScene,boundInstances,instanceBytes,transferBytes});
    if(i===0 && globalThis.__sensors) frames[i].sensors=globalThis.__sensors;
    if (i===35) setLoop.call(this,null);
  });
};
`,
);
function trafficEntry(name, regions) {
  const lanes = join(out, name + '-source.js');
  writeFileSync(
    lanes,
    `
import * as T from '@tide3d/three';
import { RoadNetwork, NetworkFlow, GpuNetworkFlow } from '@tide3d/engine/kits';
const schedule=${JSON.stringify(schedule)};
const options=${JSON.stringify({ ...options, regions })};
const renderer=new T.WebGLRenderer();
renderer.setSize(640,400,false);
document.body.appendChild(renderer.domElement);
const scene=new T.Scene();
scene.background=new T.Color(0x091629);
const camera=new T.OrthographicCamera(-64,64,40,-40,0.1,180);
camera.up.set(0,0,-1);
camera.position.set(0,100,0);
camera.lookAt(0,0,0);
const road=RoadNetwork.grid(3,3);
if (${targeted}) {
  const cpu=new NetworkFlow(road,options);
  const expected=${JSON.stringify(cpuStats)};
  for(const [i,{closed,view}] of schedule.entries()){
    const stats=cpu.advance(3,closed,view);
    for(const key of ${JSON.stringify(counters)})
      if(stats[key]!==expected[i][key]) throw Error('CPU region mismatch at frame '+i+' '+key);
  }
  cpu.dispose();
}
const asphalt=new T.MeshBasicMaterial({color:0x203856});
for(const region of options.regions){
  for(const [a,b] of road.edges){
    const p=road.nodes[a], q=road.nodes[b];
    const segment=new T.Mesh(new T.BoxGeometry(5+Math.abs(q.x-p.x),0.1,5+Math.abs(q.z-p.z)),asphalt);
    segment.position.set(region.x+(p.x+q.x)/2,-0.5,region.z+(p.z+q.z)/2);
    scene.add(segment);
  }
}
const cars=new T.InstancedMesh(new T.BoxGeometry(1.7,1.3,3.45),new T.MeshBasicMaterial({color:0xffbd53}),options.agents.length*options.regions.length);
scene.add(cars);
const fleet=new GpuNetworkFlow(road,options).bind(cars);
renderer.setAnimationLoop(()=>{
  const frames=globalThis.__tideReplayProbe;
  const i=frames.length;
  const {closed,view,read}=schedule[i];
  if (${targeted} && i===6) {
    fleet.advance(3,closed,schedule[i-1].view);
    fleet.observe(view);
  } else fleet.advance(3,closed,view);
  renderer.renderRetained(scene,camera);
  if(fleet.submittedTick !== fleet.stats.tick) throw Error('Simulation step was not submitted');
  if(read) fleet.inspectAsync().then(
    stats=>{frames[i].stats=stats;},
    error=>{frames[i].error=String(error);}
  );
});
`,
  );

  return lanes;
}
const sensorCount = 257;
const sensors = join(out, 'integrate.js');
writeFileSync(
  sensors,
  `
import * as T from '@tide3d/three';
import { GpuKernel } from '@tide3d/engine';
const renderer=new T.WebGLRenderer();
async function integrate(){
  await renderer.ready;
  const count=${sensorCount};
  const state=new Uint32Array(2*count);
  for(let i=0;i<count;i++) state[i*2]=i%19;
  const kernel=new GpuKernel({
    groups:Math.ceil(count/64),state,controls:new Uint32Array([3,14]),reportWords:state.length,
    shader:\`
@group(0) @binding(0) var<storage,read_write> sums:array<vec2u>;
@group(0) @binding(2) var<storage,read> controls:array<u32>;
@group(0) @binding(4) var<storage,read_write> report:array<vec2u>;
@group(0) @binding(5) var<uniform> config:vec4u;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x;
  if (i>=arrayLength(&sums)) { return; }
  var s=sums[i];
  for(var t=0u;t<config.x;t++){
    s.x+=controls[0]+i%5u;
    if(s.x>=controls[1]){s.y+=1u;}
  }
  sums[i]=s;
  report[i]=s;
}\`
  });
  try {
    renderer.compute(kernel,2);
    const first=kernel.readAsync();
    kernel.controls(new Uint32Array([11,23]));
    renderer.compute(kernel);
    const [a,b]=await Promise.all([first,kernel.readAsync()]);
    return {tick:kernel.tick,rows:[Array.from(a),Array.from(b)]};
  } finally { kernel.dispose(); }
}
integrate().then(data=>{
  globalThis.__sensors=data;
  // Only the native capture harness needs a presentation after both reads.
  if(globalThis.__native){
    renderer.setSize(640,400,false);
    const scene=new T.Scene(), camera=new T.PerspectiveCamera();
    renderer.setAnimationLoop(()=>renderer.render(scene,camera));
  }
},error=>{
  if(globalThis.__native) throw error;
  globalThis.__sensors={error:String(error)};
});
`,
);

function verifySensors(host, result) {
  assert(result, host + ' missing compute result');
  assert(!result.error, result.error);
  assert.equal(result.tick, 3);
  const expectedRows = [[], []];
  for (let i = 0; i < sensorCount; i++) {
    const first = (i % 19) + 3 + (i % 5);
    const second = first + 3 + (i % 5);
    const third = second + 11 + (i % 5);
    const hits = Number(first >= 14) + Number(second >= 14);
    expectedRows[0].push(second, hits);
    expectedRows[1].push(third, hits + Number(third >= 23));
  }
  assert.deepEqual(result.rows, expectedRows, host + ' independent compute');
  summary.cases.sensors[host] = { count: sensorCount, steps: result.tick, readbacks: 2 };
  console.log('sensors', host, sensorCount, 'integrators, both snapshots verified');
}

const cases = [
  ...(targeted
    ? [{ name: 'swapped', entry: trafficEntry('swapped', [...options.regions].reverse()) }]
    : [
        { name: 'sensors', entry: sensors },
        { name: 'stars', entry: 'examples/instance-kernel/main.ts' },
      ]),
  { name: 'lanes', entry: trafficEntry('lanes', options.regions) },
];
const summary = { viewport, cases: {} };
for (const { name, entry } of cases) {
  const { bundle, buildId } = await bundleGame(entry, { before: [probe] });
  writeFileSync(join(out, name + '.js'), bundle);
  summary.cases[name] = { buildId };
}
writeFileSync(
  join(out, 'manifest.json'),
  JSON.stringify({ cases: cases.map(({ name }) => ({ name })) }),
);
execFileSync(process.env.TIDE_JS_BIN || 'target/release/tide-js', [out], { stdio: 'inherit' });

function verify(name, host, { frames, start, end }) {
  assert.equal(frames.length, 36);
  const traffic = name === 'lanes' || name === 'swapped';
  const reports = [];
  const writes = [];
  const steady = [];
  for (const [i, frame] of frames.entries()) {
    const where = name + ' ' + host + ' frame ' + i;
    assert.equal(frame.boundInstances, traffic ? expected[i].visible : 32768, where);
    if (i === 0) assert(frame.instanceBytes > 0, where + ' no seed upload');
    const transition = traffic ? [6, 12, 18, 23].includes(i) : i === 1;
    if (i > 0 && !transition) {
      // A zero-instance batch leaves the retained draw list. The simulation
      // must keep stepping without re-uploading instances in that interval.
      if (frame.boundInstances) assert(frame.retainedScene, where + ' scene lost');
      assert.equal(frame.instanceBytes, 0, where + ' unexpected instance upload');
      if (host === native && frame.boundInstances)
        assert.equal(frame.transferBytes, 0, where + ' native transfer');
      else assert(frame.transferBytes < 1024, where + ' host transfer');
      steady.push(frame.transferBytes);
    }
    if (frame.instanceBytes) writes.push({ frame: i, bytes: frame.instanceBytes });
    if (traffic && schedule[i].read) {
      assert(!frame.error, frame.error);
      assert(frame.stats, where + ' missing asynchronous inspection');
      const stats = frame.stats;
      const ref = expected[i];
      assert.equal(stats.observedTick, ref.tick, where);
      assert.equal(stats.summaryBytes, options.regions.length * 32, where);
      for (const field of counters) assert.equal(stats[field], ref[field], where + ' ' + field);
      reports.push(stats);
    }
  }
  if (traffic) assert(reports.at(-1).delivered > 0 && reports.at(-1).rerouted > 0);
  if (targeted) {
    // Only the projected fleet is yellow. Matching summaries alone cannot
    // detect a stale prefix or matrix slots addressed by source ID.
    for (const [image, side] of [
      [start, 1],
      [end, 0],
    ]) {
      const pixels = [0, 0];
      for (let p = 0; p < image.length; p += 4) {
        if (image[p] > 200 && image[p + 1] > 120 && image[p + 2] < 160)
          pixels[Number((p / 4) % viewport.width >= viewport.width / 2)]++;
      }
      assert(
        pixels[side] > 100 && pixels[1 - side] === 0,
        name + ' ' + host + ' wrong projected region ' + pixels,
      );
    }
  }
  const motion = difference(start, end);
  assert(motion.over16 > 500, name + ' ' + host + ' missing motion');
  summary.cases[name][host] = {
    adapter: frames[0].adapter,
    writes,
    steadyFrames: steady.length,
    steadyInstanceBytes: 0,
    maxSteadyTransferBytes: Math.max(...steady),
    motion,
    reports,
  };
  console.log(name, host, motion.over16, 'moving pixels,', steady.length, 'steady frames');
}

const browser = await launch();
try {
  const orderFrames = new Map();
  const files = {
    '/': ['text/html; charset=utf-8', readFileSync('tools/three/native/game.html')],
    '/backend.js': ['text/javascript', readFileSync('target/tide3d-three/backend.js')],
    '/backend_bg.wasm': ['application/wasm', readFileSync('target/tide3d-three/backend_bg.wasm')],
  };
  for (const { name } of cases) {
    const path = join(directory, name);
    const report = JSON.parse(readFileSync(path + '.json'));
    assert.equal(report.debug, false);
    const compute = name === 'sensors';
    const a = compute
      ? null
      : {
          frames: report.probe,
          start: readFileSync(path + '-5.rgba'),
          end: readFileSync(path + '.rgba'),
        };
    if (compute) verifySensors(native, report.probe[0].sensors);
    else verify(name, native, a);
    const page = await browser.newPage({ viewport });
    const errors = [];
    const fail = (e) => {
      errors.push(String(e));
      console.error(String(e).slice(0, 500));
    };
    page.on('pageerror', fail);
    page.on('console', (m) => {
      if (m.type() === 'error' || /validation error/i.test(m.text())) fail(m.text());
    });
    files['/game.js'] = ['text/javascript', readFileSync(join(out, name + '.js'))];
    await page.route('http://127.0.0.1/**', (r) => {
      const file = files[new URL(r.request().url()).pathname];
      return file ? r.fulfill({ contentType: file[0], body: file[1] }) : r.fulfill({ status: 204 });
    });
    await page.goto('http://127.0.0.1/');
    if (compute) {
      await page.waitForFunction(() => !!globalThis.__sensors, null, { timeout: 15000 });
      verifySensors('webgpu', await page.evaluate(() => globalThis.__sensors));
      assert.equal(await page.evaluate(() => globalThis.__tideReplayProbe.length), 0);
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    async function shot(n) {
      await page.waitForFunction((n) => globalThis.__tideReplayProbe?.length === n, n, {
        timeout: 15000,
      });
      const image = await page.screenshot({ path: join(out, name + '-webgpu-' + n + '.png') });
      const rgba = await page.evaluate(async (src) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + src;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
        const chunks = [];
        for (let i = 0; i < pixels.length; i += 16384)
          chunks.push(String.fromCharCode(...pixels.subarray(i, i + 16384)));
        return btoa(chunks.join(''));
      }, image.toString('base64'));
      return Buffer.from(rgba, 'base64');
    }
    const start = await shot(6);
    await page.evaluate(() => {
      globalThis.resume = true;
    });
    const end = await shot(36);
    if (name === 'lanes' || name === 'swapped')
      await page.waitForFunction(
        (ids) =>
          ids.every((i) => {
            const frame = globalThis.__tideReplayProbe[i];
            return frame.stats || frame.error;
          }),
        checkpoints,
        { timeout: 15000 },
      );
    const frames = await page.evaluate(() => globalThis.__tideReplayProbe);
    assert.deepEqual(errors, []);
    const b = { frames, start, end };
    verify(name, 'webgpu', b);
    const pair = (summary.cases[name].crossHost = {});
    for (const [key, n] of [
      ['start', 6],
      ['end', 36],
    ]) {
      writeFileSync(
        join(out, name + '-' + native + '-' + n + '.png'),
        png(a[key], viewport.width, viewport.height),
      );
      if (targeted) {
        for (const [host, pixels] of [
          [native, a[key]],
          ['webgpu', b[key]],
        ]) {
          const id = host + key;
          if (orderFrames.has(id))
            assert(
              orderFrames.get(id).equals(pixels),
              id + ' changed with region declaration order',
            );
          else orderFrames.set(id, pixels);
        }
      }
      pair[key] = difference(a[key], b[key]);
      assert(pair[key].mae < 1, name + ' ' + key + ' cross-host mismatch');
    }
    await page.close();
  }
} finally {
  await browser.close();
}
writeFileSync(join(out, 'report.json'), JSON.stringify(summary, null, 2) + '\n');
