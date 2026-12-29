// Verify the actual upstream scripts from prepare.mjs, without editing their module bodies.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { launch } from '../compare/browser.mjs';
import { serve } from './serve.mjs';
const root = resolve('target/three-examples');
const out = resolve('target/three-results');
await mkdir(out, { recursive: true });
const sources = JSON.parse(await readFile(root + '/sources.json', 'utf8'));
const browser = await launch();
const server = await serve(root);
const results = { chrome: browser.version(), revision: sources.revision, examples: {} };
async function run(name, source, adapted) {
  const page = await browser.newPage({ viewport: { width: 768, height: 512 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 220)));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text().slice(0, 210));
  });
  page.on('response', (res) => {
    if (res.status() >= 400) errors.push(res.url());
  });
  await page.addInitScript(() => {
    // Modules allocate different numbers of UUIDs. Start the shared sequence
    // on the first random call made by the example itself.
    let seed = 314159,
      started = false;
    Math.random = () => {
      if (!started && new Error().stack.split('\n')[2]?.includes('.html:')) {
        seed = 314159;
        started = true;
      }
      return (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
    };
    window.glCalls = 0;
    for (const method of [
      'drawArrays',
      'drawElements',
      'drawElementsInstanced',
      'drawArraysInstanced',
    ]) {
      const proto = WebGL2RenderingContext.prototype,
        original = proto[method];
      proto[method] = function (...a) {
        window.glCalls++;
        return original.apply(this, a);
      };
    }
    const next = new Map();
    let id = 0,
      clock = 0;
    window.requestAnimationFrame = (f) => {
      next.set(++id, f);
      return id;
    };
    window.cancelAnimationFrame = (i) => next.delete(i);
    window.step = () => {
      window.glCalls = 0;
      clock += 1000 / 60;
      const todo = [...next.values()];
      next.clear();
      for (const f of todo) f(clock);
    };
    window.pending = () => next.size;
    window.contexts = [];
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
      window.contexts.push(kind);
      return get.call(this, kind, ...args);
    };
  });
  try {
    await page.goto(server.url + source, { waitUntil: 'networkidle' });
    assert.deepEqual(errors, []);
    await page.waitForFunction(() => window.pending() > 0, null, { polling: 50, timeout: 15000 });
    await page.evaluate(async (adapted) => {
      if (adapted) {
        const { TideRenderer } = await import('three');
        const render = TideRenderer.prototype.render;
        TideRenderer.prototype.render = function (scene, camera) {
          window.view = this;
          window.scene = scene;
          window.camera = camera;
          return render.call(this, scene, camera);
        };
      }
      for (let i = 0; i < 12; i++) window.step();
    }, adapted);
    await page.waitForTimeout(200);
    assert.deepEqual(errors, []);
    const info = await page.evaluate(() => ({
      contexts: [...new Set(contexts)],
      ...(window.view?.info ?? { calls: window.glCalls }),
    }));
    const suffix = adapted ? 'tide' : 'three';
    console.log(name, suffix, JSON.stringify(info));
    if (adapted) {
      assert(info.contexts.includes('webgpu'));
      assert(!info.contexts.some((s) => s.startsWith('webgl')));
      if (name.startsWith('interactive_cubes')) {
        const control = await page.evaluate(async () => {
          const T = await import('three');
          const f = new T.Frustum().setFromProjectionMatrix(
            new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
            camera.coordinateSystem,
          );
          const meshes = scene.children.filter((x) => x.isMesh);
          return {
            count: meshes.length,
            visible: meshes.filter((x) => f.intersectsObject(x)).length,
          };
        });
        console.log(
          'FRUSTUM',
          name,
          control.count,
          control.visible,
          info.tide.instances,
          info.tide.culled,
        );
        assert.equal(control.count, 2000);
        assert.equal(info.tide.instances, control.visible);
        assert.equal(info.tide.instances + info.tide.culled, 2000);
        assert.equal(info.render.triangles, 12 * control.visible);
      } else assert.equal(info.tide.instances, name === 'geometry_cube' ? 1 : 1000);
      assert(info.render.calls > 0 && info.render.calls <= 2);
      assert.equal(info.tide.geometryUploads, 0);
      if (name === 'instancing_raycast') assert.equal(info.tide.instanceBytes, 0);
    } else assert(info.contexts.includes('webgl2'));
    // Hide only HTML overlays. The page's own render loop produces the pixels.
    await page.addStyleTag({
      content:
        'body > :not(canvas) { visibility:hidden!important } body > canvas {visibility:visible!important}',
    });
    const png = await page.screenshot({ path: out + '/' + name + '-' + suffix + '.png' });
    assert(png.length > 7000, 'Suspected blank canvas ' + name);
    if (adapted) {
      await page.mouse.move(384, 256);
      const changed = await page.evaluate(() => {
        window.step();
        const mesh = scene.children.find((m) => m.isInstancedMesh);
        return {
          frame: view.info.render.frame,
          colorVersion: mesh?.instanceColor?.version,
          bytes: view.info.tide.instanceBytes,
        };
      });
      assert(changed.frame > info.render.frame);
      if (name === 'instancing_raycast')
        assert(changed.colorVersion > 0 && changed.bytes > 0, 'Expected an instance pick');
      await page.setViewportSize({ width: 640, height: 400 });
      await page.waitForFunction(() => view.domElement.width === 640, null, {
        polling: 30,
        timeout: 3500,
      });
      await page.evaluate(() => {
        window.step();
        view.setAnimationLoop(null);
        view.dispose();
      });
      info.pointer = changed;
    }
    assert.deepEqual(errors, []);
    return info;
  } finally {
    if (errors.length) console.error(errors);
    await page.close();
  }
}
try {
  for (const [name, s] of Object.entries(sources.cases)) {
    const tide = await run(name, s.adapted, true);
    const original = await run(name, s.source, false);
    const meanError = await comparePixels(name);
    console.log('Mean absolute RGB difference (0-255)', meanError);
    assert(meanError < 12, 'Large RGB difference for ' + name);
    results.examples[name] = { ...s, tide, original, meanError };
  }
  results.stress = await stress();
  await writeFile(out + '/verification.json', JSON.stringify(results, null, 2) + '\n');
} finally {
  server.close();
  await browser.close();
}

