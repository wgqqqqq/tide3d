// The public API consumes ordinary three.js nodes. Inspect the resulting draw
// stream with a recording backend, independently of the GPU capture tests.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const core = new URL('../../target/tide3d-three/three.core.js', import.meta.url).href;
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@tide3d/three' || name === './three.core.js')
      return { url: core, shortCircuit: true };
    return next(name, context);
  },
});
const T = await import(core);
const { GameAssets } = await import('./gameplay.js');
const { Levels } = await import('./levels.js');
const { SceneSync } = await import('../three/scene.js');
hooks.deregister();

const prop = () => new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial());

test('level spawns clone nodes and share mesh data until the last owner leaves', () => {
  const assets = new GameAssets();
  const mesh = prop();
  let geometry = 0,
    material = 0;
  mesh.geometry.addEventListener('dispose', () => geometry++);
  mesh.material.addEventListener('dispose', () => material++);
  const tree = assets.prefab('pine', () => new T.Group().add(mesh), {
    dispose(template) {
      template.children[0].geometry.dispose();
    },
  });
  assert.equal(
    assets.prefab('pine', () => assert.fail('already cached')),
    tree,
  );
  assert.equal(tree.released, false);
  const scene = new T.Scene(),
    levels = new Levels({ scene });
  let first, last;
  levels.add('island', (level) => {
    first = tree.spawn(level);
    last = tree.spawn(level);
    assert.equal(first.parent, level.root);
    first.children[0].position.x = 3;
    assert.equal(last.children[0].position.x, 0);
    assert.equal(first.children[0].geometry, mesh.geometry);
    assert.equal(last.children[0].material, mesh.material);
    scene.add(first);
    last.removeFromParent();
    assert.equal(tree.active, 2);
    assert.ok(assets.release('pine'));
    assert.ok(!assets.release('pine'));
    assert.equal(tree.retired, true);
    assert.equal(tree.released, false);
    assert.throws(() => tree.spawn(level), /retired.*pine/);
  });
  levels.go('island');
  assert.equal(geometry, 0);
  const replacement = assets.prefab('pine', prop);
  assert.notEqual(replacement, tree);
  levels.clear();
  assert.equal(first.parent, null);
  assert.equal(tree.active, 0);
  assert.equal(tree.released, true);
  assert.equal(geometry, 1);
  assert.equal(material, 0);
  assert.equal(replacement.retired, false);
  assets.clear();
  assert.equal(replacement.released, true);
  assert.equal(geometry, 1);
});

test('rollback, re-entry, and a rejected spawn keep counts balanced', () => {
  const assets = new GameAssets(),
    levels = new Levels({ scene: new T.Scene() });
  const pine = assets.prefab('pine', prop);
  let stale;
  levels.add('harbor', (level) => {
    pine.spawn(level);
  });
  levels.add('broken', (level) => {
    stale = level;
    pine.spawn(level);
    assert.equal(pine.active, 2);
    throw Error('unfinished level');
  });
  for (let i = 0; i < 100; i++) {
    levels.go('harbor');
    assert.equal(pine.active, 1);
  }
  assert.throws(() => levels.go('broken'), /unfinished/);
  assert.equal(levels.current, 'harbor');
  assert.throws(() => pine.spawn(stale), /Inactive level/);
  assert.equal(pine.active, 1);
  levels.clear();
  assert.equal(pine.active, 0);
  assert.equal(pine.retired, false);
  const cached = assets.prefab('pine', prop);
  assert.equal(cached, pine);
  assets.clear();
  assert.equal(cached.released, true);
});

test('prefab cleanup is opt-in and one failing disposer cannot strand a level', () => {
  const scene = new T.Scene(),
    levels = new Levels({ scene });
  let calls = 0,
    disposed = 0;
  const mesh = prop();
  mesh.geometry.addEventListener('dispose', () => disposed++);
  levels.add('cove', (level) => {
    level.assets.prefab('unowned', () => mesh).spawn(level);
    level.assets.prefab('broken', prop, {
      dispose() {
        calls++;
        throw Error('cleanup');
      },
    });
    level.assets
      .prefab('healthy', prop, {
        dispose() {
          calls++;
        },
      })
      .spawn(level);
  });
  levels.go('cove');
  assert.throws(() => levels.clear(), AggregateError);
  levels.clear();
  assert.equal(calls, 2);
  assert.equal(disposed, 0);
  assert.equal(scene.children.length, 0);
});

