// Run from the repository root, with the local r188 three.js checkout.
// node tools/three/build.mjs
// cargo build --release -p tide3d-js --bin tide-js
// node tools/three/reference/hallway-control.mjs
// For the separate, moving-camera throughput measurement:
// cargo build --locked --release -p tide3d-js --example offscreen-throughput
// node tools/three/reference/hallway-control.mjs --bench
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync as read, writeFileSync as write } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import { git, revision, sha } from '../official/assets.mjs';
import { frameDiff } from './capture-run.mjs';
import { settings, shots } from './hallway-scene.mjs';

const bench = process.argv.includes('--bench');
const root = resolve(bench ? 'target/hdr-hallway-bench' : 'target/hdr-hallway');
mkdirSync(root, { recursive: true });
const nativeHost = bench
  ? 'target/release/examples/offscreen-throughput'
  : process.env.TIDE_JS_BIN || 'target/release/tide-js';
const { width, height } = settings;
const file = 'examples/models/gltf/space_ship_hallway.glb';
const model = git(file);
const asset = JSON.parse(model.subarray(20, 20 + model.readUInt32LE(12)));
const studio = read('examples/showcase/studio.bin');
const scene = read(new URL('./hallway-scene.mjs', import.meta.url));
const { bundle, buildId } = await bundleGame('tools/three/reference/hallway-game.js', {
  plugins: [
    {
      name: 'hallway',
      setup(api) {
        api.onResolve({ filter: /^hallway\.glb$/ }, () => ({ path: file, namespace: 'hallway' }));
        api.onLoad({ filter: /.*/, namespace: 'hallway' }, () => ({
          contents: model,
          loader: 'binary',
        }));
      },
    },
  ],
});
const report = {
  revision,
  settings,
  buildId,
  scene: sha(scene),
  metalHost: sha(read(nativeHost)),
  webBackend: sha(read('target/tide3d-three/backend_bg.wasm')),
  model: {
    ...asset.asset.extras,
    file,
    sha256: sha(model),
    changes:
      'Centered bounds. Original mesh, normals, PBR material factors, glass and emissive surfaces retained. No image textures in the original GLB.',
  },
  environment: {
    name: 'Ferndale Studio 04',
    source: 'https://polyhaven.com/a/ferndale_studio_04',
    license: 'CC0',
    sha256: sha(studio),
  },
  control:
    'r188 WebGPU with current-frame SSRNode, GTAONode + XY depthAwareBlur on resolved HDR, BloomNode and ACES. Shared cameras and light rig. The lens flare example supplied the model only.',
  tide: 'WebGPU and offscreen Metal share one JS bundle with RenderPass.pipeline SSR, GTAOPass, UnrealBloomPass and OutputPass.',
  bloomComparison: {
    primary:
      'Matched linear composite gain. r188 UnrealBloomPass.js uses 3 * strength, BloomNode.js uses strength.',
    tideStrength: settings.bloom.strength,
    threeStrength: 3 * settings.bloom.strength,
    raw: 'same-number-three.png uses the unscaled three.js slider for the full camera.',
    sources: [
      'examples/jsm/postprocessing/UnrealBloomPass.js#L520',
      'examples/jsm/tsl/display/BloomNode.js#L450',
      'packages/engine/composer.js#L146',
    ],
  },
  command: 'node tools/three/reference/hallway-control.mjs' + (bench ? ' --bench' : ''),
  views: {},
  effects: {},
};
const entry = join(root, 'game.js');
const image = (host, shot) => join(root, shot + '-' + host + '.png');
function captureNative() {
  write(entry, bundle);
  execFileSync(nativeHost, [
    '--record',
    entry,
    root,
    String(width),
    String(height),
    String(shots.length),
  ]);
  for (const [i, tag] of shots.entries()) {
    const native = JSON.parse(read(join(root, tag + '.json')));
    assert.equal(native.backend, 'Metal');
    assert.equal(native.surface, false);
    assert.equal(native.offscreenFrames, i + 1);
    assert.deepEqual(native.size, [width, height]);
    assert.equal(native.state.capture, tag);
    report.materials ??= native.state.materials;
    report.views[tag] = { camera: native.state.view };
    write(image('metal', tag), png(read(join(root, tag + '.rgba')), width, height));
  }
  assert.equal(report.materials.length, asset.materials.length);
  report.model.triangles = report.materials.reduce((n, m) => n + m.triangles, 0);
  assert.equal(report.model.triangles, 53400);
  console.log('Metal:', report.materials.length, 'PBR materials');
}
async function upstream(phase) {
  const T = await import('three/webgpu');
  const {
    pass,
    mrt,
    normalView,
    metalness,
    roughness,
    screenUV,
    vec2,
    vec4,
    rtt,
    builtinIndirectSpecularContext,
    uniform,
    mix,
  } = await import('three/tsl');
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const { ao } = await import('three/addons/tsl/display/GTAONode.js');
  const { depthAwareBlur } = await import('three/addons/tsl/display/depthAwareBlur.js');
  const { ssr } = await import('three/addons/tsl/display/SSRNode.js');
  const { bloom } = await import('three/addons/tsl/display/BloomNode.js');
  const { makeHallway, settings, moveCamera } = await import('/scene.js');
  const get = async (url) => (await fetch(url)).arrayBuffer();
  const { renderer, scene, camera, materials, prepare } = await makeHallway(
    T,
    GLTFLoader,
    await get('/hallway.glb'),
    await get('/studio.bin'),
  );
  await renderer.init();
  if (T.REVISION !== '188' || !renderer.backend.isWebGPUBackend)
    throw Error('Expected r188 WebGPU');

  const pre = pass(scene, camera);
  pre.transparent = false;
  pre.setMRT(mrt({ output: normalView, metal: metalness }));
  const depth = pre.getTextureNode('depth');
  const normal = pre.getTextureNode();
  const occlusion = ao(depth, normal, camera);
  for (const [k, v] of Object.entries(settings.ao)) occlusion[k].value = v;
  const denoise = (input, axis) =>
    rtt(depthAwareBlur(input, depth, axis, camera, 2, occlusion.radius));
  const horizontal = denoise(occlusion.getTextureNode(), vec2(1 / settings.width, 0));
  const visibility = denoise(horizontal, vec2(0, 1 / settings.height));
  const reflection = ssr(pass(scene, camera).getTextureNode(), depth, normal, {
    camera,
    metalnessNode: pre.getTextureNode('metal').r,
    binaryRefine: settings.ssr.binaryRefine,
  });
  const beauty = pass(scene, camera);
  beauty.contextNode = builtinIndirectSpecularContext(
    reflection.getBlurredTextureNode(roughness).sample(screenUV),
  );
  const gain = uniform(1);
  const hdr = vec4(beauty.getTextureNode().rgb.mul(mix(1, visibility.r, gain)), 1);
  const { strength, radius, threshold } = settings.bloom;
  const glow = bloom(hdr, strength, radius, threshold);
  const pipeline = new T.RenderPipeline(renderer, hdr.add(glow));
  if (phase !== undefined) {
    // PassNode, SSR and GTAO cache their output per logical frame. Advance
    // the public r188 frame clock for every unpaced submission.
    renderer.frameAutoUpdate = false;
    prepare('full', reflection);
    glow.strength.value = strength * 3;
    const device = renderer.backend.device;
    const info = device.adapterInfo;
    globalThis.__hallwayBench = {
      camera,
      materials,
      adapter: ['WebGPU', info?.vendor, info?.architecture, info?.description]
        .filter(Boolean)
        .join(' '),
      draw() {
        renderer.updateFrame(1 / 60);
        moveCamera(camera, phase++);
        pipeline.render();
        if (renderer.info.render.triangles < 53000) throw Error('Upstream scene pass skipped');
      },
      completion: () => device.queue.onSubmittedWorkDone(),
    };
    return;
  }
  globalThis.draw = async (tag) => {
    const { view, enableAO, enableBloom } = prepare(tag, reflection);
    gain.value = +enableAO;
    // UnrealBloomPass scales the composite by 3 for legacy compatibility,
    // unlike BloomNode. Keep a second shot at the same numeric strength.
    glow.strength.value = enableBloom ? strength * (tag === 'same-number' ? 1 : 3) : 0;
    pipeline.render();
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    return { view, materials, capture: tag };
  };
}

