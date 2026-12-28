// After build.mjs, verify that shadow switches and material edits change actual pixels.
import assert from 'node:assert/strict';
import { mkdir, cp, copyFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { launch } from '../compare/browser.mjs';
import { serve } from './serve.mjs';

const dir = resolve('target/three-lighting');
await mkdir(dir, { recursive: true });
await cp('target/tide3d-three', dir + '/kit', { recursive: true });
await copyFile('tools/three/pbr.js', dir + '/pbr.js');
await writeFile(
  dir + '/index.html',
  `<style>body{margin:0;overflow:hidden}</style>
<script type="importmap">{"imports":{"three":"./kit/index.js"}}</script>
<script type="module">
import {TideRenderer} from 'three';
const render=TideRenderer.prototype.render;
TideRenderer.prototype.setAnimationLoop=function(fn){
  window.view=this;
  window.animate=fn;
};
TideRenderer.prototype.render=function(s,c){
  window.scene=s;
  render.call(this,s,c);
};
await import('./pbr.js');
await view.ready;
animate(0);
window.started=true;
</script>`,
);
const errors = [];
const server = await serve(dir);
const browser = await launch();
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error(e.message.slice(0, 500));
  });
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error/i.test(m.text())) errors.push(m.text());
  });
  await page.goto(server.url, { waitUntil: 'networkidle' });
  assert.deepEqual(errors, []);
  await page.waitForFunction(() => window.started, null, { timeout: 6000 });
  const images = {};
  for (const name of [
    'start',
    'lit',
    'off',
    'noCaster',
    'noReceiver',
    'noSunShadow',
    'noSky',
    'rough',
    'repeat',
  ]) {
    await page.evaluate((name) => {
      const sun = scene.children.find((n) => n.isDirectionalLight);
      const sky = scene.children.find((n) => n.isHemisphereLight);
      sun.castShadow = name !== 'noSunShadow';
      sky.visible = name !== 'noSky';
      view.shadowMap.enabled = name !== 'off';
      scene.traverse((m) => {
        if (!m.isMesh) return;
        m.receiveShadow = name !== 'noReceiver';
        m.castShadow = name !== 'noCaster' && m.geometry.type !== 'PlaneGeometry';
        const mat = m.material;
        mat.userData.original ??= mat.roughness;
        mat.roughness = name === 'rough' ? 1 : mat.userData.original;
      });
      animate(name === 'start' ? 0 : 800);
    }, name);
    await page.evaluate(
      () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))),
    );
    const png = await page.screenshot({ path: dir + '/' + name + '.png' });
    images[name] = 'data:image/png;base64,' + png.toString('base64');
  }
  assert.deepEqual(errors, []);
  const changed = await page.evaluate(async (images) => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 400;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const pixels = {};
    for (const [name, src] of Object.entries(images)) {
      const img = new Image();
      img.src = src;
      await img.decode();
      ctx.drawImage(img, 0, 0);
      pixels[name] = ctx.getImageData(0, 0, 640, 400).data;
    }
    const count = (a, b) => {
      let n = 0;
      for (let i = 0; i < a.length; i += 4)
        if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++;
      return n;
    };
    return Object.fromEntries(
      Object.entries(pixels).map(([key, rgba]) => [
        key,
        count(
          rgba,
          ['noCaster', 'noReceiver', 'noSunShadow'].includes(key) ? pixels.off : pixels.lit,
        ),
      ]),
    );
  }, images);
  console.log('Changed pixels', changed);
  for (const name of ['noCaster', 'noReceiver', 'noSunShadow', 'repeat'])
    assert.equal(changed[name], 0, name);
  for (const name of ['start', 'off', 'noSky', 'rough']) assert(changed[name] > 1000, name);
} finally {
  server.close();
  await browser.close();
}
