// No Game, decoder, host globals, renderer or Rust simulation is constructed.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@tide3d/three')
      return {
        shortCircuit: true,
        url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      };
    if (context.parentURL?.endsWith('/animation.js'))
      assert.ok(
        ['./position-owner.js', './resource.js'].includes(name),
        'standalone player pulled a game dependency',
      );
    return next(name, context);
  },
});
const { AnimationPlayer } = await import('./animation.js');
hooks.deregister();

const makeClip = (name, path, end) =>
  new T.AnimationClip(name, 1, [new T.NumberKeyframeTrack(path, [0, 1], [0, end])]);

test('standalone playback borrows its root and attachments, blends loops, and emits cues by supplied time', () => {
  const parent = new T.Group();
  const model = new T.Mesh();
  const hand = new T.Bone();
  hand.name = 'hand';
  model.add(hand);
  parent.add(model);
  model.geometry.addEventListener('dispose', () => assert.fail('disposed borrowed geometry'));
  const clips = [
    makeClip('raise', 'hand.position[y]', 4),
    makeClip('lower', 'hand.position[y]', -4),
  ];
  const player = new AnimationPlayer(model, clips);
  const lantern = new T.Group();
  player.mount('hand', lantern);
  player.play('raise').update(0.5);
  assert.equal(lantern.getWorldPosition(new T.Vector3()).y, 2);
  player.play('lower', { fade: 0.5 }).update(0.25);
  assert.equal(hand.position.y, 1);
  const markers = [];
  player.animator(
    { loop: { clip: 'raise', markers: { bell: 0.5 } } },
    {
      onMarker: ({ marker }) => {
        markers.push(marker);
        assert.throws(() => player.update(1), /Recursive/);
      },
    },
  );
  for (const delta of [NaN, -1, Infinity, undefined])
    assert.throws(() => player.update(delta), /seconds/);
  player.update(0);
  assert.deepEqual(markers, []);
  player.update(2.5);
  assert.deepEqual(markers, ['bell', 'bell', 'bell']);
  player.dispose();
  player.dispose();
  assert.equal(hand.position.y, 0);
  assert.equal(lantern.parent, null);
  assert.equal(model.parent, parent);
  assert.throws(() => player.update(1), /disposed/);
  assert.throws(() => player.bone('hand'), /disposed/);
});

test('an inactive or retired player cannot take the active player down with it', () => {
  const root = new T.Group();
  const clips = [makeClip('turn', '.rotation[y]', 2)];
  const a = new AnimationPlayer(root, clips);
  const b = new AnimationPlayer(root, clips);
  a.play('turn').update(0.5);
  assert.throws(() => b.play('turn'), /already has a player/);
  a.stop();
  b.play('turn').update(0.25);
  a.dispose();
  assert.equal(root.rotation.y, 0.5);
  b.update(0.25);
  assert.equal(root.rotation.y, 1);
  b.dispose();
});
