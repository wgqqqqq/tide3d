import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== '@tide3d/three') return next(specifier, context);
    return {
      shortCircuit: true,
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
    };
  },
});
const { Models } = await import('./models.js');
const { Levels } = await import('./levels.js');
hooks.deregister();

function fixture(t) {
  const ticks = new Set();
  const game = {
    scene: new T.Scene(),
    onTick(fn) {
      ticks.add(fn);
      return () => ticks.delete(fn);
    },
  };
  const models = new Models(game);
  const advance = (n = 1, delta = 1 / 60) => {
    for (let i = 0; i < n; i++) {
      for (const fn of [...ticks]) if (ticks.has(fn)) fn({ delta });
    }
  };
  const scene = new T.Group();
  const clip = (name, end) =>
    new T.AnimationClip(name, 1, [new T.NumberKeyframeTrack('.position[x]', [0, 1], [0, end])]);
  const imported = new T.Mesh();
  scene.add(imported, imported.clone());
  const original = globalThis.__tideHost;
  t.after(() => {
    globalThis.__tideHost = original;
  });
  globalThis.__tideHost = {
    parseGLB(bytes) {
      assert.equal(bytes.byteLength, 12);
      return { scene, animations: [clip('run', 6), clip('idle', -6), clip('strike', 12)] };
    },
  };
  const storage = new Uint8Array(20);
  storage.set([0x67, 0x6c, 0x54, 0x46], 2);
  return { game, models, ticks, advance, scene, imported, storage, bytes: storage.subarray(2, 14) };
}

test('model clip switches, stop, disposal and resource ownership', async (t) => {
  const { models, ticks, advance, scene, imported, storage, bytes } = fixture(t);
  const external = new T.Mesh();
  await assert.rejects(models.load('bad'), /GLB bytes/);
  await assert.rejects(models.load(storage), /GLB file/);
  const hero = await models.load(bytes);
  scene.add(external);
  new T.Group().add(hero.scene);
  let releases = 0;
  imported.geometry.addEventListener('dispose', () => releases++);
  external.geometry.addEventListener('dispose', () => assert.fail('Unexpected external disposal'));
  assert.throws(() => hero.play('lost'), /Unknown animation/);
  for (let i = 0; i < 30; i++) {
    hero.play('run');
    advance(1);
  }
  assert.equal(ticks.size, 1);
  assert.ok(Math.abs(scene.position.x - 3) < 1e-5);
  hero.play('idle');
  advance(15);
  assert.equal(hero.current, 'idle');
  assert.ok(Math.abs(scene.position.x + 1.5) < 1e-5);
  hero.stop();
  assert.equal(ticks.size, 0);
  assert.equal(hero.current, undefined);
  assert.equal(scene.position.x, 0);
  hero.play('run').play('idle', { fade: 0 });
  hero.dispose();
  hero.dispose();
  assert.equal(releases, 1);
  assert.equal(scene.parent, null);
  assert.equal(ticks.size, 0);
  assert.throws(() => hero.play('idle'), /disposed/);
});

test('one-shot markers see the active pose and finish on the latest base loop', async (t) => {
  const { models, bytes, ticks, advance, scene } = fixture(t);
  const model = await models.load(bytes);
  const cues = [];
  const animator = model.animator(
    {
      attack: { clip: 'strike', once: true, speed: 2, markers: { end: 1, hit: 0.5, start: 0 } },
      rest: 'idle',
      move: 'run',
    },
    {
      fade: 0,
      onMarker(event) {
        assert.equal(animator.state, event.state);
        assert.equal(model.current, 'strike');
        cues.push([event, scene.position.x]);
      },
    },
  );
  assert.equal(animator.state, 'rest');
  assert.equal(model.current, 'idle');
  advance(1, 0.25);
  assert.equal(animator.set('rest'), false);
  assert.equal(animator.progress, 0.25);
  assert.equal(animator.trigger('attack'), true);
  advance(1, 0.25);
  assert.equal(animator.trigger('attack'), false);
  assert.equal(animator.progress, 0.5);
  assert.equal(animator.set('move'), true);
  assert.equal(animator.base, 'move');
  assert.equal(animator.state, 'attack');
  advance(1, 0.25);
  assert.deepEqual(cues, [
    [{ state: 'attack', marker: 'start', progress: 0 }, 6],
    [{ state: 'attack', marker: 'hit', progress: 0.5 }, 6],
    [{ state: 'attack', marker: 'end', progress: 1 }, 12],
  ]);
  assert.equal(animator.state, 'move');
  assert.equal(model.current, 'run');
  assert.equal(animator.progress, 0);
  assert.equal(scene.position.x, 0);
  assert.equal(ticks.size, 1);
  assert.equal(animator.trigger('attack'), true);
  advance(1, 0.5);
  assert.equal(cues.length, 6);
  model.dispose();
});