async function comparePixels(name) {
  const page = await browser.newPage();
  try {
    const src = await Promise.all(
      ['three', 'tide'].map(
        async (side) =>
          'data:image/png;base64,' +
          (await readFile(out + '/' + name + '-' + side + '.png')).toString('base64'),
      ),
    );
    return await page.evaluate(async (images) => {
      const canvas = document.createElement('canvas');
      canvas.width = 768;
      canvas.height = 512;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const [a, b] = await Promise.all(
        images.map(async (url) => {
          const img = new Image();
          img.src = url;
          await img.decode();
          ctx.drawImage(img, 0, 0);
          return ctx.getImageData(0, 0, 768, 512).data;
        }),
      );
      let sum = 0;
      for (let i = 0; i < a.length; i++) if (i % 4 !== 3) sum += Math.abs(a[i] - b[i]);
      return Number((sum / (a.length * 0.75)).toFixed(3));
    }, src);
  } finally {
    await page.close();
  }
}

async function stress() {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (/validation error|device lost/i.test(m.text())) errors.push(m.text().slice(0, 200));
  });
  try {
    await page.goto(server.url + 'sources.json');
    const result = await page.evaluate(async () => {
      const T = await import('/tide3d-three/index.js');
      const r = new T.WebGLRenderer({ antialias: true });
      r.setSize(360, 240);
      r.setPixelRatio(2);
      const s = new T.Scene(),
        c = new T.PerspectiveCamera(50, 1.5, 0.01, 100);
      c.position.z = 5;
      const group = new T.Group();
      s.add(group);
      const mesh = new T.InstancedMesh(
        new T.BoxGeometry(0.02, 0.02, 0.02),
        new T.MeshBasicMaterial(),
        10000,
      );
      const matrix = new T.Matrix4();
      for (let i = 0; i < mesh.count; i++)
        mesh.setMatrixAt(
          i,
          matrix.makeTranslation(((i % 100) - 50) * 0.03, (Math.floor(i / 100) - 50) * 0.03, 0),
        );
      group.add(mesh);
      const frame = () => {
        r.render(s, c);
        return structuredClone({ render: r.info.render, tide: r.info.tide });
      };
      r.render(s, c);
      await r.ready;
      const first = structuredClone({ render: r.info.render, tide: r.info.tide });
      c.position.x += 0.1;
      const moved = frame();
      mesh.setColorAt(0, new T.Color(0xff2200));
      mesh.instanceColor.needsUpdate = true;
      const color = frame();
      group.position.y += 0.5;
      const parent = frame();
      mesh.geometry.attributes.position.needsUpdate = true;
      const updated = frame();
      group.visible = false;
      const hidden = frame();
      group.visible = true;
      const restored = frame();
      group.remove(mesh);
      const empty = frame();
      s.add(new T.Mesh(new T.BoxGeometry(), new T.RawShaderMaterial()));
      let unsupported = false;
      try {
        frame();
      } catch (e) {
        unsupported = e.message.includes('RawShaderMaterial');
      }
      const size = r.getDrawingBufferSize(new T.Vector2()).toArray();
      r.dispose();
      return { first, moved, color, parent, updated, hidden, restored, empty, unsupported, size };
    });
    console.log('10K', JSON.stringify(result));
    assert.deepEqual(errors, []);
    assert.deepEqual(result.size, [720, 480]);
    assert(result.unsupported);
    assert.equal(result.first.render.calls, 1);
    assert.equal(result.first.tide.instances, 10000);
    assert(result.first.tide.visibilityDispatches > 0);
    assert.equal(result.moved.tide.instanceBytes, 0);
    assert.equal(result.color.tide.instanceBytes, 68);
    assert.equal(result.color.tide.visibilityDispatches, 0);
    assert(result.parent.tide.visibilityDispatches > 0);
    assert.equal(result.parent.tide.instanceBytes, 680000);
    assert.equal(result.updated.tide.geometryUploads, 1);
    assert.equal(result.hidden.render.calls, 0);
    assert.equal(result.restored.tide.instances, 10000);
    assert.equal(result.empty.tide.instances, 0);
    return result;
  } finally {
    await page.close();
  }
}
