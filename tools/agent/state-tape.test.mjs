import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { bundleGame } from '../three/native/game-bundle.mjs';

// Run fresh copies of a small game with the real SDK. The renderer probe
// observes the state that Game.render publishes, including temporary overlays.
test('visual tape replays ordered scene and panel changes without stepping gameplay', async (t) => {
  await mkdir('target', { recursive: true });
  const dir = await mkdtemp('target/state-tape-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = join(dir, 'main.js');
  await writeFile(
    entry,
    `
    import { Game, GamePanel, ui } from '@tide3d/engine';
    import { Scene, PerspectiveCamera, PointLight, Mesh, MeshStandardMaterial,
      InstancedMesh, BoxGeometry, Matrix4 } from '@tide3d/three';
    const scene = new Scene(), camera = new PerspectiveCamera();
    const game = new Game({ scene, camera, systems: [ui] });
    const panel = new GamePanel(3, 2);
    game.ui.mount(panel);
    const light = new PointLight(), material = new MeshStandardMaterial();
    const group = new Mesh(new BoxGeometry(), material);
    const batch = new InstancedMesh(group.geometry, material, 2);
    group.add(batch);
    scene.add(group, light);
    let remove;
    game.onTick(({ tick }) => {
      if (tick === 1) {
        group.visible = false;
        group.rotation.y = 0.3;
        batch.count = 1;
        batch.setMatrixAt(1, new Matrix4().makeTranslation(7, 0, 0));
        batch.instanceMatrix.needsUpdate = true;
      } else if (tick === 2) {
        group.visible = true;
        batch.count = 2;
        material.emissive.setHex(0x117700);
        light.intensity = 3;
        camera.zoom = 2;
        camera.updateProjectionMatrix();
        remove = game.ui.mount(new GamePanel(2, 2).rect(0, 0, 1, 1, 0xabcdef));
      } else remove();
      panel.clear().rect(1, 1, 2, 1, tick === 3 ? 0x112233 : 0x334455);
    });
    game.start();
    globalThis.read = () => JSON.stringify([
      group.visible, group.quaternion, light.intensity, camera.projectionMatrix.elements,
      batch.material.emissive, batch.count, batch.instanceMatrix.version,
      ...batch.instanceMatrix.array.subarray(0, batch.count * 16),
      ...scene.children.slice(2).map(m => [m.material.map.version, ...m.material.map.image.data]),
    ]);
  `,
  );
  const { bundle } = await bundleGame(entry, {
    before: ['tools/agent/seed.js', 'tools/agent/state-tape.js'],
  });
  function start(stateTape, seed = 42) {
    const context = { performance, __tideConfig: { ticks: 3, seed, stateTape } };
    runInNewContext(bundle.toString(), context);
    const game = context.__tideGame;
    return { game, tape: context.__tideStateTape?.(game), read: context.read };
  }
  function run(stateTape) {
    const { game, tape, read } = start(stateTape);
    const views = [];
    for (let tick = 1; tick <= 3; tick++) {
      if (tape?.playing) tape.apply(tick);
      else {
        game.step();
        tape?.capture(tick);
      }
      game.render({
        render() {
          views.push(read());
        },
      });
    }
    assert.equal(game.tick, tape?.playing ? 0 : 3);
    return { views, stats: tape?.finish() };
  }
  const a = run();
  assert.equal(a.stats, undefined);
  const { views, stats } = run('record');
  assert.deepEqual(views, a.views);
  assert.deepEqual([stats.mounts, stats.unmounts, stats.paints, stats.repaints], [1, 1, 3, 1]);
  assert.deepEqual(run(stats.data).views, a.views);
  assert.throws(() => start(stats.data, 99), /initialized scene/);
  assert.throws(() => start(stats.data).tape.apply(2), /Unexpected playback tick/);
  const { game, tape } = start('record');
  game.step();
  game.scene.remove(game.scene.children[0]);
  assert.throws(() => tape.capture(1), /fixed topology/);
});
