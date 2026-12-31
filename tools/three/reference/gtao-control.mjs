// node tools/three/reference/gtao-control.mjs [target/hdr-chain]
// Untouched r188 GTAONode on WebGPU. Compare the AO response on each
// renderer's own image, since even the unoccluded lighting can differ.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync as read, writeFileSync as write } from 'node:fs';
import { join, resolve } from 'node:path';
import { pixels } from '../../agent/pixels.mjs';
import { launch } from '../../compare/browser.mjs';
import { difference } from '../../compare/frame-metrics.mjs';
import { git, revision, sha } from '../official/assets.mjs';
import { width, height, gtao, contact, openFloor, delta } from './hdr-scene.mjs';

const root = resolve(process.env.GTAO_CONTROL_OUT || 'target/gtao-control');
const viewport = { width, height };
const params = { ...gtao, samples: 16 };
const scene = read(new URL('./hdr-scene.mjs', import.meta.url));
const source = git('examples/jsm/tsl/display/GTAONode.js');
const report = { revision, scene: sha(scene), gtao: sha(source), ...viewport, params };
mkdirSync(root, { recursive: true });

function response(plain, ao) {
  const contactRed = delta(plain, ao, 0, ...contact);
  const openFloorRed = delta(plain, ao, 0, ...openFloor);
  assert.ok(
    contactRed > 2 && Math.abs(openFloorRed) < 1,
    JSON.stringify({ contactRed, openFloorRed }),
  );
  return { contactRed, openFloorRed, rgb: difference(plain, ao) };
}

const browser = await launch();
try {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const html = `<!doctype html><style>body{margin:0}</style>
    <script type="importmap">{"imports":{"three/webgpu":"/three.webgpu.js","three/tsl":"/three.tsl.js"}}</script><body>`;
  await page.route('http://127.0.0.1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (path === '/favicon.ico') return route.fulfill({ status: 204 });
    assert.match(path, /^\/(?:three\.(?:webgpu|core|nodes|tsl)|scene|gtao)\.js$/);
    const body = path === '/scene.js' ? scene : path === '/gtao.js' ? source : git('build' + path);
    return route.fulfill({ contentType: 'text/javascript', body });
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
  await page.goto('http://127.0.0.1/');
  report.backend = await page.evaluate(async (options) => {
    const T = await import('three/webgpu');
    const { pass, mrt, normalView, vec4 } = await import('three/tsl');
    const { ao } = await import('/gtao.js');
    const { makeHdrScene } = await import('/scene.js');
    const { renderer, scene, camera } = makeHdrScene(T);
    await renderer.init();
    if (T.REVISION !== '188' || !renderer.backend.isWebGPUBackend)
      throw Error('Expected r188 WebGPU');
    const pre = pass(scene, camera);
    pre.transparent = false;
    pre.setMRT(mrt({ output: normalView }));
    const effect = ao(pre.getTextureNode('depth'), pre.getTextureNode(), camera);
    for (const [name, value] of Object.entries(options)) effect[name].value = value;
    const color = pass(scene, camera).getTextureNode();
    // Apply the upstream factor to resolved HDR, including direct light, to
    // match the compositor's placement. Neither host uses temporal filtering.
    const shaded = vec4(color.rgb.mul(effect.getTextureNode().r), 1);
    const pipeline = new T.RenderPipeline(renderer);
    globalThis.draw = async (enabled) => {
      pipeline.outputNode = enabled ? shaded : color;
      pipeline.needsUpdate = true;
      pipeline.render();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    };
    return 'WebGPU';
  }, params);
  const capture = async (tag) => {
    await page.evaluate((enabled) => globalThis.draw(enabled), tag === 'ao');
    const image = await page.screenshot({ path: join(root, tag + '.png') });
    assert.deepEqual(errors, []);
    return pixels(page, image);
  };
  report.browser = browser.version();
  report.upstream = response(await capture('plain'), await capture('ao'));
  const tide = process.argv[2];
  if (tide) {
    const summary = JSON.parse(read(join(tide, 'report.json')));
    assert.deepEqual(summary.gtao, gtao, 'Re-run hdr-chain.mjs with matching GTAO settings');
    report.tideBuild = summary.buildId;
    for (const host of ['metal', 'web']) {
      const frame = (tag) => pixels(page, read(join(tide, tag + '-' + host + '.png')));
      const result = response(await frame('plain'), await frame('ao'));
      report[host] = {
        ...result,
        contactRedDelta: +(result.contactRed - report.upstream.contactRed).toFixed(3),
      };
    }
  }
  write(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(report);
} finally {
  await browser.close();
}
