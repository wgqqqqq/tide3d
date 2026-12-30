// Real QuickJS renderer, including Rust SceneOwner, SceneIndex and InstanceRuns.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { bundleGame } from './game-bundle.mjs';

test(
  'overlay panels preserve the retained static world on mount, update and teardown',
  {
    skip:
      process.env.TIDE_OVERLAY_GPU !== '1' &&
      'set TIDE_OVERLAY_GPU=1 with the headless tide-js runner',
  },
  async (t) => {
    await mkdir('target', { recursive: true });
    const dir = await mkdtemp(resolve('target', 'overlay-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const entry = join(dir, 'test.ts');
    await writeFile(
      entry,
      `
    import * as T from '@tide3d/three';
    import { Game, ui, GamePanel } from '@tide3d/engine';
    const scene = new T.Scene(), camera = new T.PerspectiveCamera(60, 1.6, 0.1, 100);
    camera.position.z = 10;
    const box = new T.BoxGeometry(), white = new T.MeshBasicMaterial();
    for (let i = 0; i < 24; ++i) {
      const mesh = new T.Mesh(box, white);
      mesh.position.set(i % 6 - 2.5, Math.floor(i / 6) - 1.5, 0);
      scene.add(mesh);
    }
    const game = new Game({ systems: [ui], scene, camera});
    game.start();
    const step = globalThis.__step, detach = [], rows = [];
    const panels = Array.from({length: 4}, () => new GamePanel(128, 64));
    globalThis.__step = ms => {
      const frame = rows.length;
      if (frame === 5 || frame === 10) {
        const count = frame === 5 ? 1 : 4;
        while (detach.length < count) {
          const i = detach.length;
          detach.push(game.ui.mount(panels[i], {x: .03 + .24 * i, y: .03, width: .18, height: .08}));
        }
      }
      if (frame === 15) for (const off of detach) off();
      for (const panel of panels) panel.rect(0, 0, 128, 64, 0xffc700 + frame);
      step(ms);
      const { overlayMeshes, matrixScanned, matrixRetained, matrixFullPasses,
              matrixFallbacks, extractionPasses, worldSkipped } = game.renderer.info.tide;
      rows.push({ overlayMeshes, matrixScanned, matrixRetained, matrixFullPasses,
                  matrixFallbacks, extractionPasses, worldSkipped });
      globalThis.__tideReplayProbe = { rows, capture: frame === 19 ? 'summary' : undefined, done: frame === 19 };
    };
  `,
    );
    const file = join(dir, 'test.js');
    await writeFile(file, (await bundleGame(entry)).bundle);
    execFileSync(
      process.env.TIDE_JS_BIN || resolve('target/release/tide-js'),
      ['--record', file, dir, '640', '400', '20'],
      { timeout: 30000 },
    );
    const {
      state: { rows },
      surface,
      offscreenFrames,
    } = JSON.parse(await readFile(join(dir, 'summary.json'), 'utf8'));
    assert.equal(surface, false);
    assert.equal(offscreenFrames, 20);
    assert.equal(rows.length, 20);
    for (const [frame, row] of rows.entries()) {
      assert.equal(row.overlayMeshes, [0, 1, 4, 0][Math.floor(frame / 5)]);
      if (!frame) continue;
      assert.equal(row.matrixScanned, 0);
      assert.equal(row.matrixFullPasses, 0);
      assert.equal(row.matrixFallbacks, 0);
      assert.ok(row.matrixRetained >= 24);
      assert.equal(row.extractionPasses, 1);
      assert.ok(row.worldSkipped > 0);
    }
  },
);
