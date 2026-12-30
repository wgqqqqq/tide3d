import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { bundleGame } from '../three/native/game-bundle.mjs';

test('agent replay keeps authored post-processing, per-frame totals and camera statistics', async (t) => {
  await mkdir('target', { recursive: true });
  const dir = await mkdtemp('target/agent-driver-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = join(dir, 'main.js');
  // Exercise the real Game, Bloom and renderer setup without a GPU. Only the
  // draw itself publishes synthetic counters. No simulation queries are needed.
  await writeFile(
    entry,
    `
    import { Game, Bloom } from '@tide3d/engine';
    import { PerspectiveCamera, Scene, WebGLRenderer } from '@tide3d/three';
    const scene = new Scene();
    const game = new Game({ scene, camera: new PerspectiveCamera() });
    game.snapshot = () => ({ events: [], diagnostics: [] });
    if (globalThis.effects) {
      game.postProcess = new Bloom({ samples: 4 });
      game.onTick(({ tick }) => {
        if (tick === 1) globalThis.atStart = game.renderer?.samples;
        game.postProcess.enabled = tick !== 2;
      });
    }
    WebGLRenderer.prototype.render = function(root) {
      globalThis.renderer = this;
      if (globalThis.reject) return;
      const world = root === scene;
      const { render } = this.info;
      if (this.info.autoReset) this.info.reset();
      render.frame++;
      render.calls += world ? 6 : 1;
      render.triangles += world ? 24 : 2;
      this.info.tide = world
        ? { cameraTarget: this.getRenderTarget() ? 1 : 0, samples: this.currentSamples, matrixMs: 3 }
        : { samples: 1, matrixMs: 0.1 };
      globalThis.__tideHost.frameStats?.push(this.info.tide);
    };
    game.start();
  `,
  );
  const { bundle } = await bundleGame(entry, {
    before: ['tools/agent/seed.js'],
    after: ['tools/agent/driver.js'],
  });

  async function run({ effects = true, frames = 3, reject = false, headless = false } = {}) {
    const host = {
      performance,
      innerWidth: 640,
      innerHeight: 400,
      effects,
      reject,
      navigator: { gpu: {} },
      document: { createElement: () => ({ style: {}, parentNode: {} }) },
      __tideHost: { init() {}, connect: () => ({}) },
      __tideConfig: { seed: 42, events: [], ticks: 3, frames, headless, trace: frames === 3 },
    };
    runInNewContext(bundle.toString(), host);
    await host.__tideReady;
    if (!headless) {
      for (let i = 0; i < frames; i++) host.__tideDraw();
      host.__tideFinish();
    }
    return { ...host, profile: structuredClone(host.__tideReplayProbe.profile) };
  }

  const { profile, renderer } = await run();
  assert.equal(renderer.samples, 4);
  assert.deepEqual(profile.passes, [5, 1, 5]);
  assert.deepEqual(profile.draws, [10, 6, 10]);
  assert.deepEqual(profile.triangles, [32, 24, 32]);
  assert.deepEqual(profile.matrixMs, [3, 3, 3]);
  assert.equal(profile.firstFrame.cameraTarget, 1);
  assert.equal(profile.lastFrame.samples, 4);
  assert.equal(profile.lastFrame.triangles, 32);
  assert.equal((await run({ frames: 1 })).atStart, 4);
  assert.equal((await run({ headless: true, frames: 0 })).atStart, undefined);
  const direct = await run({ effects: false });
  assert.equal(direct.renderer.samples, 0);
  assert.equal(direct.renderer.info.autoReset, true);
  assert.deepEqual(direct.profile.draws, [6, 6, 6]);
  assert.equal(direct.profile.passes, undefined);
  await assert.rejects(run({ reject: true }), /did not accept the frame/);
});