test('invalid factories do not poison the cache and keys cannot silently change kind', () => {
  const assets = new GameAssets();
  assert.throws(() => assets.prefab('dock', () => assets.load('dock', prop)), /Circular.*dock/);
  assert.throws(() => assets.load('dock', () => assets.prefab('dock', prop)), /Circular.*dock/);
  assert.throws(() => assets.prefab('dock', () => 42), /Object3D/);
  const invalid = new T.Group().add(new T.SkinnedMesh());
  let released;
  assert.throws(
    () =>
      assets.prefab('dock', () => invalid, {
        dispose(node) {
          released = node;
        },
      }),
    /skeleton/,
  );
  assert.equal(released, invalid);
  assert.throws(() => assets.prefab('dock', prop, { dispose: 1 }), /cleanup/);
  assert.throws(() => assets.prefab('  ', prop), /key/);
  assets.prefab('dock', prop);
  assert.throws(() => assets.load('dock', prop), /prefab.*dock/);
  assets.release('dock');
  assets.load('dock', prop);
  assert.throws(() => assets.prefab('dock', prop), /asset.*dock/);
});

test('1000 level spawns produce one geometry upload and one transform batch, retired on exit', () => {
  const scene = new T.Scene(),
    levels = new Levels({ scene });
  const camera = new T.OrthographicCamera(-20, 20, 12.5, -12.5, 0.1, 100);
  camera.position.z = 5;
  levels.add('harbor', (level) => {
    const template = level.assets.prefab('crates', prop);
    for (let i = 0; i < 1000; i++) {
      const instance = template.spawn(level);
      instance.position.set((i % 40) - 19.5, 12 - Math.floor(i / 40), 0);
      instance.scale.setScalar(0.65);
    }
  });
  const sync = new SceneSync();
  const info = { render: { frame: 0 } };
  const uploaded = [],
    submitted = [],
    removed = [];
  const backend = {
    upload(id) {
      uploaded.push(id);
    },
    sync(id, slot, world, transforms) {
      submitted.push([id, transforms.length / 16]);
      return transforms.byteLength;
    },
    remove(id) {
      removed.push(id);
    },
    instances: () => 0,
    draws: () => 0,
    dispatches: () => 0,
    path: () => 'Test',
    adapter: () => 'Test',
    render: () => true,
  };
  const draw = () => sync.draw(backend, scene, camera, 800, 500, 0, info, { enabled: false });
  levels.go('harbor');
  draw();
  draw();
  assert.equal(uploaded.length, 1);
  assert.deepEqual(submitted, [[uploaded[0], 1000]]);
  assert.equal(info.render.triangles, 12000);
  levels.clear();
  draw();
  assert.deepEqual(removed, uploaded);
  assert.equal(info.render.triangles, 0);
});