test('higher priority interrupts a blend even when the two actions share a clip', async (t) => {
  const { models, bytes, advance, scene } = fixture(t);
  const model = await models.load(bytes);
  const cues = [];
  const animator = model.animator(
    {
      move: 'run',
      rest: 'idle',
      fire: { clip: 'strike', once: true, priority: 2, markers: { ignored: 0.5 } },
      dodge: { clip: 'run', once: true, priority: 2 },
      hurt: { clip: 'strike', once: true, priority: 3, speed: 2, markers: { hurt: 0.5 } },
    },
    { initial: 'rest', fade: 0.5, onMarker: ({ marker }) => cues.push(marker) },
  );
  advance(1, 0.25);
  assert.equal(scene.position.x, -1.5);
  assert.equal(animator.trigger('fire'), true);
  assert.equal(scene.position.x, -1.5);
  advance(1, 0.25);
  assert.equal(scene.position.x, 0);
  assert.equal(animator.trigger('dodge'), false);
  assert.equal(animator.trigger('hurt'), true);
  assert.equal(animator.trigger('fire'), false);
  assert.equal(scene.position.x, 0);
  advance(1, 0.25);
  // The half-complete first blend contributes 25% rest and 25% fire.
  assert.equal(scene.position.x, 0.25 * -4.5 + 0.25 * 6 + 0.5 * 6);
  assert.deepEqual(cues, ['hurt']);
  advance(1, 0.25);
  assert.equal(animator.state, 'rest');
  assert.equal(scene.position.x, 12);
  advance(1, 0.5);
  assert.equal(scene.position.x, -3);
  assert.equal(model.animations.length, 3);
  model.dispose();
});

test('loop cues are ordered across wraps and do not repeat at exact boundaries', async (t) => {
  const { models, bytes, advance } = fixture(t);
  const model = await models.load(bytes);
  const cues = [];
  const animator = model.animator(
    { spin: { clip: 'run', speed: 10, markers: { end: 1, left: 0.5, right: 0.5, start: 0 } } },
    { onMarker: ({ marker }) => cues.push(marker) },
  );
  advance(1, 0.25);
  assert.equal(animator.progress, 0.5);
  const cycle = ['start', 'left', 'right', 'end'];
  assert.deepEqual(cues, [...cycle, ...cycle, 'start', 'left', 'right']);
  advance(1, 0.05);
  assert.equal(animator.progress, 0);
  advance(1, 0.01);
  assert.deepEqual(cues, [...cycle, ...cycle, ...cycle, 'start']);
  model.dispose();
});

test('reversing a blend restarts the incoming clock without rewinding the visible pose', async (t) => {
  const { models, bytes, advance, scene } = fixture(t);
  const model = await models.load(bytes);
  const animator = model.animator({ rest: 'idle', move: 'run' }, { fade: 0.5 });
  advance(1, 0.5);
  animator.set('move');
  advance(1, 0.25);
  assert.equal(scene.position.x, -1.5);
  animator.set('rest');
  assert.equal(animator.progress, 0);
  assert.equal(scene.position.x, -1.5);
  advance(1, 0.5);
  assert.equal(scene.position.x, -3);
  model.dispose();
  assert.equal(scene.position.x, 0);
});

test('a marker can retire its own animator without stale cues or a late return', async (t) => {
  const { models, bytes, ticks, advance } = fixture(t);
  const model = await models.load(bytes);
  const cues = [];
  const old = model.animator(
    {
      wait: 'idle',
      open: { clip: 'run', once: true, speed: 4, markers: { change: 0.5, late: 1 } },
    },
    {
      onMarker({ marker }) {
        cues.push(marker);
        model.play('run');
      },
    },
  );
  old.trigger('open');
  advance(1, 0.25);
  assert.deepEqual(cues, ['change']);
  assert.equal(old.trigger('open'), false);
  old.dispose();
  advance(1, 1.25);
  assert.equal(model.current, 'run');
  assert.equal(model.scene.position.x, 1.5);
  assert.equal(ticks.size, 1);
  model.dispose();
  assert.equal(ticks.size, 0);
});

