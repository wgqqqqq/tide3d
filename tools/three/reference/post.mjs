// Exercise just the upstream post-processing module, with our own small
// test scene. Do not ship or write any of the third-party implementation.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { launch } from '../../compare/browser.mjs';

const { transform } = createRequire(new URL('../../campus/package.json', import.meta.url))(
  'esbuild',
);
const rev = '20e5ca2299e95b0a99a01241e7b14db5e5786836';
const repo = resolve(process.argv[2] || '../ox-alpha-3d-game');
const code = execFileSync('git', ['-C', repo, 'show', rev + ':src/render/post.ts']);
const module = await transform(code, { loader: 'ts', format: 'esm', target: 'es2022' });
const browser = await launch();
try {
  for (const engine of ['three', 'tide']) {
    const base = 'http://127.0.0.1:8079';
    const dir = resolve(
      engine === 'three' ? 'tools/campus/node_modules/three/build' : 'target/tide3d-three',
    );
    const entry = engine === 'three' ? 'three.module.js' : 'index.js';
    const files = new Map([
      [
        '/',
        Buffer.from(
          '<!doctype html><script type="importmap">' +
            JSON.stringify({ imports: { three: '/' + entry } }) +
            '</script>',
        ),
      ],
      ['/post.js', module.code],
    ]);
    for (const file of engine === 'three'
      ? [entry, 'three.core.js']
      : [
          entry,
          'three.core.js',
          'backend.js',
          'backend_bg.wasm',
          'skin.js',
          'scene.js',
          'shaders.js',
        ])
      files.set('/' + file, await readFile(join(dir, file)));
    const page = await browser.newPage();
    const errors = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text().slice(0, 160));
    });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== base || !files.has(url.pathname)) return route.abort();
      return route.fulfill({
        contentType:
          url.pathname === '/'
            ? 'text/html'
            : url.pathname.endsWith('.wasm')
              ? 'application/wasm'
              : 'text/javascript',
        body: files.get(url.pathname),
      });
    });
    await page.goto(base);
    const result = await page.evaluate(async () => {
      const T = await import('three');
      const { PostFX } = await import('/post.js');
      const renderer = new T.WebGLRenderer();
      renderer.setSize(160, 100);
      await renderer.ready;
      const scene = new T.Scene();
      const camera = new T.PerspectiveCamera(60, 1.6, 0.1, 100);
      camera.position.z = 3;
      scene.add(new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial({ color: 0x10ccff })));
      let phase = 'construct';
      try {
        const post = new PostFX(renderer, scene, camera);
        phase = 'render';
        post.render();
        return { phase, passed: true, revision: T.REVISION };
      } catch (e) {
        return { phase, passed: false, reason: e.message, revision: T.REVISION };
      } finally {
        renderer.dispose();
      }
    });
    console.log(JSON.stringify({ engine, rev, ...result, errors }));
    if (engine === 'three') assert.ok(result.passed && !errors.length, 'Control must render');
    await page.close();
  }
} finally {
  await browser.close();
}
