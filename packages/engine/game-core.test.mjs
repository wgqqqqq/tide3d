import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Group, Scene, PerspectiveCamera } from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { Game, levels, physics, ui, models } = await import('./index.js');
hook.deregister();

function options(systems) {
  return { scene: new Scene(), camera: new PerspectiveCamera(), systems };
}

test.beforeEach(() => {
  globalThis.__tideAgent = true;
  globalThis.__tideHost = {};
});

test('core and UI run without a simulation host or implicit services', () => {
  for (const systems of [undefined, [ui]]) {
    const game = new Game(options(systems));
    const ticks = [];
    let frames = 0;
    game.onTick(({ tick }) => ticks.push(tick));
    game.start();
    if (systems) assert.ok(game.ui);
    else assert.throws(() => game.ui, /TIDE_MISSING_SYSTEM.*ui/);
    assert.throws(() => game.physics, /TIDE_MISSING_SYSTEM.*physics/);
    assert.throws(() => game.snapshot(), /TIDE_MISSING_SIMULATION/);
    game.advance(1 / 30);
    game.render({
      render() {
        frames++;
      },
    });
    assert.deepEqual(ticks, [1, 2]);
    assert.equal(frames, 1);
    assert.equal(game.input.consume, undefined);
    game.dispose();
    assert.throws(() => game.step(), /disposed/);
    assert.throws(() => game.start(), /disposed/);
    assert.equal(globalThis.__tideGame, undefined);
  }
  assert.throws(() => new Game(options([ui, ui])), /Duplicate/);
  assert.throws(() => new Game(options(['physics'])), TypeError);
  assert.throws(() => new Game({ ...options(), panelInput: true }), /requires the ui/);
});

test('failed presentation rolls back, stale animation loops and borrowed renderers stay inert', () => {
  globalThis.__tideAgent = false;
  const host = globalThis.__tideHost;
  const loops = [];
  let frames = 0,
    releases = 0;
  const renderer = {
    setAnimationLoop(loop) {
      if (!loop) return;
      loops.push(loop);
      if (loops.length === 1) throw Error('surface failed');
    },
    render() {
      frames++;
    },
    dispose() {
      releases++;
    },
  };
  const game = new Game({ ...options(), renderer, touch: true });
  assert.throws(() => game.start(), /surface failed/);
  assert.equal(host.game, false);
  assert.equal(host.touch, undefined);
  game.start().start();
  loops[0](0);
  loops[1](0);
  loops[1](17);
  assert.equal(game.tick, 1);
  game.stop();
  game.start();
  loops[1](65);
  loops[2](80);
  game.dispose();
  loops[2](99);
  assert.equal(game.tick, 1);
  assert.equal(frames, 3);
  assert.equal(host.touch, undefined);
  assert.equal(host.game, false);
  assert.equal(releases, 0);
});

test('closing a level can run a first Rust query and fail without leaking the simulation', () => {
  let frees = 0;
  globalThis.__tideHost.createSimulation = () => {
    const sim = new Simulation();
    return {
      syncScene: sim.syncScene.bind(sim),
      sceneSnapshot: sim.sceneSnapshot.bind(sim),
      free() {
        frees++;
        sim.free();
      },
    };
  };
  const game = new Game(options([levels]));
  let point;
  const levelsApi = game.levels;
  levelsApi.add('one', (level) => {
    level.onLeave(() => {
      point = game.worldPosition(game.scene).toArray();
      throw Error('late cleanup');
    });
  });
  levelsApi.go('one');
  game.start();
  assert.throws(() => game.dispose(), AggregateError);
  game.dispose();
  assert.deepEqual(point, [0, 0, 0]);
  assert.equal(frees, 1);
  assert.equal(game.scene.children.length, 0);
  assert.throws(() => levelsApi.go('one'), /disposed/);
});

test('a late model load releases decoded geometry and cannot revive a closed game', async () => {
  const load = Promise.withResolvers();
  globalThis.__tideHost.parseGLB = () => load.promise;
  const game = new Game(options([models]));
  const library = game.models;
  const pending = library.load(Uint8Array.of(103, 108, 84, 70, 2, 0, 0, 0, 12, 0, 0, 0));
  game.dispose();
  let releases = 0;
  const root = new Group();
  root.geometry = {
    dispose() {
      releases++;
    },
  };
  load.resolve({ scene: root, animations: [] });
  await assert.rejects(pending, /disposed during load/);
  assert.equal(releases, 1);
  await assert.rejects(library.load(), /disposed/);
});

test('throwing Object3D mount rolls back the staged level and its subscriptions', () => {
  const game = new Game(options([levels]));
  const calls = [];
  let saved = 1;
  game.levels.add('first', (level) => {
    level.persist('value', {
      save: () => saved,
      restore: (x) => {
        saved = x;
      },
    });
    level.onTick(() => calls.push('first'));
    level.onLeave(() => calls.push('leave first'));
  });
  game.levels.add('second', (level) => {
    level.onTick(() => calls.push('second'));
    level.onLeave(() => calls.push('leave second'));
    level.root.addEventListener('added', () => {
      throw Error('mount failed');
    });
  });
  game.levels.go('first');
  game.start();
  assert.throws(() => game.levels.go('second'), /mount failed/);
  assert.deepEqual(
    game.scene.children.map((x) => x.name),
    ['first'],
  );
  assert.equal(game.levels.current, 'first');
  saved = 2;
  assert.equal(game.save().levels.first.value, 2);
  game.step();
  game.dispose();
  assert.deepEqual(calls, ['leave second', 'first', 'leave first']);
  assert.equal(game.scene.children.length, 0);
});
