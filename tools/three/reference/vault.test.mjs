// Use both real game bundles and the Rust/Wasm fixed step. No GPU is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bundleGame } from '../native/game-bundle.mjs';
import { initSync, Simulation } from '../../../target/tide3d-three/backend.js';

test('one route unlocks both levels with either renderer and a missed jump keeps the vault locked', async () => {
  initSync({ module: await readFile('target/tide3d-three/backend_bg.wasm') });
  const { events } = JSON.parse(await readFile('examples/tide-vault/route.json', 'utf8'));
  const run = async (reference, jump) => {
    const { bundle } = await bundleGame('examples/tide-vault/main.ts', { reference });
    let saved;
    globalThis.__tideAgent = true;
    globalThis.__tideHost = { createSimulation: () => new Simulation() };
    globalThis.__tideStorage = {
      getItem() {},
      setItem(k, v) {
        saved = JSON.parse(v).data;
      },
    };
    delete globalThis.__tideGame;
    // The in-memory GLB resolves asynchronously. Wait for Game.start().
    Function(bundle.toString())();
    for (let i = 0; i < 32 && !globalThis.__tideGame; i++)
      await new Promise((resolve) => setImmediate(resolve));
    const game = globalThis.__tideGame;
    assert.ok(game);
    game.step(events.filter((e) => jump || e.action !== 'jump'));
    while (game.tick < 220) game.step();
    assert.equal(game.snapshot().level, 'atoll');
    assert.equal(game.snapshot().ui.keys, 'CORES 2/2');
    while (game.tick < 476) game.step();
    const snap = game.snapshot();
    assert.equal(snap.level, 'ember');
    assert.deepEqual(snap.diagnostics, []);
    assert.equal(snap.ui.keys, 'CORES 2/2');
    assert.deepEqual(saved, { stage: 'ember', won: jump });
    assert.equal(snap.ui.action.includes('RESTORED'), jump);
    game.step([{ action: 'restart', pressed: true }]);
    assert.equal(game.levels.current, 'atoll');
    assert.equal(game.ui.snapshot().keys, 'CORES 0/2');
    return snap.scene.find((node) => node.name === 'Diver').worldPosition;
  };
  assert.deepEqual(await run(false, true), await run(true, true));
  await run(false, false);
});
