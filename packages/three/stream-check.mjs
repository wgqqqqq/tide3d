// node tools/three/build.mjs && node packages/three/stream-check.mjs
// Exercise actual WebGPU uploads, including count and parent-transform fallback.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launch } from '../../tools/compare/browser.mjs';
import { serve } from '../../tools/three/serve.mjs';

const build = new URL('../../target/tide3d-three/', import.meta.url);
const out = new URL('../../target/stream-check/', import.meta.url);
await mkdir(out, { recursive: true });
const browser = await launch();
let site;
try {
  site = await serve(fileURLToPath(build));
  const page = await browser.newPage({ viewport: { width: 320, height: 320 } });
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') {
      console.log(m.type(), m.text());
      if (m.type() === 'error' || /validation|invalid|failed/i.test(m.text()))
        errors.push(m.text());
    }
  });
  page.on('pageerror', (e) => {
    errors.push(String(e));
    console.log('page error', e.message);
  });
  await page.route(site.url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><link rel="icon" href="data:,"><script type="importmap">{"imports":{"@tide3d/three":"./index.js"}}</script><body style="margin:0">',
    }),
  );
  // Only expose the SDK sources imported by this check.
  for (const file of [
    'network.js',
    'network-regions.js',
    'flow.js',
    'route.js',
    'instance-binding.js',
  ]) {
    const body = await readFile(new URL('../engine/' + file, import.meta.url));
    await page.route(site.url + 'engine/' + file, (route) =>
      route.fulfill({ contentType: 'text/javascript', body }),
    );
  }
  await page.goto(site.url);
  await page.evaluate(async () => {
    const T = await import('@tide3d/three');
    const { default: init, Simulation } = await import('./backend.js');
    const { NetworkFlow, RoadNetwork } = await import('./engine/network.js');
    const { Flow } = await import('./engine/flow.js');
    const { Route } = await import('./engine/route.js');
    await init();
    globalThis.__tideHost = { createSimulation: () => new Simulation() };
    const renderer = new T.WebGLRenderer();
    renderer.setSize(320, 320);
    document.body.append(renderer.domElement);
    await renderer.ready;
    const scene = new T.Scene(),
      camera = new T.PerspectiveCamera(50, 1, 0.1, 500);
    scene.background = new T.Color(0x102030);
    camera.position.set(0, 160, 20);
    camera.lookAt(0, 0, 0);
    const regions = Array.from({ length: 4096 }, (_, i) => ({
      x: ((i % 64) - 31.5) * 2,
      z: (Math.floor(i / 64) - 31.5) * 2,
    }));
    const mesh = new T.InstancedMesh(
      new T.BoxGeometry(1.3, 0.7, 0.65),
      new T.MeshBasicMaterial({ color: 0xff8844 }),
      4096,
    );
    scene.add(mesh);
    const flow = new NetworkFlow(RoadNetwork.grid(2, 1), {
      agents: [{ from: 0, to: 1, speed: 10 }],
      regions,
    }).bind(mesh);
    flow.step();
    const path = new Route(
      new T.CatmullRomCurve3(
        [
          [0, 0, 0],
          [0, 10, -23],
          [23, 5, -20],
          [24, 8, 0],
        ].map((p) => new T.Vector3(...p)),
        true,
      ),
    );
    const carts = new T.InstancedMesh(
      new T.BoxGeometry(2, 1, 4),
      new T.MeshBasicMaterial({ color: 0x55ff88 }),
      3,
    );
    const line = new Flow({
      length: path.length,
      agents: [
        { s: 5, side: 1, cruise: 12 },
        { s: 30, side: 1, cruise: 12 },
        { s: 65, side: -1, cruise: 10 },
      ],
    });
    window.run = (mode) => {
      if (mode === 'translated') mesh.position.x = 4;
      if (mode === 'identity') mesh.position.x = 0;
      if (mode === 'partial') flow.observe({ minX: -16, maxX: 16, minZ: -16, maxZ: 16 });
      if (mode === 'restored') flow.observe();
      if (mode === 'moving') flow.step();
      if (mode === 'copied') {
        flow.unbind();
        flow.sync(mesh);
      }
      if (mode === 'path') {
        flow.dispose();
        scene.remove(mesh);
        scene.add(carts);
        line.bind(carts, path);
        line.step();
        camera.position.set(5, 42, 10);
        camera.lookAt(10, 0, -10);
      }
      if (mode === 'copied-path') {
        line.unbind();
        line.sync(carts, path);
      }
      if (mode === 'empty') carts.visible = false;
      if (mode === 'restored' || mode === 'moving' || mode === 'held')
        renderer.renderRetained(scene, camera);
      else renderer.render(scene, camera);
      const i = renderer.info.tide;
      return {
        mode,
        bytes: i.instanceBytes,
        reused: i.retainedScene,
        bound: i.boundInstances,
        region: i.regionInstances,
        transfer: i.transferBytes,
        path: i.path,
        adapter: i.adapter,
        pose:
          mode === 'empty'
            ? 0
            : mode.endsWith('path')
              ? line.stats.poseBytes
              : flow.stats.poseBytes,
      };
    };
  });
  const shots = {},
    stats = [];
  for (const key of [
    'planar',
    'unchanged',
    'translated',
    'identity',
    'partial',
    'restored',
    'moving',
    'held',
    'copied',
    'path',
    'copied-path',
    'empty',
  ]) {
    const row = await page.evaluate(async (k) => {
      const row = window.run(k);
      await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
      return row;
    }, key);
    stats.push(row);

    const shot = await page.screenshot({ path: fileURLToPath(new URL(key + '.png', out)) });
    shots[key] = shot;
  }
  console.table(stats);
  await writeFile(new URL('stats.json', out), JSON.stringify({ stats, errors }, null, 2));
  assert.deepEqual(errors, []);
  const planarBytes = 4096 * 16;
  assert.deepEqual(
    stats.slice(0, 6).map((s) => s.bytes),
    [planarBytes, 0, 4096 * 68, planarBytes, 256 * 68, planarBytes],
  );
  assert.deepEqual(
    stats.slice(0, 6).map((s) => s.region),
    [4096, 4096, 4096, 4096, 256, 4096],
  );
  assert(stats.slice(0, 6).every((s) => s.pose === 0));
  const byMode = Object.fromEntries(stats.map((s) => [s.mode, s]));
  const { moving, held, path } = byMode;
  assert(moving.reused && moving.bytes > 0 && moving.bytes < planarBytes);
  assert.equal(moving.pose, 0);
  assert(held.reused && held.bytes === 0);
  assert.equal(byMode.copied.pose, 4096 * 64);
  assert.equal(path.bytes, 3 * 68);
  assert.equal(path.bound, 3);
  assert.equal(path.region, 0);
  assert.equal(path.pose, 0);
  assert.equal(byMode['copied-path'].pose, 3 * 64);
  assert(!shots.moving.equals(shots.restored));
  assert(shots.moving.equals(shots.held));
  assert(shots.moving.equals(shots.copied));
  for (const name of ['unchanged', 'identity', 'restored'])
    assert(shots.planar.equals(shots[name]), 'flat PNG differs: ' + name);
  assert(!shots.planar.equals(shots.translated));
  assert(!shots.planar.equals(shots.partial));
  assert(shots.path.equals(shots['copied-path']));
  assert(!shots.path.equals(shots.empty));
  console.log('WebGPU planar+dense+3D path PNG equality passed');
} finally {
  site?.close();
  await browser.close();
}
