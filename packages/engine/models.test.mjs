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
  const game = { scene: new T.Scene() };
  const models = new Models((sample) => {
    ticks.add(sample);
    return () => ticks.delete(sample);
  });
  const advance = (n = 1, delta = 1 / 60) => {
    for (let i = 0; i < n; i++) {
      for (const fn of [...ticks]) if (ticks.has(fn)) fn(delta);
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

async function rig(t) {
  const state = fixture(t);
  const bones = {};
  for (const name of ['leg', 'spine', 'hand', 'head']) {
    const joint = new T.Bone();
    joint.name = name;
    bones[name] = joint;
  }
  state.scene.add(bones.leg, bones.spine, bones.head);
  bones.spine.add(bones.hand);
  const track = (path, value) => new T.NumberKeyframeTrack(path, [0, 1], [0, value]);
  const actions = [
    new T.AnimationClip('Run', 1, [
      track('leg.position[x]', 4),
      track('spine.position[x]', 8),
      track('hand.position[y]', 16),
      track('hand.position[z]', 32),
    ]),
    new T.AnimationClip('Hit', 1, [
      track('leg.position[x]', 40),
      track('spine.position[x]', 80),
      track('hand.position[y]', 160),
    ]),
    new T.AnimationClip('Stop', 1, [track('leg.position[x]', -4), track('spine.position[x]', -8)]),
  ];
  globalThis.__tideHost.parseGLB = () => ({ scene: state.scene, animations: actions });
  return { ...state, ...bones, model: await state.models.load(state.bytes) };
}

test('a masked shot fades over a live loop, even with partial tracks and a wrap', async (t) => {
  const { model, ticks, advance, leg, spine, hand } = await rig(t);
  const cues = [];
  const anim = model.animator(
    {
      run: { clip: 'Run', markers: { step: 0.5 } },
      shoot: { clip: 'Hit', once: true, mask: 'spine', fade: 0.5, markers: { fire: 0.25 } },
    },
    { onMarker: ({ marker }) => cues.push([marker, hand.position.y]) },
  );
  const pose = () => [leg.position.x, spine.position.x, hand.position.y, hand.position.z];
  advance(1, 0.25);
  assert.deepEqual(pose(), [1, 2, 4, 8]);
  assert.ok(anim.trigger('shoot'));
  assert.deepEqual(pose(), [1, 2, 4, 8]);
  advance(1, 0.25);
  assert.deepEqual(pose(), [2, 12, 24, 16]);
  advance(1, 0.25);
  assert.deepEqual(pose(), [3, 40, 80, 24]);
  advance(1, 0.5);
  assert.equal(anim.state, 'run');
  assert.equal(anim.progress, 0.25);
  assert.deepEqual(pose(), [1, 80, 160, 8]);
  advance(1, 0.25);
  assert.deepEqual(pose(), [2, 42, 84, 16]);
  advance(1, 0.25);
  assert.deepEqual(pose(), [3, 6, 12, 24]);
  assert.deepEqual(cues, [
    ['fire', 24],
    ['step', 84],
  ]);
  assert.equal(model.animations[1].tracks.length, 3);
  assert.equal(ticks.size, 1);
  anim.trigger('shoot');
  advance(1, 0.25);
  anim.dispose();
  assert.equal(ticks.size, 0);
  assert.deepEqual(pose(), [0, 0, 0, 0]);
  model.dispose();
});

test('base changes underneath an overlay and priority can interrupt across masks and full-body states', async (t) => {
  const { model, advance, leg, spine, hand } = await rig(t);
  const cues = [];
  const anim = model.animator(
    {
      run: 'Run',
      idle: 'Stop',
      shoot: { clip: 'Hit', once: true, mask: 'spine', markers: { late: 0.75 } },
      wrist: { clip: 'Hit', once: true, mask: 'hand', priority: 1, fade: 0.5 },
      fall: { clip: 'Hit', once: true, priority: 2 },
    },
    { fade: 0, onMarker: ({ marker }) => cues.push(marker) },
  );
  assert.ok(anim.trigger('shoot'));
  advance(1, 0.25);
  assert.ok(anim.set('idle'));
  advance(1, 0.25);
  assert.equal(anim.state, 'shoot');
  assert.equal(anim.base, 'idle');
  assert.equal(leg.position.x, -1);
  assert.equal(spine.position.x, 40);
  assert.ok(anim.trigger('wrist'));
  assert.equal(anim.trigger('shoot'), false);
  advance(1, 0.25);
  assert.equal(leg.position.x, -2);
  assert.equal(spine.position.x, 28);
  assert.equal(hand.position.y, 80);
  assert.ok(anim.trigger('fall'));
  assert.equal(anim.trigger('wrist'), false);
  advance(1, 0.25);
  assert.deepEqual([leg.position.x, spine.position.x, hand.position.y], [10, 20, 40]);
  assert.deepEqual(cues, []);
  model.dispose();
});

test('invalid masks do not replace the previous animator', async (t) => {
  const { model, advance } = await rig(t);
  const anim = model.animator({ move: 'Run' });
  for (const [mask, once, error] of [
    ['nope', true, /Unknown bone/],
    ['head', true, /No animation tracks/],
    ['spine', false, /one-shot/],
  ]) {
    assert.throws(() => model.animator({ move: 'Run', bad: { clip: 'Hit', once, mask } }), error);
  }
  advance(1, 0.25);
  assert.equal(anim.progress, 0.25);
  model.dispose();
});

test('mounts follow animated joints, release on level exit and respect reparenting and resource ownership', async (t) => {
  const { model, game, advance, hand, spine } = await rig(t);
  const tool = new T.Mesh();
  tool.geometry.addEventListener('dispose', () => assert.fail('external object disposed'));
  tool.position.set(0.1, 0.2, 0.3);
  assert.equal(model.bone('hand'), hand);
  assert.throws(() => model.mount('nope', tool), /Unknown bone/);
  assert.throws(() => model.mount('hand', spine), /ancestor/);
  assert.throws(() => model.mount('hand', {}), /Object3D/);
  const levels = new Levels(game);
  levels.add('lab', (level) => {
    level.own(model.mount('hand', tool));
    level.own(model.animator({ move: 'Run' }));
  });
  levels.go('lab');
  advance(1, 0.25);
  assert.deepEqual(tool.getWorldPosition(new T.Vector3()).toArray(), [2.1, 4.2, 8.3]);
  levels.clear();
  assert.equal(tool.parent, null);
  const old = model.mount('hand', tool);
  const next = model.mount('hand', tool);
  old.dispose();
  assert.equal(tool.parent, hand);
  game.scene.add(tool);
  next.dispose();
  assert.equal(tool.parent, game.scene);
  const final = model.mount('spine', tool);
  model.dispose();
  assert.equal(tool.parent, null);
  final.dispose();
  assert.throws(() => model.bone('hand'), /disposed/);
});

test('cloning a skinned model shares assets but keeps sockets, skeletons and players local', async (t) => {
  const { models, bytes, scene, advance, ticks } = fixture(t);
  const skin = new T.SkinnedMesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  const wrist = new T.Bone();
  wrist.name = 'wrist';
  scene.add(skin, wrist);
  skin.bind(new T.Skeleton([wrist]));
  const clip = new T.AnimationClip('Run', 1, [
    new T.NumberKeyframeTrack('wrist.position[x]', [0, 1], [0, 4]),
  ]);
  globalThis.__tideHost.parseGLB = () => ({ scene, animations: [clip] });
  const pilot = await models.load(bytes);
  const tool = new T.Mesh();
  pilot.mount('wrist', tool);
  const copy = pilot.clone();
  const second = copy.scene.getObjectByProperty('isSkinnedMesh', true);
  assert.notEqual(copy.bone('wrist'), wrist);
  assert.equal(copy.bone('wrist').children.length, 0);
  assert.equal(second.geometry, skin.geometry);
  assert.equal(second.material, skin.material);
  assert.equal(copy.animations[0], clip);
  assert.notEqual(second.skeleton, skin.skeleton);
  assert.equal(second.skeleton.bones[0], copy.bone('wrist'));
  assert.notEqual(second.skeleton.boneInverses[0], skin.skeleton.boneInverses[0]);
  let released = 0;
  skin.geometry.addEventListener('dispose', () => released++);
  skin.material.addEventListener('dispose', () => released++);
  copy.play('Run');
  advance(1, 0.25);
  assert.equal(wrist.position.x, 0);
  assert.equal(copy.bone('wrist').position.x, 1);
  pilot.dispose();
  assert.equal(tool.parent, null);
  assert.equal(released, 0);
  assert.throws(() => pilot.clone(), /disposed/);
  advance(1, 0.25);
  assert.equal(copy.bone('wrist').position.x, 2);
  const third = copy.clone();
  copy.dispose();
  assert.equal(released, 0);
  assert.equal(ticks.size, 0);
  third.dispose();
  third.dispose();
  assert.equal(released, 2);
});

test('named tracks run independent clocks, markers, weights and natural completions', async (t) => {
  const { model, advance, leg, hand, spine } = await rig(t);
  const events = [];
  const a = model.animator(
    {
      run: { clip: 'Run', markers: { step: 0.25 } },
      raise: {
        clip: 'Hit',
        once: true,
        mask: 'spine',
        layer: 'upper',
        speed: 2,
        markers: { lift: 0.5 },
      },
      kick: { clip: 'Hit', once: true, mask: 'leg', layer: 'lower', markers: { kick: 0.25 } },
      stamp: { clip: 'Hit', once: true, mask: 'leg', layer: 'lower' },
    },
    {
      fade: 0,
      onMarker: (e) => events.push(e.marker),
      onFinish: (name) => events.push(name + ' done'),
    },
  );
  assert.equal(a.trigger('kick'), true);
  assert.equal(a.trigger('raise'), true);
  assert.equal(a.trigger('stamp'), false);
  advance(1, 0.25);
  assert.equal(a.progressOf('kick'), 0.25);
  assert.equal(a.progressOf('raise'), 0.5);
  assert.equal(a.progressOf('run'), 0.25);
  assert.equal(a.state, 'raise');
  assert.deepEqual(
    [leg.position.x, spine.position.x, hand.position.y, hand.position.z],
    [10, 40, 80, 8],
  );
  advance(1, 0.25);
  assert.equal(a.progressOf('raise'), undefined);
  assert.equal(a.state, 'kick');
  assert.deepEqual(
    [leg.position.x, spine.position.x, hand.position.y, hand.position.z],
    [20, 4, 8, 16],
  );
  advance(1, 0.5);
  assert.equal(a.state, 'run');
  assert.deepEqual(events, ['step', 'lift', 'kick', 'raise done', 'kick done']);
  model.dispose();
  assert.equal(a.progressOf('run'), undefined);
});

test('later layers replace only shared tracks, including partial fade weights', async (t) => {
  const { model, advance, leg, hand, spine } = await rig(t);
  const a = model.animator(
    {
      run: 'Run',
      pose: { clip: 'Hit', once: true, mask: 'spine', layer: 'torso' },
      grip: { clip: 'Hit', once: true, mask: 'hand', layer: 'hand', fade: 0.5, speed: 2 },
    },
    { fade: 0 },
  );
  a.trigger('grip');
  a.trigger('pose');
  advance(1, 0.25);
  assert.deepEqual(
    [leg.position.x, spine.position.x, hand.position.y, hand.position.z],
    [1, 20, 60, 8],
  );
  advance(1, 0.25);
  assert.deepEqual(
    [leg.position.x, spine.position.x, hand.position.y, hand.position.z],
    [2, 40, 160, 16],
  );
  advance(1, 0.25);
  assert.deepEqual(
    [leg.position.x, spine.position.x, hand.position.y, hand.position.z],
    [3, 60, 140, 24],
  );
  model.dispose();
});

test('full body interrupts every channel atomically and never finishes cancelled takes', async (t) => {
  const { model, advance } = await rig(t);
  const events = [];
  const a = model.animator(
    {
      run: 'Run',
      arm: { clip: 'Hit', once: true, mask: 'hand', layer: 'arm', priority: 3 },
      leg: { clip: 'Hit', once: true, mask: 'leg', layer: 'leg', priority: 1 },
      weak: { clip: 'Hit', once: true, priority: 2 },
      strong: { clip: 'Hit', once: true, priority: 4 },
    },
    { onFinish: (name) => events.push(name) },
  );
  a.trigger('arm');
  a.trigger('leg');
  advance(1, 0.25);
  assert.equal(a.trigger('weak'), false);
  assert.equal(a.progressOf('leg'), 0.25);
  assert.equal(a.progressOf('arm'), 0.25);
  assert.equal(a.trigger('strong'), true);
  assert.equal(a.progressOf('leg'), undefined);
  assert.equal(a.progressOf('arm'), undefined);
  assert.equal(a.trigger('arm'), false);
  advance(1, 1);
  assert.deepEqual(events, ['strong']);
  model.dispose();
});

test('completion callbacks can retire parallel layers without stale events', async (t) => {
  const { model, advance, ticks } = await rig(t);
  const events = [];
  const a = model.animator(
    {
      run: 'Run',
      arm: { clip: 'Hit', once: true, mask: 'hand', layer: 'arm' },
      leg: { clip: 'Hit', once: true, mask: 'leg', layer: 'leg', markers: { stale: 1 } },
    },
    {
      onFinish: (name) => {
        events.push(name);
        model.dispose();
      },
      onMarker: () => events.push('stale'),
    },
  );
  a.trigger('arm');
  a.trigger('leg');
  advance(1, 1);
  assert.deepEqual(events, ['arm']);
  assert.equal(ticks.size, 0);
  assert.equal(a.state, 'leg');
});

test('invalid layer and finish callback declarations leave the old animator live', async (t) => {
  const { model, advance } = await rig(t);
  const a = model.animator({ run: 'Run' });
  for (const bad of [
    { clip: 'Hit', layer: 'arm', once: true },
    { clip: 'Hit', layer: '', mask: 'hand', once: true },
    { clip: 'Hit', layer: 2, mask: 'hand', once: true },
  ])
    assert.throws(() => model.animator({ run: 'Run', bad }), /layer/);
  assert.throws(() => model.animator({ run: 'Run' }, { onFinish: true }), /onFinish/);
  advance(1, 0.25);
  assert.equal(a.progress, 0.25);
  model.dispose();
});

async function chain(t) {
  const { scene, models, bytes, advance } = fixture(t);
  const joints = ['shoulder', 'elbow', 'wrist'].map((name) => {
    const b = new T.Bone();
    b.name = name;
    return b;
  });
  const [shoulder, elbow, wrist] = joints;
  scene.add(shoulder);
  shoulder.add(elbow);
  elbow.add(wrist);
  elbow.position.x = wrist.position.x = 1;
  const model = await models.load(bytes);
  const point = (bone = wrist) => bone.getWorldPosition(new T.Vector3());
  return { scene, model, shoulder, elbow, wrist, point, advance };
}

test('two-bone reach handles parent rotation, uniform scale, pole, resets and unreachable targets', async (t) => {
  const { scene, model, shoulder, elbow, point } = await chain(t);
  scene.position.set(2, -3, 5);
  scene.rotation.set(0.7, -0.3, 0.2);
  scene.scale.setScalar(2);
  const start = point(),
    goal = new T.Vector3(2, -3, 7),
    pole = new T.Vector3(2, 0, 5);
  assert.equal(model.reach('wrist', goal, { pole }), true);
  assert.ok(point().distanceTo(goal) < 1e-6);
  assert.ok(point(elbow).y > -1.5);
  assert.ok(Math.abs(point().distanceTo(point(elbow)) - 2) < 1e-6);
  assert.ok(Math.abs(point(shoulder).distanceTo(point(elbow)) - 2) < 1e-6);
  assert.equal(model.reach('wrist', new T.Vector3(12, -3, 5)), false);
  assert.ok(point().distanceTo(new T.Vector3(6, -3, 5)) < 1e-6);
  model.resetReach();
  assert.ok(point().distanceTo(start) < 1e-6);
  model.dispose();
});

test('a collapsed goal, collinear pole and short target preserve both joint lengths', async (t) => {
  const { model, point, wrist } = await chain(t);
  const target = new T.Vector3();
  assert.ok(model.reach('wrist', target, { pole: target }));
  assert.ok(point().length() < 1e-6);
  model.resetReach();
  wrist.position.x = 0.5;
  assert.equal(model.reach('wrist', target), false);
  assert.ok(Math.abs(point().length() - 0.5) < 1e-6);
  assert.throws(() => model.reach('elbow', target), /three bones/);
  assert.throws(() => model.reach('wrist', new T.Vector3(NaN, 0, 0)), /finite/);
  wrist.position.x = 0;
  assert.throws(() => model.reach('wrist', target), /limb lengths/);
  model.dispose();
});

test('IK is applied after animation and never accumulates into the next sampled pose', async (t) => {
  const { model, point, advance } = await chain(t);
  model.play('run');
  advance(1, 0.25);
  assert.ok(model.reach('wrist', new T.Vector3(1.5, 1, 0)));
  advance(1, 0.25);
  assert.ok(point().distanceTo(new T.Vector3(5, 0, 0)) < 1e-6);
  model.reach('wrist', new T.Vector3(3, 0, 1));
  model.stop();
  assert.ok(point().distanceTo(new T.Vector3(2, 0, 0)) < 1e-6);
  model.dispose();
});

test('an action starting after an IK solve records the original bind pose', async (t) => {
  const { scene, bytes, models } = fixture(t);
  const [root, joint, wrist] = ['root', 'joint', 'wrist'].map((name) =>
    Object.assign(new T.Bone(), { name }),
  );
  scene.add(root);
  root.add(joint);
  joint.add(wrist);
  joint.position.x = wrist.position.x = 1;
  const clip = new T.AnimationClip('rest', 1, [
    new T.QuaternionKeyframeTrack('root.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
  ]);
  globalThis.__tideHost.parseGLB = () => ({ scene, animations: [clip] });
  const model = await models.load(bytes);
  model.reach('wrist', new T.Vector3(1, 1, 0), { pole: new T.Vector3(0, 2, 0) });
  assert.ok(root.quaternion.angleTo(new T.Quaternion()) > 1);
  model.play('rest');
  model.stop();
  assert.equal(root.quaternion.angleTo(new T.Quaternion()), 0);
  model.dispose();
});

test('explicit loader clock rejects double stepping and fences retired subscriptions', async (t) => {
  const { scene, bytes } = fixture(t);
  const manual = await new Models().load(bytes);
  manual.play('run').update(0.25);
  assert.equal(scene.position.x, 1.5);
  manual.dispose();
  const subscriptions = [];
  const model = await new Models((sample) => {
    subscriptions.push(sample);
    return () => {};
  }).load(bytes);
  model.play('run');
  assert.throws(() => model.update(0.1), /already supplied/);
  model.stop().play('idle');
  subscriptions[0](0.5);
  assert.equal(scene.position.x, 0);
  subscriptions[1](0.5);
  assert.equal(scene.position.x, -3);
  model.dispose();
  subscriptions[1](0.5);
  assert.equal(scene.position.x, 0);
});

test('a broken subscription and geometry disposer cannot strand a clone or other resources', async (t) => {
  const { scene, imported, bytes } = fixture(t);
  let sample;
  const model = await new Models((tick) => {
    sample = tick;
    return () => {
      throw Error('Broken subscription');
    };
  }).load(bytes);
  const copy = model.clone();
  const parent = new T.Group();
  parent.add(scene, copy.scene);
  const released = [];
  imported.geometry.addEventListener('dispose', () => {
    released.push('geometry');
    throw Error('Broken geometry listener');
  });
  imported.material.addEventListener('dispose', () => released.push('material'));
  model.play('run');
  sample(0.5);
  assert.throws(() => model.dispose(), AggregateError);
  sample(0.5);
  assert.equal(scene.position.x, 0);
  assert.equal(scene.parent, null);
  assert.deepEqual(released, []);
  assert.throws(() => copy.dispose(), AggregateError);
  copy.dispose();
  model.dispose();
  assert.equal(parent.children.length, 0);
  assert.deepEqual(released, ['geometry', 'material']);
});

test('dispose revokes the clock and releases the root even when restoring its position throws', async (t) => {
  const { models, bytes, ticks, scene, advance } = fixture(t);
  const model = await models.load(bytes);
  model.play('run');
  advance(1, 0.5);
  const [stale] = ticks;
  Object.defineProperty(scene.position, 'x', { writable: false });
  assert.throws(() => model.dispose(), AggregateError);
  assert.equal(ticks.size, 0);
  Object.defineProperty(scene.position, 'x', { writable: true });
  const next = await models.load(bytes);
  next.play('idle');
  advance(1, 0.25);
  assert.equal(scene.position.x, -1.5);
  stale(0.5);
  model.stop();
  assert.equal(scene.position.x, -1.5);
  next.dispose();
});

test('imported resources cannot be taken by a level while the model or a clone is live', async (t) => {
  const { models, bytes, game, scene, imported } = fixture(t);
  const skin = new T.SkinnedMesh();
  const joint = new T.Bone();
  scene.add(skin, joint);
  skin.bind(new T.Skeleton([joint]));
  const map = new T.Texture();
  imported.material.map = map;
  const shared = [imported.geometry, imported.material, map];
  const disposed = [];
  shared.forEach((item, i) => item.addEventListener('dispose', () => disposed.push(i)));
  const model = await models.load(bytes);
  const clone = model.clone();
  const levels = new Levels(game);
  levels.add('workshop', (level) => {
    for (const item of shared) assert.throws(() => level.own(item), /already has an owner/);
    const rig = clone.scene.getObjectByProperty('isSkinnedMesh', true).skeleton;
    assert.throws(() => level.own(rig), /already has an owner/);
  });
  levels.go('workshop');
  levels.clear();
  model.dispose();
  assert.deepEqual(disposed, []);
  levels.go('workshop');
  levels.clear();
  assert.deepEqual(disposed, []);
  clone.dispose();
  assert.deepEqual(disposed, [0, 1, 2]);
});

test('a late texture conflict does not release the other owner or claim earlier model resources', async (t) => {
  const { models, bytes, game, imported } = fixture(t);
  const levels = new Levels(game);
  const texture = new T.Texture();
  imported.material.map = texture;
  let released = 0;
  texture.addEventListener('dispose', () => released++);
  imported.geometry.addEventListener('dispose', () => released++);
  let room;
  levels.add('workshop', (level) => {
    room = level;
    level.own(texture);
  });
  levels.go('workshop');
  await assert.rejects(models.load(bytes), /already has an owner/);
  assert.equal(released, 0);
  room.own(imported.geometry);
  levels.clear();
  assert.equal(released, 2);
});
