import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { makePilot } from './ox-live-pilot.js';

function fixture() {
  const edges = [];
  const race = {
    state: 'countdown',
    player: Object.freeze({ progressS: 0, hintIdx: 0, finishTime: null }),
  };
  const bike = { yaw: 0, speed: 3, onGround: true, pos: { x: 0, z: 0 }, vel: { x: 0, z: 3 } };
  const track = {
    samples: [{ p: { x: 0, z: 9 } }],
    sampleIndexAtS: () => 0,
    lateralOffset: () => 0,
    curvatureAhead: () => 0,
  };
  const pilot = makePilot({ input: { steer: 0 }, track, playerBike: bike, race }, (...evt) =>
    edges.push(evt),
  );
  return { edges, race, bike, track, pilot };
}

test('OX keyboard pilot releases on crash, pause and finish and never takes over the bike', () => {
  const { edges, race, bike, pilot } = fixture();
  pilot();
  assert.deepEqual(edges, []);
  race.state = 'racing';
  pilot();
  pilot();
  assert.deepEqual(edges, [['KeyW', true]]);
  bike.crashed = true;
  pilot();
  assert.deepEqual(edges.pop(), ['KeyW', false]);
  bike.crashed = false;
  bike.yaw = 0.2;
  pilot();
  pilot.release();
  assert.deepEqual(edges.slice(-4), [
    ['KeyD', true],
    ['KeyW', true],
    ['KeyD', false],
    ['KeyW', false],
  ]);
  bike.speed = 24;
  pilot();
  race.player = { ...race.player, finishTime: 5 };
  pilot();
  assert.deepEqual(edges.slice(-4), [
    ['KeyD', true],
    ['KeyS', true],
    ['KeyD', false],
    ['KeyS', false],
  ]);
  assert.deepEqual(bike.pos, { x: 0, z: 0 });
});

test('OX recovery requests the upstream T action after a sustained stall or off-track event', () => {
  const { edges, race, bike, track, pilot } = fixture();
  race.state = 'racing';
  const t = [
    ['KeyT', true],
    ['KeyT', false],
  ];
  for (let i = 0; i < 120; i++) pilot();
  assert.deepEqual(edges, [['KeyW', true]]);
  pilot();
  assert.deepEqual(edges.slice(1), [['KeyW', false], ...t]);
  track.lateralOffset = () => 20;
  pilot();
  assert.deepEqual(edges.slice(-2), t);
  assert.deepEqual(bike.pos, { x: 0, z: 0 });
});

const checkout = process.env.TIDE_OX_LIVE;
test(
  'ordinary OX WebGPU build accepts actual pointer and keyboard input without a pilot',
  { skip: checkout ? false : 'set TIDE_OX_LIVE to the pinned OX checkout', timeout: 120000 },
  async (t) => {
    const { pack, serve } = await import('./play.mjs');
    const { launch } = await import('../../compare/browser.mjs');
    const root = resolve('target/reference/play');
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(join(root, 'ox-controls-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { url, server } = await serve(await pack('ox', resolve(checkout), dir));
    t.after(() => server.close());
    const browser = await launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1152, height: 720 } });
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(url);
      const wait = (fn) => page.waitForFunction(fn, null, { timeout: 45000 });
      await wait(() => window.__game?.state === 'menu' && __game.renderer.info.render.frame > 0);
      assert.ok(await page.evaluate(() => !window.__DEMO_FIXED_STEP && !window.__DEMO_AUTOPILOT));
      await page.mouse.click(215, 531);
      await wait(() => __game.state === 'countdown');
      await page.keyboard.down('w');
      await wait(() => __game.state === 'racing' && __game.playerBike.speedKmh > 30);
      await page.keyboard.up('w');
      await page.mouse.click(1102, 48);
      await wait(() => __game.audio.suspended);
      const time = await page.evaluate(() => __game.race.time);
      await page.evaluate(
        () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res()))),
      );
      assert.equal(await page.evaluate(() => __game.race.time), time);
      await page.keyboard.press('Enter');
      await wait(() => !__game.audio.suspended && __game.audio.updates > 0);
      await page.keyboard.press('m');
      assert.equal(await page.evaluate(() => __game.audio.muted), true);
      await page.keyboard.press('m');
      await page.keyboard.press('r');
      await wait(() => __game.state === 'countdown' && __game.race.time === 0);
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Enter');
      await wait(() => __game.state === 'racing');
      assert.deepEqual(errors, []);
      await page.close();
    } finally {
      await browser.close();
    }
  },
);