// Optional browser integration: TIDE_PREFAB_GPU=1 node --test packages/engine/prefabs.test.mjs
if (process.env.TIDE_PREFAB_GPU === '1')
  test('WebGPU draws a thousand level instances once and clears after teardown', async () => {
    const { launch } = await import('../../tools/compare/browser.mjs');
    const { readFile, readdir } = await import('node:fs/promises');
    const sdk = new URL('../../target/tide3d-three/', import.meta.url);
    const files = new Map([
      [
        '/',
        '<!doctype html><script type=importmap>{"imports":{"@tide3d/three":"/index.js"}}</script><body></body>',
      ],
    ]);
    for (const name of await readdir(sdk)) {
      if (name.endsWith('.js') || name.endsWith('.wasm'))
        files.set('/' + name, await readFile(new URL(name, sdk)));
    }
    for (const name of [
      'gameplay.js',
      'resource.js',
      'levels.js',
      'level-world.js',
      'lifecycle.js',
      'identity.js',
      'progress.js',
      'scatter.js',
      'detail.js',
    ])
      files.set('/' + name, await readFile(new URL(name, import.meta.url)));
    const browser = await launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 800, height: 500 },
        deviceScaleFactor: 1,
      });
      const base = 'http://127.0.0.1:8079';
      await page.route('**/*', (route) => {
        const { origin, pathname } = new URL(route.request().url());
        if (origin !== base || !files.has(pathname)) return route.abort();
        return route.fulfill({
          contentType:
            pathname === '/'
              ? 'text/html'
              : pathname.endsWith('.wasm')
                ? 'application/wasm'
                : 'text/javascript',
          body: files.get(pathname),
        });
      });
      await page.goto(base);
      const result = await page.evaluate(async () => {
        let draws = 0;
        const proto = GPURenderPassEncoder.prototype;
        const draw = proto.drawIndexed;
        proto.drawIndexed = function (...args) {
          draws++;
          return draw.apply(this, args);
        };
        const T = await import('@tide3d/three');
        const { Levels } = await import('/levels.js');
        const { GameAssets } = await import('/gameplay.js');
        const scene = new T.Scene();
        const camera = new T.OrthographicCamera(-20, 20, 12.5, -12.5, 0.1, 100);
        camera.position.z = 5;
        const renderer = new T.WebGLRenderer();
        renderer.setSize(800, 500);
        await renderer.ready;
        const levels = new Levels({ scene }),
          assets = new GameAssets();
        let disposals = 0;
        const cubes = assets.prefab(
          'cubes',
          () =>
            new T.Mesh(
              new T.BoxGeometry(0.65, 0.65, 0.65),
              new T.MeshBasicMaterial({ color: 0x40ec60 }),
            ),
          {
            dispose(template) {
              template.geometry.dispose();
              template.material.dispose();
              disposals++;
            },
          },
        );
        levels.add('grid', (level) => {
          for (let i = 0; i < 1000; i++)
            cubes.spawn(level).position.set((i % 40) - 19.5, 12 - Math.floor(i / 40), 0);
        });
        const copy = document.createElement('canvas');
        copy.width = 800;
        copy.height = 500;
        const ctx = copy.getContext('2d');
        const capture = () => {
          draws = 0;
          renderer.render(scene, camera);
          ctx.drawImage(renderer.domElement, 0, 0);
          const pixels = ctx.getImageData(0, 0, 800, 500).data;
          let green = 0;
          for (let i = 0; i < 1000; i++) {
            const index = 4 * ((10 + 20 * Math.floor(i / 40)) * 800 + 10 + 20 * (i % 40));
            if (pixels[index + 1] > 120 && pixels[index + 1] > pixels[index]) green++;
          }
          return {
            draws,
            green,
            active: cubes.active,
            disposals,
            uploads: renderer.info.tide.geometryUploads,
          };
        };
        levels.go('grid');
        const first = capture();
        assets.release('cubes');
        const retired = capture();
        levels.clear();
        const empty = capture();
        renderer.dispose();
        return { first, retired, empty };
      });
      assert.deepEqual(result, {
        first: { draws: 1, green: 1000, active: 1000, disposals: 0, uploads: 1 },
        retired: { draws: 1, green: 1000, active: 1000, disposals: 0, uploads: 0 },
        empty: { draws: 0, green: 0, active: 0, disposals: 1, uploads: 0 },
      });
    } finally {
      await browser.close();
    }
  });

test('a late loader cannot populate a departed level or replace a fresh cache', async () => {
  const levels = new Levels({ scene: new T.Scene() });
  let stale, old, finish;
  levels.add('old', (l) => {
    old = l.assets;
    stale = old.load(
      'cove',
      () =>
        new Promise((done) => {
          finish = done;
        }),
    );
  });
  levels.add('new', (l) => {
    assert.equal(
      l.assets.load('cove', () => 4),
      4,
    );
  });
  levels.go('old');
  levels.go('new');
  finish(8);
  await assert.rejects(stale, /retired/);
  assert.throws(() => old.load('cove', () => 6), /closed/);
});