test('a marker can interrupt a finishing action and its remaining notifications', async (t) => {
  const { models, bytes, ticks, advance } = fixture(t);
  const model = await models.load(bytes);
  const cues = [];
  const animator = model.animator(
    {
      rest: 'idle',
      hit: { clip: 'strike', once: true, markers: { react: 0.5, finish: 1 } },
      evade: { clip: 'run', once: true, priority: 1, fade: 0 },
    },
    {
      onMarker({ marker }) {
        cues.push(marker);
        animator.trigger('evade');
      },
    },
  );
  animator.trigger('hit');
  advance(1, 1);
  assert.deepEqual(cues, ['react']);
  assert.equal(animator.state, 'evade');
  assert.equal(animator.progress, 0);
  advance(1, 0.25);
  assert.equal(model.scene.position.x, 1.5);
  animator.dispose();
  animator.dispose();
  assert.equal(ticks.size, 0);
  assert.equal(animator.progress, 0.25);
  assert.equal(model.current, undefined);
  model.dispose();
});

test('reusing a model across 100 visits retains one owner and no retired listeners', async (t) => {
  const { models, bytes, ticks, advance, scene, game } = fixture(t);
  const model = await models.load(bytes);
  const levels = new Levels(game);
  const visits = [];
  let cues = 0;
  levels.add('hall', (level) => {
    level.add(scene);
    const animator = level.own(
      model.animator(
        { rest: 'idle', door: { clip: 'idle', once: true, markers: { click: 0.25 } } },
        { onMarker: () => cues++ },
      ),
    );
    visits.push(animator);
    animator.trigger('door');
  });
  for (let i = 0; i < 100; i++) {
    levels.go('hall');
    assert.equal(ticks.size, 1);
    advance(1, 0.25);
    assert.equal(cues, i + 1);
    assert.equal(visits[i].progress, 0.25);
  }
  levels.clear();
  assert.equal(ticks.size, 0);
  assert.equal(scene.parent, null);
  assert.equal(scene.position.x, 0);
  assert.equal(model.current, undefined);
  const replacement = model.animator({ move: 'run' });
  for (const old of visits) {
    assert.equal(old.set('rest'), false);
    old.dispose();
  }
  assert.equal(ticks.size, 1);
  model.dispose();
  assert.equal(ticks.size, 0);
  replacement.dispose();
  assert.throws(() => model.animator({ move: 'run' }), /disposed/);
});

test('invalid tables and commands fail before retiring or changing a running state', async (t) => {
  const { models, bytes, ticks, advance } = fixture(t);
  const model = await models.load(bytes);
  const table = { rest: 'idle', fire: { clip: 'strike', once: true } };
  const a = model.animator(table);
  const invalid = [
    [{ move: 'absent' }, {}, /Unknown animation absent/],
    [{}, {}, /initial/],
    [table, { initial: 'fire' }, /initial/],
    [table, { onMarker: true }, /onMarker/],
    [table, { fade: -1 }, /fade/],
    [{ rest: { clip: 'idle', speed: 0 } }, {}, /speed/],
    [{ rest: { clip: 'idle', priority: NaN } }, {}, /priority/],
    [{ rest: { clip: 'idle', fade: Infinity } }, {}, /fade/],
    [{ rest: { clip: 'idle', markers: { cue: 1.01 } } }, {}, /rest.cue/],
  ];
  for (const [states, options, error] of invalid)
    assert.throws(() => model.animator(states, options), error);
  assert.throws(() => a.trigger('rest'), /one-shot/);
  assert.throws(() => a.set('fire'), /looping/);
  assert.throws(() => model.play('absent'), /Unknown animation/);
  advance(1, 0.25);
  assert.equal(ticks.size, 1);
  assert.equal(a.progress, 0.25);
  assert.equal(a.trigger('fire'), true);
  model.stop();
  assert.equal(ticks.size, 0);
  assert.equal(a.trigger('fire'), false);
  model.dispose();
});