const imports = {
  three: '/build/three.webgpu.js',
  'three/webgpu': '/build/three.webgpu.js',
  'three/tsl': '/build/three.tsl.js',
  'three/addons/': '/examples/jsm/',
};
const html = `<!doctype html><style>body{margin:0}canvas{display:block}</style>
<script type="importmap">${JSON.stringify({ imports })}</script><body>`;
const files = {
  '/scene.js': ['text/javascript', scene],
  '/studio.bin': ['application/octet-stream', studio],
  '/hallway.glb': ['model/gltf-binary', model],
  '/game.js': ['text/javascript', bundle],
  '/backend.js': ['text/javascript', read('target/tide3d-three/backend.js')],
  '/backend_bg.wasm': ['application/wasm', read('target/tide3d-three/backend_bg.wasm')],
};
// QuickJS and V8 may round-trip one ULP apart via JSON. Compare the
// actual float32 precision of the shader inputs, keeping raw factors in the report.
const shaderInputs = (state) =>
  JSON.parse(JSON.stringify(state, (_, v) => (typeof v === 'number' ? Math.fround(v) : v)));
async function openPage(browser, host, phase, game) {
  let tideHtml = read('tools/three/native/game.html', 'utf8');
  if (phase !== undefined) {
    // Use the exact backend connected to this canvas. Its completion() flushes
    // deferred draws and waits for queue.on_submitted_work_done (web.rs).
    const key = 'init() {}, connect, decodeSample';
    assert.ok(tideHtml.includes(key));
    tideHtml = tideHtml.replace(
      key,
      'init() {}, async connect(canvas) { return globalThis.__hallwayBackend = await connect(canvas); }, decodeSample',
    );
  }
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost|unsupported/i.test(m.text()))
      errors.push(m.text().slice(0, 400));
  });
  await page.route('http://127.0.0.1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: host === 'three' ? html : tideHtml,
      });
    if (path === '/favicon.ico') return route.fulfill({ status: 204 });
    if (path === '/game.js' && game)
      return route.fulfill({ contentType: 'text/javascript', body: game });
    if (files[path]) return route.fulfill({ contentType: files[path][0], body: files[path][1] });
    assert.match(
      path,
      /^\/(?:build\/three\.(?:webgpu|core|nodes|tsl)|examples\/jsm\/(?:loaders|utils|tsl\/(?:display|utils))\/[A-Za-z0-9]+)\.js$/,
    );
    return route.fulfill({ contentType: 'text/javascript', body: git(path.slice(1)) });
  });
  await page.goto('http://127.0.0.1/');
  if (host === 'three') await page.evaluate(upstream, phase);

  return { page, errors };
}
async function captureStills(browser) {
  captureNative();
  for (const host of ['three', 'web']) {
    const { page, errors } = await openPage(browser, host);
    for (const tag of host === 'three' ? [...shots, 'same-number'] : shots) {
      const state =
        host === 'three'
          ? await page.evaluate((tag) => globalThis.draw(tag), tag)
          : await (await page.waitForFunction(() => globalThis.__tideReplayProbe)).jsonValue();
      assert.equal(state.capture, tag);
      assert.deepEqual(shaderInputs(state.materials), shaderInputs(report.materials));
      const expected = report.views[tag === 'same-number' ? 'full' : tag].camera;
      assert.deepEqual(shaderInputs(state.view), shaderInputs(expected));
      await page.screenshot({ path: image(host, tag) });
      assert.deepEqual(errors, []);
      if (host === 'web') {
        assert.match(state.adapter, /^WebGPU/);
        report.webAdapter = state.adapter;
        if (!state.done) await page.evaluate(() => (globalThis.__tideReplayProbe = null));
      }
      console.log(host, tag);
    }
    await page.close();
  }
  const page = await browser.newPage();
  const compare = (a, b) => frameDiff(page, a, b, width, height);
  report.bloomComparison.sameNumberToWeb = await compare(
    image('three', 'same-number'),
    image('web', 'full'),
  );
  report.bloomComparison.sameNumberToMetal = await compare(
    image('three', 'same-number'),
    image('metal', 'full'),
  );
  for (const tag of shots) {
    const view = report.views[tag];
    view.threeToWeb = await compare(image('three', tag), image('web', tag));
    view.threeToMetal = await compare(image('three', tag), image('metal', tag));
    view.webToMetal = await compare(image('web', tag), image('metal', tag));
    console.log(tag, view.threeToWeb.mae, view.threeToMetal.mae, view.webToMetal.mae);
  }
  // Compare the same screen region for both hosts. Also inspect the pixels
  // changed by r188 SSR even where Tide may have missed the reflected surface.
  const floor = [368, 560, 912, 800];
  report.reflections = { floor };
  for (const host of ['web', 'metal']) {
    const control = image('three', 'full');
    const test = image(host, 'full');
    report.reflections[host] = {
      floor: await frameDiff(page, control, test, width, height, floor),
      affected: await frameDiff(
        page,
        control,
        test,
        width,
        height,
        undefined,
        image('three', 'no-ssr'),
      ),
    };
  }
  for (const host of ['three', 'web', 'metal']) {
    const diff = (report.effects[host] = {});
    for (const tag of ['no-ssr', 'no-ao', 'no-bloom', 'restored']) {
      diff[tag] = await compare(image(host, 'full'), image(host, tag));
      if (tag === 'restored') assert.equal(diff[tag].pixelsOver2, 0);
      else assert.ok(diff[tag].pixelsOver2 > 500, host + ' ' + tag);
    }
    console.log(host, diff);
  }
}

const browser = await launch();
report.browser = browser.version();
try {
  if (bench) {
    const { runBench } = await import('./hallway-bench.mjs');
    await runBench({ browser, openPage, root, nativeHost, image, bundle, report });
  } else await captureStills(browser);
  write(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(root);
} finally {
  await browser.close();
}
