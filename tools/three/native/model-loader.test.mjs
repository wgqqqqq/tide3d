import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { bundleGame } from './game-bundle.mjs';

test('bundled diver and skinned fish use one r188 graph and independent mixers', async (t) => {
  await mkdir('target', { recursive: true });
  const dir = await mkdtemp(resolve('target', 'glb-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = join(dir, 'play.ts');
  await writeFile(
    entry,
    `
    import * as T from '@tide3d/three';
    import {Game} from '@tide3d/engine';
    import suit from '../../examples/tide-vault/diver.glb';
    import reef from '../../examples/data/reef-crowd.glb';
    const game=new Game({scene:new T.Scene(),camera:new T.PerspectiveCamera()});
    globalThis.loaded=Promise.all([suit,reef].map(async bytes=>{
      const model=await game.models.load(bytes);
      if(!(model.scene instanceof T.Group)) throw Error('Duplicate Three core');
      return model;
    }));
    globalThis.game=game;
  `,
  );
  const { bundle } = await bundleGame(entry);
  const context = { __tideHost: {} };
  runInNewContext(bundle.toString(), context);
  const [diver, fish] = await context.loaded;
  assert.deepEqual(
    Array.from(diver.animations, (c) => c.name),
    ['Idle', 'Walk', 'Celebrate'],
  );
  assert.ok(fish.scene.getObjectByProperty('isSkinnedMesh', true));
  const boot = diver.scene.getObjectByName('HipRight');
  const bone = fish.scene.getObjectByName('spine_3');
  const before = bone.quaternion.clone();
  // Reuse the game's public tick subscription with a controlled clock in this
  // loader test. Full integration exercises the fixed-step Rust backend.
  const updates = new Set();
  context.game.onTick = (fn) => {
    updates.add(fn);
    return () => updates.delete(fn);
  };
  diver.play('Walk');
  fish.play('Swim');
  for (const tick of updates) tick({ delta: 1 / 12 });
  assert.ok(Math.abs(boot.rotation.x) > 0.2);
  assert.ok(before.angleTo(bone.quaternion) > 0.001);
  diver.dispose();
  fish.dispose();
  assert.equal(updates.size, 0);
});

test('the game host diagnoses external GLB dependencies and unsupported native images', async (t) => {
  await mkdir('target', { recursive: true });
  const dir = await mkdtemp(resolve('target', 'glb-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = join(dir, 'model.ts');
  await writeFile(
    entry,
    'globalThis.load = bytes => __tideHost.parseGLB(Uint8Array.from(bytes).buffer);',
  );
  const { bundle } = await bundleGame(entry);
  const context = { __tideHost: { native: true } };
  runInNewContext(bundle.toString(), context);
  const document = (resources) => {
    const text = JSON.stringify({ asset: { version: '2.0' }, scenes: [{}], ...resources });
    const json = text.padEnd(Math.ceil(text.length / 4) * 4, ' ');
    const bytes = Buffer.alloc(20 + json.length);
    bytes.write('glTF');
    bytes.writeUInt32LE(2, 4);
    bytes.writeUInt32LE(bytes.length, 8);
    bytes.writeUInt32LE(json.length, 12);
    bytes.write('JSON', 16);
    bytes.write(json, 20);
    return bytes;
  };
  await assert.rejects(
    context.load(document({ buffers: [{ uri: 'other.bin', byteLength: 4 }] })),
    /TIDE_GLB_EXTERNAL/,
  );
  await assert.rejects(
    context.load(document({ images: [{ bufferView: 0, mimeType: 'image/png' }] })),
    /TIDE_GLB_NATIVE/,
  );
  assert.ok((await context.load(document({}))).scene.isGroup);
});
