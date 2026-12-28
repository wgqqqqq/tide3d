// Optional full-course test. Set TIDE_HILL_DIR to a trusted local upstream checkout.
// This tests keyboard input and gameplay only. The interactive runners verify presentation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createDriver } from './race-drive.js';

test('keyboard edges are released on pause and finish, including a held steering key', () => {
  const points = [0, 5, 10].map((s) => ({ s, tangentX: 0, tangentZ: 1 }));
  const spline = {
    getAllSamples: () => points,
    projectFrenet: () => ({ s: 0 }),
    getSampleAtS: () => ({ x: 2, z: 4 }),
  };
  const state = { pos: { x: 0, z: 0 }, speedMs: 0, heading: 0, steer: 0 };
  const vehicle = { state, car: { wheelbase: 2.6, maxSteerAngle: 0.6 } };
  const timer = { state: 'countdown_1' };
  const edges = [];
  const drive = createDriver({ timer, vehicle }, spline, (...edge) => edges.push(edge));
  drive();
  assert.deepEqual(edges, []);
  timer.state = 'running';
  drive();
  drive();
  drive.release();
  drive.release();
  const keys = [
    ['ArrowLeft', true],
    ['ArrowUp', true],
    ['ArrowLeft', false],
    ['ArrowUp', false],
  ];
  assert.deepEqual(edges, keys);
  drive();
  timer.state = 'finished';
  drive();
  assert.deepEqual(edges, [...keys, ...keys]);
});

const repo = process.env.TIDE_HILL_DIR;
test(
  'original Borbera Sprint from countdown to finish, then replay exactly the same key edges',
  {
    skip: repo ? false : 'set TIDE_HILL_DIR to a trusted Hillclimb checkout',
  },
  async (t) => {
    const git = (...args) =>
      execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    assert.equal(git('rev-parse', 'HEAD'), 'd96aff341aef9ce7e31f3fe7f741f42d114af35a');
    assert.equal(git('status', '--porcelain'), '');
    const { build } = createRequire(new URL('../native/package.json', import.meta.url))('esbuild');
    const bundle = await build({
      stdin: {
        contents: `
        export { Engine } from '@/game/Engine';
        export { TrackSpline } from '@/game/track/TrackSpline';
        export { getStageDef } from '@/game/track/stages';
        export { DEFAULT_CAR_ID } from '@/game/vehicle/cars';
      `,
        resolveDir: resolve('.'),
      },
      alias: { '@': resolve(repo, 'src'), three: resolve('target/tide3d-three/three.core.js') },
      format: 'iife',
      globalName: 'upstream',
      write: false,
      bundle: true,
    });
    const window = new EventTarget();
    const host = { window };
    runInNewContext(bundle.outputFiles[0].text, host);
    const { Engine, TrackSpline, getStageDef, DEFAULT_CAR_ID } = host.upstream;
    const spline = new TrackSpline(getStageDef('borbera-sprint'));
    const engine = new Engine(DEFAULT_CAR_ID);
    engine.setSpline(spline);
    t.after(() => engine.destroy());
    const edges = [];
    function send(code, down) {
      window.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { code }));
    }

    function run(replay) {
      let tick = 0;
      let cursor = 0;
      let result;
      let offset = 0;
      let state;
      engine.onFinish((seconds, splits) => {
        assert.equal(result, undefined, 'duplicate finish');
        result = { seconds, splits: Array.from(splits, ({ timeSeconds }) => timeSeconds) };
      });
      // Use the upstream headless audio path. The keyboard listeners have already bound.
      host.window = undefined;
      engine.startCountdown();
      host.window = window;
      assert.equal(engine.timer.state, 'countdown_3');
      assert.equal(engine.timer.splits.length, 0);
      const drive = createDriver(engine, spline, (code, down) => {
        edges.push({ tick, code, down });
        send(code, down);
      });
      for (; tick < 60 * 600; ++tick) {
        if (replay) {
          while (edges[cursor]?.tick === tick) {
            const edge = edges[cursor++];
            send(edge.code, edge.down);
          }
        } else {
          drive();
        }
        if (result) break;
        state = engine.update(1 / 60);
        const p = spline.projectFrenet(state.pos.x, state.pos.z, state.currentS);
        offset = Math.max(offset, Math.abs(p.t));
      }
      assert.ok(result, 'no finish after 10 simulated minutes');
      assert.equal(state.runState, 'finished');
      assert.equal(state.respawnCount, 0);
      assert.equal(state.totalPenaltySeconds, 0);
      assert.equal(result.splits.length, 4);
      assert.equal(result.splits.at(-1), result.seconds);
      assert.deepEqual(
        Array.from(engine.timer.splits, (s) => s.s),
        Array.from(spline.stage.checkpoints),
      );
      assert.equal(engine.recorder.getFrameCount(), engine.timer.stepCount);
      assert.ok(offset < 2);
      assert.ok(state.currentS >= spline.stage.checkpoints.at(-1));
      const { throttle, steer, brake } = engine.input.getAxes();
      assert.deepEqual([throttle, steer, brake], [0, 0, 0]);
      if (replay) assert.equal(cursor, edges.length);
      return { ...result, ticks: tick, maxOffset: offset, timedSteps: engine.timer.stepCount };
    }
    const original = run(false);
    assert.deepEqual(
      new Set(edges.map((e) => e.code)),
      new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']),
    );
    assert.deepEqual(run(true), original);
    assert.equal(git('status', '--porcelain'), '');
    t.diagnostic(JSON.stringify({ ...original, edges: edges.length }));
  },
);
